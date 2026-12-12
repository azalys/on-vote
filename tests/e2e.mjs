// Test de bout en bout : plusieurs navigateurs indépendants (un contexte
// Playwright = un téléphone avec ses propres cookies).
// Lancer via : bash tests/run.sh

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import http from 'node:http';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8101';
const DB = process.env.DATABASE_URL;
const phone = devices['iPhone 13'];

let step = 0;
const log = (message) => console.log(`  ✓ ${String(++step).padStart(2, '0')}. ${message}`);

function sql(query) {
  return execFileSync('psql', [DB, '-At', '-c', query], { encoding: 'utf8' }).trim();
}

const browser = await chromium.launch();
const pageErrors = [];
const allPages = [];

async function newPhone(name) {
  const context = await browser.newContext({ ...phone, locale: 'fr-FR' });
  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(`${name}: ${e.message}`));
  page.on('console', (m) => {
    // Les 401/403/409/410 attendus des tests apparaissent comme erreurs réseau : on les ignore.
    if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) pageErrors.push(`${name}: ${m.text()}`);
  });
  page.name = name;
  allPages.push(page);
  return page;
}

/** Appel direct de l'API depuis le navigateur (mêmes cookies que la page). */
async function call(page, path, body, headers = { 'X-OnVote': '1' }) {
  return page.evaluate(async ({ path, body, headers }) => {
    const res = await fetch('api.php/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  }, { path, body, headers });
}

async function generateInvite(admin, name) {
  const row = admin.locator('li.device-item', { has: admin.locator('.list-item-title', { hasText: name }) });
  const link = row.getByLabel('Lien d\'invitation');
  const previous = (await link.count()) ? await link.inputValue() : null;
  await row.getByRole('button', { name: /QR code/ }).click();
  await link.waitFor();
  await row.locator('canvas').waitFor();
  // Attend que le nouveau lien remplace l'éventuel précédent.
  await admin.waitForFunction(
    ({ name, previous }) => {
      const item = [...document.querySelectorAll('li.device-item')].find((li) => li.querySelector('.list-item-title')?.textContent.startsWith(name));
      const input = item?.querySelector('input.link-field');
      return input && input.value !== previous;
    },
    { name, previous }
  );
  return link.inputValue();
}

async function joinWithLink(page, url, expectedName) {
  await page.goto(url);
  await page.getByRole('heading', { name: expectedName }).waitFor();
  await page.getByRole('button', { name: 'Rejoindre la famille' }).click();
  await page.getByRole('link', { name: 'Réglages' }).filter({ hasText: expectedName }).waitFor();
}

async function answer(page, option, label) {
  const card = page.locator(`article.option[aria-label="${option}"]`).first();
  const button = card.getByRole('button', { name: label });
  await button.click();
  await page.waitForFunction(
    ({ option, label }) => {
      const card = document.querySelector(`article.option[aria-label="${option}"]`);
      const pressed = card && [...card.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent);
      return pressed && pressed.some((t) => t.includes(label)) && !card.querySelector('.saving');
    },
    { option, label }
  );
}

/* ---------- Faux service de notifications (Web Push) ---------- */
// Reçoit les notifications envoyées par le serveur, vérifie la signature VAPID
// et déchiffre le message comme le ferait un navigateur (RFC 8291 / 8292).
const pushInbox = [];
const pushKeys = new Map(); // nom → { ecdh, auth }
const pushServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const name = decodeURIComponent(req.url.split('/').pop());
    if (name === 'panne') {
      res.writeHead(500).end('service en panne');
      return;
    }
    try {
      const [, token, key] = req.headers.authorization.match(/^vapid t=([^,]+), k=(.+)$/);
      const [head, claims, signature] = token.split('.');
      const raw = Buffer.from(key, 'base64url');
      const publicKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
      const valid = crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
      const jwt = JSON.parse(Buffer.from(claims, 'base64url'));
      const { ecdh, auth } = pushKeys.get(name);
      const body = Buffer.concat(chunks);
      const salt = body.subarray(0, 16);
      const idLength = body[20];
      const senderKey = body.subarray(21, 21 + idLength);
      const data = body.subarray(21 + idLength);
      const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdh.computeSecret(senderKey), auth,
        Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), senderKey]), 32));
      const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
      const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
      decipher.setAuthTag(data.subarray(-16));
      const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
      assert.equal(plain.at(-1), 2, 'délimiteur du dernier bloc');
      pushInbox.push({
        name, valid, jwt,
        encoding: req.headers['content-encoding'],
        message: JSON.parse(plain.subarray(0, -1).toString('utf8')),
      });
      res.writeHead(201).end();
    } catch (error) {
      pushInbox.push({ name, error: error.message });
      res.writeHead(400).end();
    }
  });
});
await new Promise((resolve) => pushServer.listen(8102, '127.0.0.1', resolve));

/** Abonne un téléphone au faux service, comme le ferait pushManager.subscribe(). */
async function subscribePush(page, name) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  pushKeys.set(name, { ecdh, auth });
  return call(page, 'push/subscribe', {
    endpoint: `http://127.0.0.1:8102/push/${encodeURIComponent(name)}`,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
  });
}

/** Capture d'écran facultative (variable SHOTS_DIR) pour vérifier l'interface à l'œil. */
async function shot(page, name) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png`, fullPage: true });
  // Captures « écran de téléphone » (sans défilement) pour la fiche Google Play.
  if (process.env.STORE_SHOTS_DIR) {
    const toggleToasts = (show) => page.evaluate((show) => {
      window.scrollTo(0, 0);
      document.querySelectorAll('.toast').forEach((t) => { t.style.visibility = show ? '' : 'hidden'; });
    }, show);
    await toggleToasts(false);
    await page.screenshot({ path: `${process.env.STORE_SHOTS_DIR}/${name}.png` });
    await toggleToasts(true);
  }
}

function gwenId0() {
  return sql("SELECT id FROM profiles WHERE name = 'Gwen' ORDER BY position LIMIT 1");
}

async function waitFor(check, timeout = 8000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error('délai dépassé');
    await new Promise((r) => setTimeout(r, 100));
  }
}

try {
  console.log(`Test de bout en bout sur ${BASE}\n`);

  /* ---------- 1. Création de la famille par le premier adulte ---------- */
  const gwen = await newPhone('Gwen');
  await gwen.goto(BASE);
  await gwen.getByRole('link', { name: 'Créer l\'espace de ma famille' }).click();
  await gwen.getByRole('heading', { name: 'Créer l\'espace de ma famille' }).waitFor();
  await gwen.getByLabel('Nom de la famille').fill('Famille Test');
  // Composition par défaut : 2 adultes et 2 enfants. On vérifie que changer
  // les nombres conserve les prénoms déjà saisis.
  await gwen.getByLabel('Prénom adulte 1').fill('Gwen');
  await gwen.getByLabel('Prénom adulte 2').fill('Alex');
  await gwen.getByRole('button', { name: 'Ajouter un adulte' }).click();
  await gwen.getByLabel('Prénom adulte 3').waitFor();
  await gwen.getByRole('button', { name: 'Retirer un adulte' }).click();
  assert.equal(await gwen.getByLabel('Prénom adulte 3').count(), 0);
  assert.equal(await gwen.getByLabel('Prénom adulte 2').inputValue(), 'Alex');
  await gwen.getByLabel('Prénom enfant 1').fill('Léa');
  await gwen.getByLabel('Prénom enfant 2').fill('Tom');
  await gwen.getByRole('button', { name: 'Créer notre espace' }).click();
  const recoveryCode = (await gwen.getByLabel('Code de récupération').textContent()).trim();
  assert.match(recoveryCode, /^[A-Z0-9]{4}(-[A-Z0-9]{4}){4}$/);
  assert.equal(sql(`SELECT count(*) FROM families WHERE recovery_hash = encode(sha256('${recoveryCode}'), 'hex')`), '1');
  assert.equal(sql('SELECT count(*) FROM families'), '1', 'une seule famille');
  await gwen.getByLabel('J\'ai bien noté mon code').check();
  await gwen.getByRole('button', { name: 'Continuer' }).click();
  await gwen.getByRole('heading', { name: /Membres et appareils/ }).waitFor();
  assert.equal(sql("SELECT string_agg(name || ':' || kind || ':' || is_admin, ',' ORDER BY position) FROM profiles"),
    'Gwen:adult:true,Alex:adult:false,Léa:child:false,Tom:child:false');
  log('Famille créée (2 adultes, 2 enfants), Gwen administratrice, code de récupération stocké en empreinte');

  const cookie = (await gwen.context().cookies()).find((c) => c.name === 'onvote_session');
  assert.ok(cookie.httpOnly && cookie.sameSite === 'Lax', 'cookie HttpOnly + SameSite');
  assert.equal(sql(`SELECT count(*) FROM devices WHERE token_hash = encode(sha256('${cookie.value}'), 'hex')`), '1');
  log('Session dans un cookie HttpOnly/SameSite, seule l\'empreinte du jeton est en base');

  const intruder = await newPhone('Intrus');
  await intruder.goto(BASE);
  assert.equal((await call(intruder, 'home')).status, 401);
  assert.equal((await call(gwen, 'setup', { members: [{ name: 'X', kind: 'adult' }, { name: 'Y', kind: 'child' }], adminIndex: 0 })).status, 409);
  assert.equal((await call(intruder, 'setup', { members: [{ name: 'X', kind: 'child' }, { name: 'Y', kind: 'child' }], adminIndex: 0 })).status, 422);
  log('Sans session, aucun accès ; un navigateur déjà associé ne crée pas d\'autre famille ; il faut un adulte');

  /* ---------- 2. Association d'Alex et Léa par QR code ---------- */
  const alex = await newPhone('Alex');
  const alexLink = await generateInvite(gwen, 'Alex');
  assert.ok(alexLink.startsWith(`${BASE}/#/rejoindre/`));
  await joinWithLink(alex, alexLink, 'Alex');
  log('Alex a rejoint avec le lien du QR code');

  const lea = await newPhone('Léa');
  const leaLink = await generateInvite(gwen, 'Léa');
  await joinWithLink(lea, leaLink, 'Léa');
  log('Léa a rejoint');

  /* ---------- 3. Réutilisation, remplacement et expiration des invitations ---------- */
  const x1 = await newPhone('Appareil 5a');
  await x1.goto(leaLink);
  await x1.getByText('a déjà été utilisée').waitFor();
  log('Réutiliser le QR code de Léa est refusé');

  const tomLink1 = await generateInvite(gwen, 'Tom');
  const tomLink2 = await generateInvite(gwen, 'Tom');
  assert.notEqual(tomLink1, tomLink2);
  await x1.goto(tomLink1);
  await x1.reload();
  await x1.getByText('a été remplacée').waitFor();
  log('Régénérer l\'invitation de Tom invalide la précédente');

  sql("UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE used_at IS NULL AND revoked_at IS NULL");
  await x1.goto(tomLink2);
  await x1.reload();
  await x1.getByText('a expiré').waitFor();
  log('Une invitation de plus de 15 minutes est refusée (expiration simulée en base)');

  /* ---------- 4. Deux appareils utilisent le même QR code en même temps ---------- */
  const tomLink3 = await generateInvite(gwen, 'Tom');
  const token3 = tomLink3.split('/').pop();
  const x2 = await newPhone('Appareil 5b');
  await x2.goto(BASE);
  await x1.goto(BASE);
  const [r1, r2] = await Promise.all([
    call(x1, 'invitations/accept', { token: token3 }),
    call(x2, 'invitations/accept', { token: token3 }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 410], `un seul appareil gagne (${statuses})`);
  const [winner, loser] = r1.status === 200 ? [x1, x2] : [x2, x1];
  assert.equal((await call(loser, 'home')).status, 401);
  log(`Jeton utilisé simultanément par deux appareils : un seul l'obtient (${winner.name})`);

  assert.equal(sql('SELECT count(*) FROM devices WHERE revoked_at IS NULL'), '4');
  const x3 = await newPhone('Appareil 6');
  await x3.goto(BASE);
  assert.equal((await call(x3, 'invitations/accept', { token: token3 })).status, 410);
  const refused = await call(gwen, 'admin/invitations', { profileId: sql("SELECT id FROM profiles WHERE name = 'Tom'") });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.error, 'profile_has_device');
  log('Quatre appareils actifs : un 5e appareil ne peut pas entrer, et aucun nouveau QR pour un profil déjà associé');

  /* ---------- 5. Révocation (y compris onglet ouvert) et remplacement ---------- */
  await winner.reload();
  await winner.getByRole('link', { name: 'Réglages' }).filter({ hasText: 'Tom' }).waitFor();
  await gwen.reload();
  const tomRow = gwen.locator('li.device-item', { has: gwen.locator('.list-item-title', { hasText: 'Tom' }) });
  gwen.once('dialog', (d) => d.accept());
  await tomRow.getByRole('button', { name: 'Révoquer' }).click();
  await gwen.getByText('Appareil de Tom déconnecté').waitFor();
  // L'onglet déjà ouvert est bloqué au prochain rafraîchissement automatique.
  await winner.getByRole('heading', { name: 'Cet appareil a été déconnecté' }).waitFor({ timeout: 12000 });
  assert.equal((await call(winner, 'home')).status, 401);
  log('Révocation de l\'appareil de Tom : l\'onglet ouvert est bloqué automatiquement');

  const tom = await newPhone('Tom');
  const tomLink4 = await generateInvite(gwen, 'Tom');
  await joinWithLink(tom, tomLink4, 'Tom');
  assert.equal(sql('SELECT count(*) FROM devices WHERE revoked_at IS NULL'), '4');
  log('Nouvelle invitation de remplacement : Tom est associé sur son nouveau téléphone');

  /* ---------- 6. Réserve d'idées ---------- */
  async function addIdea(page, title, category, link) {
    await page.getByLabel('Titre').fill(title);
    await page.locator('form button.chip').filter({ hasText: new RegExp(`^${category}$`) }).click();
    if (link) await page.getByLabel('Lien').fill(link);
    await page.getByRole('button', { name: 'Garder cette idée' }).click();
    await page.locator('.list-item-title', { hasText: title }).waitFor();
  }
  await lea.goto(`${BASE}/#/reserve`);
  await addIdea(lea, 'Film D', 'Film', 'example.org/film-d');
  await addIdea(lea, 'Parc', 'Sortie');
  await addIdea(lea, 'Bowling', 'Activité');
  log('Léa ajoute trois idées à la réserve (Film, Sortie, Activité)');

  /* ---------- 6b. Notifications ---------- */
  for (const [page, name] of [[gwen, 'Gwen'], [alex, 'Alex'], [lea, 'Léa']]) {
    assert.equal((await subscribePush(page, name)).status, 200);
  }
  assert.equal((await call(tom, 'push/subscribe', { endpoint: 'http://127.0.0.1:8102/push/x', keys: { p256dh: 'abc', auth: 'abc' } })).status, 422);
  assert.equal((await call(intruder, 'push/subscribe', { endpoint: 'http://127.0.0.1:8102/push/x', keys: {} })).status, 401);
  const essai = await call(lea, 'push/test', {});
  assert.equal(essai.data.sent, 1);
  await waitFor(() => pushInbox.length === 1);
  assert.equal(pushInbox[0].name, 'Léa', 'l\'essai ne va qu\'à l\'appareil qui le demande');
  pushInbox.length = 0;
  log('Gwen, Alex et Léa activent les notifications ; abonnement invalide refusé ; notification d\'essai reçue par Léa seule');

  /* ---------- 7. Création d'un vote par thèmes ---------- */
  await alex.goto(`${BASE}/#/nouveau`);
  await alex.getByRole('button', { name: 'Lancer le vote' }).click();
  await alex.getByText('Choisis au moins un thème').waitFor();
  await alex.getByRole('button', { name: 'Sortie', exact: true }).click();
  await alex.getByRole('button', { name: 'Activité', exact: true }).click();
  await alex.getByRole('button', { name: 'Lancer le vote' }).click();
  await alex.getByRole('heading', { name: 'On choisit : Sortie, Activité' }).waitFor();
  const pollId = alex.url().split('/').pop();
  log('Alex lance un vote sur les thèmes Sortie + Activité');

  await waitFor(() => pushInbox.length >= 2);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(pushInbox.map((n) => n.name).sort(), ['Gwen', 'Léa'], 'tout le monde sauf Alex');
  for (const n of pushInbox) {
    assert.equal(n.error, undefined, n.error);
    assert.ok(n.valid, 'signature VAPID valide');
    assert.equal(n.jwt.aud, 'http://127.0.0.1:8102');
    assert.equal(n.encoding, 'aes128gcm');
    assert.equal(n.message.title, '🗳️ Un vote est ouvert !');
    assert.equal(n.message.body, 'Alex lance « On choisit : Sortie, Activité ». Ne perdez pas de temps pour donner votre avis !');
    assert.equal(n.message.url, `#/vote/${pollId}`);
  }
  log('Notification « Un vote est ouvert ! » reçue par Gwen et Léa (chiffrée, signée), pas par Alex');

  // Un lien de vote seul ne donne aucun accès.
  await intruder.goto(`${BASE}/#/vote/${pollId}`);
  await intruder.getByText('associé à aucune famille').waitFor();
  assert.ok(!/\bnull\b|undefined|\[object /.test(await intruder.locator('main').innerText()), 'texte parasite sur l\'accueil');
  assert.equal((await call(intruder, `polls/${pollId}`)).status, 401);
  log('Le lien du vote ne donne aucun accès à un appareil non associé');

  await gwen.goto(BASE);
  await gwen.getByRole('heading', { name: 'On choisit : Sortie, Activité' }).waitFor();
  await gwen.getByText('0 sur 4 prêts').waitFor();
  log('Le vote apparaît sur l\'accueil de Gwen (phase des propositions)');

  /* ---------- 8. Propositions : une par personne, secrètes ---------- */
  // Seules les idées des thèmes choisis sont proposées.
  await alex.locator('.picker-item', { hasText: 'Bowling' }).waitFor();
  await alex.locator('.picker-item', { hasText: 'Parc' }).waitFor();
  assert.equal(await alex.locator('.picker-item', { hasText: 'Film D' }).count(), 0);
  // Le champ libre est en haut, avant les suggestions.
  const order = await alex.evaluate(() => {
    const free = document.getElementById('free-proposal');
    const first = document.querySelector('.picker-item');
    return free.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING;
  });
  assert.ok(order, 'le champ « J\'ai une idée » est au-dessus des suggestions');
  // Filtre par type, avec « Tout ».
  await alex.getByRole('button', { name: 'Sortie (1)' }).click();
  await alex.locator('.picker-item', { hasText: 'Bowling' }).waitFor({ state: 'detached' });
  assert.equal(await alex.locator('.picker-item').count(), 1);
  await alex.locator('.picker-item', { hasText: 'Parc' }).click();
  await alex.getByRole('button', { name: 'Activité (1)' }).click();
  await alex.getByText('Ta proposition : Parc').waitFor(); // le choix reste malgré le filtre
  await alex.getByRole('button', { name: 'Tout (2)' }).click();
  assert.equal(await alex.locator('.picker-item').count(), 2);
  log('Suggestions filtrables par type (Tout / Sortie / Activité), champ « J\'ai une idée » en haut');
  // Un seul choix possible.
  await alex.locator('.picker-item', { hasText: 'Bowling' }).click();
  assert.equal(await alex.locator('.picker-item[aria-checked="true"]').count(), 1);
  await shot(alex, '1-proposition');
  await alex.getByRole('button', { name: 'Je suis prêt' }).click();
  await alex.getByText('✓ Tu es prêt !').waitFor();
  log('Alex voit seulement les idées Sortie/Activité, en choisit une (Bowling) et se déclare prêt');

  const filmIdea = sql("SELECT id FROM ideas WHERE title = 'Film D'");
  assert.equal((await call(gwen, `polls/${pollId}/proposal`, { ideaId: filmIdea })).status, 422);
  assert.equal((await call(gwen, `polls/${pollId}/close`, {})).status, 409);
  log('Une idée hors des thèmes est refusée ; impossible de clôturer pendant les propositions');

  // Gwen écrit une idée, puis change d'avis.
  await gwen.goto(`${BASE}/#/vote/${pollId}`);
  await gwen.getByLabel('J\'ai une idée').fill('Piscine');
  await gwen.getByRole('button', { name: 'Je suis prêt' }).click();
  await gwen.getByText('Ta proposition : Piscine').waitFor();
  await gwen.getByRole('button', { name: 'Changer ma proposition' }).click();
  assert.equal(await gwen.getByLabel('J\'ai une idée').inputValue(), 'Piscine', 'proposition précédente reprise');
  await gwen.locator('.picker-item', { hasText: 'Parc' }).click();
  assert.equal(await gwen.getByLabel('J\'ai une idée').inputValue(), '', 'choisir une idée efface le texte libre');
  await gwen.getByRole('button', { name: 'Je suis prêt' }).click();
  await gwen.getByText('Ta proposition : Parc').waitFor();
  await shot(gwen, '1b-pret');
  log('Gwen propose « Piscine », change d\'avis et choisit « Parc » dans la réserve');

  const secret = await call(gwen, `polls/${pollId}`);
  assert.deepEqual(secret.data.options, []);
  assert.ok(!JSON.stringify(secret.data).includes('Bowling'), 'la proposition d\'Alex reste secrète');
  assert.deepEqual(secret.data.members.filter((m) => m.ready).map((m) => m.name).sort(), ['Alex', 'Gwen']);
  await gwen.getByText('Qui est prêt ? 2/4').waitFor();
  log('Avant que tout le monde soit prêt, personne ne voit les propositions des autres');

  // 🔔 Relancer quelqu'un qui tarde.
  pushInbox.length = 0;
  assert.equal(await gwen.locator('.remind-btn').count(), 2, 'cloche pour Léa et Tom seulement');
  await gwen.getByRole('button', { name: 'Relancer Léa par une notification' }).click();
  await gwen.getByText('🔔 Léa a été relancé').waitFor();
  await waitFor(() => pushInbox.length === 1);
  assert.equal(pushInbox[0].name, 'Léa');
  assert.equal(pushInbox[0].message.title, '🔔 Gwen t\'attend !');
  assert.equal(pushInbox[0].message.body, 'On attend ta proposition pour « On choisit : Sortie, Activité ». Ne traîne pas trop !');
  await gwen.getByText('relancé à l\'instant').waitFor();
  const leaProfile = sql("SELECT id FROM profiles WHERE name = 'Léa'");
  const tomProfile = sql("SELECT id FROM profiles WHERE name = 'Tom'");
  const alexProfile = sql("SELECT id FROM profiles WHERE name = 'Alex'");
  assert.equal((await call(alex, `polls/${pollId}/remind`, { profileId: leaProfile })).status, 429, 'une relance par minute au plus');
  assert.equal((await call(gwen, `polls/${pollId}/remind`, { profileId: tomProfile })).data.error, 'no_notifications');
  assert.equal((await call(gwen, `polls/${pollId}/remind`, { profileId: alexProfile })).data.error, 'not_waiting');
  assert.equal((await call(gwen, `polls/${pollId}/remind`, { profileId: gwenId0() })).status, 422);
  assert.equal(pushInbox.length, 1);
  // La 🔔 est aussi sur l'accueil (Léa, qui réfléchit encore, peut relancer Tom).
  await lea.goto(BASE);
  await lea.getByRole('button', { name: 'Relancer Tom par une notification' }).waitFor();
  assert.equal(await lea.locator('.remind-btn').count(), 1);
  log('🔔 Gwen relance Léa (notification reçue) ; pas deux fois en 10 min, ni Tom (sans notifications), ni Alex (prêt), ni elle-même');

  // Léa propose la même chose que Gwen (écrit autrement) : une seule option, deux autrices.
  assert.equal((await call(lea, `polls/${pollId}/proposal`, { label: '  parc ' })).status, 200);
  assert.equal((await call(lea, `polls/${pollId}/start`, {})).status, 403);
  assert.equal((await call(lea, `polls/${pollId}/answers`, { optionId: filmIdea, value: 2 })).status, 409);
  log('Léa propose « parc » ; elle ne peut ni ouvrir le vote plus tôt ni voter avant l\'ouverture');

  // Tom, dernier prêt, déclenche l'ouverture du vote.
  await tom.goto(`${BASE}/#/vote/${pollId}`);
  await tom.getByLabel('J\'ai une idée').fill('Escalade');
  await tom.getByRole('button', { name: 'Je suis prêt' }).click();
  await tom.getByText('Encore 2 propositions à évaluer').waitFor();
  assert.equal(sql(`SELECT string_agg(label || ':' || cardinality(proposed_by), ',' ORDER BY label) FROM poll_options WHERE poll_id = '${pollId}'`),
    'Bowling:1,Escalade:1,Parc:2');
  log('Tom est le dernier prêt : le vote s\'ouvre avec 3 propositions (« Parc » fusionné, deux autrices)');

  // L'écran déjà ouvert d'Alex passe tout seul au vote.
  await alex.getByText('Encore 2 propositions à évaluer').waitFor({ timeout: 12000 });
  const mine = alex.locator('article.option-mine');
  assert.equal(await mine.getAttribute('aria-label'), 'Bowling');
  assert.equal(await mine.getByRole('button').count(), 0, 'pas de bouton sur sa propre proposition');
  await shot(alex, '2-vote');
  const bowling = sql(`SELECT id FROM poll_options WHERE poll_id = '${pollId}' AND label = 'Bowling'`);
  const own = await call(alex, `polls/${pollId}/answers`, { optionId: bowling, value: 2 });
  assert.deepEqual([own.status, own.data.error], [403, 'own_option']);
  log('L\'écran d\'Alex passe au vote tout seul ; il ne peut pas voter pour sa proposition (interface et API)');

  const voting = (await call(gwen, `polls/${pollId}`)).data;
  assert.ok(voting.options.every((o) => o.proposedBy === null), 'auteurs cachés pendant le vote');
  assert.deepEqual(voting.options.filter((o) => o.mine).map((o) => o.label), ['Parc']);
  log('Pendant le vote, les auteurs des propositions restent cachés');

  /* ---------- 9. Vote, confidentialité, clôture automatique, égalité ---------- */
  await answer(alex, 'Parc', 'Carrément');
  await answer(alex, 'Escalade', 'Ça me va');
  await alex.getByText('C\'est tout bon').waitFor();

  // Tentative de voter au nom de Gwen : le profil est ignoré, seule la session compte.
  const escalade = sql(`SELECT id FROM poll_options WHERE poll_id = '${pollId}' AND label = 'Escalade'`);
  const gwenId = sql("SELECT id FROM profiles WHERE name = 'Gwen'");
  await call(alex, `polls/${pollId}/answers`, { optionId: escalade, value: 1, profileId: gwenId });
  assert.equal(sql(`SELECT count(*) FROM answers WHERE profile_id = '${gwenId}'`), '0');
  const seen = (await call(gwen, `polls/${pollId}`)).data;
  for (const forbidden of ['"value"', '"yes"', '"no"', '"ok"', 'ranking']) {
    assert.ok(!JSON.stringify(seen).includes(forbidden), `aucune donnée de vote d'autrui (${forbidden})`);
  }
  await gwen.reload();
  await gwen.getByText('Qui a voté ? 1/4').waitFor();
  log('Alex a voté ; impossible de voter au nom d\'un autre ; Gwen ne voit pas ses choix');

  await answer(gwen, 'Bowling', 'Carrément');
  await answer(gwen, 'Escalade', 'Pas ce soir');
  await lea.goto(`${BASE}/#/vote/${pollId}`);
  await answer(lea, 'Bowling', 'Ça me va');
  await answer(lea, 'Escalade', 'Pas ce soir');
  await answer(lea, 'Escalade', 'Carrément'); // Léa change d'avis
  await answer(tom, 'Bowling', 'Carrément');
  assert.equal(sql(`SELECT closed_at IS NULL FROM polls WHERE id = '${pollId}'`), 't', 'pas encore clos');
  await tom.locator('article.option[aria-label="Parc"]').getByRole('button', { name: 'Carrément' }).click();
  await tom.getByText('Égalité !').waitFor();
  assert.equal(sql(`SELECT closed_by IS NULL AND cardinality(counted_profiles) = 4 FROM polls WHERE id = '${pollId}'`), 't');
  log('Le dernier vote clôt automatiquement (4 bulletins comptés)');

  const result = (await call(tom, `polls/${pollId}`)).data;
  // [libellé, rang, « Pas ce soir », « Carrément », « Ça me va »]
  assert.deepEqual(result.result.ranking.map((r) => [r.label, r.rank, r.no, r.yes, r.ok]).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])), [
    ['Bowling', 1, 0, 2, 1], ['Parc', 1, 0, 2, 0], ['Escalade', 3, 1, 1, 1],
  ]);
  assert.equal(result.result.winnerId, null);
  assert.deepEqual(result.options.find((o) => o.label === 'Parc').proposedBy.sort(), ['Gwen', 'Léa']);
  log('Classement correct, égalité Bowling/Parc ; les auteurs sont révélés après la clôture');

  // Deux membres lancent le tirage en même temps : un seul résultat enregistré.
  const [d1, d2] = await Promise.all([call(lea, `polls/${pollId}/draw`, {}), call(gwen, `polls/${pollId}/draw`, {})]);
  assert.equal(d1.data.result.winnerId, d2.data.result.winnerId);
  const winnerLabel = d1.data.options.find((o) => o.id === d1.data.result.winnerId).label;
  assert.ok(['Bowling', 'Parc'].includes(winnerLabel));
  assert.equal((await call(alex, `polls/${pollId}/draw`, {})).data.result.winnerId, d1.data.result.winnerId);
  log(`Tirage au sort enregistré côté serveur : « ${winnerLabel} », identique même si relancé`);

  for (const page of [gwen, alex, lea, tom]) {
    await page.goto(`${BASE}/#/vote/${pollId}`);
    await page.reload();
    assert.equal((await page.locator('.winner-label').textContent()).trim(), winnerLabel, `${page.name} voit le même résultat`);
  }
  await shot(tom, '3-resultat');
  log('Les quatre téléphones affichent le même résultat');

  assert.equal((await call(lea, `polls/${pollId}/answers`, { optionId: escalade, value: 0 })).status, 409);
  log('Après la clôture, les réponses ne peuvent plus changer');

  /* ---------- 10. Ouverture anticipée puis clôture anticipée ---------- */
  await gwen.goto(`${BASE}/#/nouveau`);
  await gwen.getByRole('button', { name: 'Jeu de société', exact: true }).click();
  await gwen.getByLabel('La question (facultatif)').fill('On joue à quoi ?');
  await gwen.getByRole('button', { name: 'Lancer le vote' }).click();
  await gwen.getByRole('heading', { name: 'On joue à quoi ?' }).waitFor();
  const poll2 = gwen.url().split('/').pop();
  await gwen.getByText('Aucune idée de la réserve dans ce thème').waitFor();
  assert.equal(await gwen.getByRole('button', { name: 'Ouvrir le vote sans attendre' }).isDisabled(), true);
  await gwen.getByLabel('J\'ai une idée').fill('Jeu 1');
  await gwen.getByRole('button', { name: 'Je suis prêt' }).click();
  await gwen.getByText('Ta proposition : Jeu 1').waitFor();
  await call(alex, `polls/${poll2}/proposal`, { label: 'Jeu 2' });
  await gwen.getByRole('button', { name: 'Ouvrir le vote sans attendre' }).and(gwen.locator(':not([disabled])')).waitFor({ timeout: 12000 });
  gwen.once('dialog', (d) => d.accept());
  await gwen.getByRole('button', { name: 'Ouvrir le vote sans attendre' }).click();
  await gwen.getByText('Encore 1 proposition à évaluer').waitFor();
  log('Gwen ouvre le vote sans attendre Léa et Tom (2 personnes prêtes)');

  await answer(gwen, 'Jeu 2', 'Carrément');
  await tom.goto(`${BASE}/#/vote/${poll2}`);
  await answer(tom, 'Jeu 1', 'Carrément'); // Tom ne répond qu'à moitié
  await alex.goto(`${BASE}/#/vote/${poll2}`);
  await answer(alex, 'Jeu 1', 'Pas ce soir');
  await gwen.reload();
  gwen.once('dialog', (d) => d.accept());
  await gwen.getByRole('button', { name: 'Clôturer le vote maintenant' }).click();
  await gwen.getByText('2 bulletins comptés sur 4').waitFor();
  const early = (await call(gwen, `polls/${poll2}`)).data.result;
  assert.deepEqual(early.countedNames.sort(), ['Alex', 'Gwen']);
  assert.equal(early.ranking[0].label, 'Jeu 2');
  assert.equal(early.ranking.find((r) => r.label === 'Jeu 1').yes, 0, 'le bulletin incomplet de Tom est ignoré');
  log('Clôture anticipée : 2 bulletins complets comptés sur 4, Tom ignoré');

  /* ---------- 11. Annulation, historique et suppression par glissement ---------- */
  const poll3 = (await call(alex, 'polls', { themes: ['Repas'] })).data.id;
  assert.equal((await call(lea, `polls/${poll3}/cancel`, {})).status, 403);
  assert.equal((await call(alex, `polls/${poll3}/cancel`, {})).status, 200);
  assert.equal((await call(alex, 'home')).data.current, null);
  log('Alex annule son vote encore en phase de propositions (Léa ne le peut pas)');

  // Annulation pendant la phase de vote, depuis l'interface : retour au début pour tous.
  const poll4 = (await call(alex, 'polls', { themes: ['Repas'] })).data.id;
  await call(alex, `polls/${poll4}/proposal`, { label: 'Crêpes' });
  await call(lea, `polls/${poll4}/proposal`, { label: 'Pizza' });
  assert.equal((await call(alex, `polls/${poll4}/start`, {})).data.phase, 'vote');
  await lea.goto(`${BASE}/#/vote/${poll4}`);
  await lea.getByText('Encore 1 proposition à évaluer').waitFor();
  await alex.goto(`${BASE}/#/vote/${poll4}`);
  alex.once('dialog', (d) => d.accept());
  await alex.getByRole('button', { name: 'Annuler ce vote et revenir au début' }).click();
  await alex.getByRole('heading', { name: 'Pas de vote en cours' }).waitFor();
  await lea.getByRole('heading', { name: 'Pas de vote en cours' }).waitFor({ timeout: 12000 });
  assert.equal(sql(`SELECT count(*) FROM polls WHERE id = '${poll4}'`), '0');
  log('Pendant le vote, Alex annule et tout le monde revient au début (l\'écran ouvert de Léa aussi)');

  assert.equal((await call(alex, `polls/${poll2}/delete`, {})).status, 403);
  await lea.goto(`${BASE}/#/historique`);
  await lea.getByText('On joue à quoi ?').waitFor();
  await lea.getByText('On choisit : Sortie, Activité').waitFor();
  assert.equal(await lea.locator('.swipe-delete').count(), 0, 'Léa ne peut rien supprimer');

  await gwen.goto(`${BASE}/#/historique`);
  const row = gwen.locator('li.swipe-item', { hasText: 'On joue à quoi ?' });
  const box = await row.boundingBox();
  // Vrai glissement au doigt (événements tactiles), comme sur un téléphone.
  const cdp = await gwen.context().newCDPSession(gwen);
  const y = box.y + box.height / 2;
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', box.x + box.width - 20);
  for (let i = 1; i <= 8; i++) await touch('touchMove', box.x + box.width - 20 - i * 25);
  await touch('touchEnd');
  await row.getByRole('button', { name: /Supprimer/ }).waitFor({ state: 'visible' });
  await shot(gwen, '4-glisser');
  assert.ok(gwen.url().endsWith('#/historique'), 'le glissement n\'ouvre pas le vote');
  gwen.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: /Supprimer/ }).click();
  await gwen.getByText('Vote supprimé de l\'historique').waitFor();
  assert.equal(sql(`SELECT count(*) FROM polls WHERE id = '${poll2}'`), '0');
  await gwen.getByText('On choisit : Sortie, Activité').waitFor();
  assert.equal(await gwen.getByText('On joue à quoi ?').count(), 0);
  log('Gwen glisse « On joue à quoi ? » vers la gauche et le supprime de l\'historique (Alex et Léa ne le peuvent pas)');

  /* ---------- 12. Transfert vers l'app installée ---------- */
  const transfer = await call(tom, 'transfer/create', {});
  const tomApp = await newPhone('Tom (app installée)');
  await tomApp.goto(`${BASE}/#/transfert`);
  await tomApp.getByLabel('Code de transfert').fill(transfer.data.code.toLowerCase().replace('-', ' '));
  await tomApp.getByRole('button', { name: 'Continuer ici' }).click();
  await tomApp.getByRole('link', { name: 'Réglages' }).filter({ hasText: 'Tom' }).waitFor();
  assert.equal((await call(tom, 'home')).status, 401);
  assert.equal(sql('SELECT count(*) FROM devices WHERE revoked_at IS NULL'), '4');
  assert.equal((await call(x3, 'transfer/redeem', { code: transfer.data.code })).status, 403);
  log('Code de transfert : l\'app installée reprend la session de Tom, toujours 4 appareils');

  /* ---------- 13. Remplacement du téléphone administrateur ---------- */
  const gwenNew = await newPhone('Gwen (nouveau téléphone)');
  await gwenNew.goto(`${BASE}/#/recuperer`);
  await gwenNew.getByLabel('Code de récupération').fill(recoveryCode);
  await gwenNew.getByRole('button', { name: 'Récupérer mon profil' }).click();
  const newCode = (await gwenNew.getByLabel('Code de récupération').textContent()).trim();
  assert.notEqual(newCode, recoveryCode);
  assert.equal((await call(gwen, 'home')).status, 401);
  assert.equal((await call(gwenNew, 'admin/devices')).status, 200);
  const reuse = await call(x3, 'recover', { code: recoveryCode });
  assert.equal(reuse.status, 403);
  log('Code de récupération : nouveau téléphone admin, ancien déconnecté, code à usage unique');

  /* ---------- 14. Deux familles sur la même installation : isolement ---------- */
  const other = await newPhone('Famille Autre');
  await other.goto(BASE);
  const created = await call(other, 'setup', {
    familyName: 'Famille Autre', adminIndex: 0,
    members: [{ name: 'Sam', kind: 'adult' }, { name: 'Gwen', kind: 'child' }],
  });
  assert.equal(created.status, 201, 'une seconde famille peut être créée');
  assert.equal(sql('SELECT count(*) FROM families'), '2');
  log('Une seconde famille (1 adulte, 1 enfant) est créée sur la même installation');

  const firstIdea = sql("SELECT id FROM ideas WHERE title = 'Parc'");
  const leaId = sql("SELECT id FROM profiles WHERE name = 'Léa'");
  assert.equal((await call(other, `polls/${pollId}`)).status, 404);
  assert.equal((await call(other, `polls/${pollId}/answers`, { optionId: escalade, value: 2 })).status, 404);
  assert.equal((await call(other, `polls/${pollId}/proposal`, { label: 'Intrus' })).status, 404);
  assert.equal((await call(other, `polls/${pollId}/draw`, {})).status, 404);
  assert.equal((await call(other, `polls/${pollId}/delete`, {})).status, 404);
  assert.equal((await call(other, `ideas/${firstIdea}/delete`, {})).status, 404);
  assert.equal((await call(other, 'admin/invitations', { profileId: leaId })).status, 404);
  assert.equal((await call(other, 'admin/devices/revoke', { profileId: leaId })).status, 404);
  const otherHome = (await call(other, 'home')).data;
  assert.deepEqual([otherHome.current, otherHome.history], [null, []]);
  assert.deepEqual((await call(other, 'ideas')).data.ideas, []);
  assert.deepEqual((await call(other, 'history')).data.polls, []);
  const otherProfiles = (await call(other, 'admin/devices')).data.profiles;
  assert.deepEqual(otherProfiles.map((p) => p.name), ['Sam', 'Gwen']);

  // Chaque famille a son propre vote en cours, et sa clôture automatique à 2 membres.
  pushInbox.length = 0;
  const otherPoll = await call(other, 'polls', { themes: ['Sortie'] });
  assert.equal(otherPoll.status, 201);
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual(pushInbox, [], 'aucune notification vers la première famille');
  assert.equal((await call(other, `polls/${otherPoll.data.id}/proposal`, { ideaId: firstIdea })).status, 404);
  log('La seconde famille ne voit ni ne modifie rien de la première (votes, idées, membres, appareils)');

  await call(other, `polls/${otherPoll.data.id}/proposal`, { label: 'Musée' });
  const otherKid = await newPhone('Famille Autre – enfant');
  await otherKid.goto(BASE);
  const kidInvite = await call(other, 'admin/invitations', { profileId: otherProfiles[1].id });
  await call(otherKid, 'invitations/accept', { token: kidInvite.data.url.split('/').pop() });
  const started = await call(otherKid, `polls/${otherPoll.data.id}/proposal`, { label: 'Zoo' });
  assert.equal(started.data.phase, 'vote');
  const zoo = started.data.options.find((o) => o.label === 'Zoo');
  const museum = started.data.options.find((o) => o.label === 'Musée');
  assert.equal((await call(other, `polls/${otherPoll.data.id}/answers`, { optionId: zoo.id, value: 2 })).status, 200);
  const last = await call(otherKid, `polls/${otherPoll.data.id}/answers`, { optionId: museum.id, value: 1 });
  assert.equal(last.data.closed, true);
  assert.equal(last.data.result.countedCount, 2);
  assert.equal((await call(lea, 'home')).data.history.some((p) => p.question === 'On choisit : Sortie'), false);
  assert.equal((await call(otherKid, `polls/${pollId}`)).status, 404);
  log('Vote de la seconde famille clos automatiquement à 2 membres, invisible pour la première');

  /* ---------- 15. Ajout d'un membre ---------- */
  const added = await call(gwenNew, 'admin/members', { name: 'Zoé', kind: 'child' });
  assert.equal(added.status, 201);
  assert.deepEqual(added.data.members.map((m) => `${m.name}:${m.kind}`), ['Gwen:adult', 'Alex:adult', 'Léa:child', 'Tom:child', 'Zoé:child']);
  assert.equal((await call(gwenNew, 'admin/members', { name: 'zoé', kind: 'child' })).status, 409);
  assert.equal((await call(alex, 'admin/members', { name: 'Max', kind: 'child' })).status, 403);
  log('L\'administratrice ajoute Zoé (enfant) ; doublon et non-admin refusés');

  /* ---------- 15b. Diagnostic des notifications ---------- */
  const flags = Object.fromEntries((await call(gwenNew, 'admin/devices')).data.profiles.map((p) => [p.name, p.device?.notifications]));
  assert.equal(flags['Léa'], true);
  assert.equal(flags['Tom'], false);
  assert.deepEqual((await call(tomApp, 'push/test', {})).data, { sent: 0, errors: ['le serveur n\'a aucun abonnement pour ce téléphone'] });
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  await call(tomApp, 'push/subscribe', { endpoint: 'http://127.0.0.1:8102/push/panne', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
  const failed = (await call(tomApp, 'push/test', {})).data;
  assert.equal(failed.sent, 0);
  assert.match(failed.errors[0], /réponse 500 du service de notification : service en panne/);
  log('Diagnostic : l\'admin voit qui a activé les notifications ; l\'essai explique pourquoi un envoi échoue');

  /* ---------- 15c. Google Play : confidentialité, liaison Android, suppression des données ---------- */
  const privacy = await gwenNew.request.get(`${BASE}/confidentialite.php`);
  assert.equal(privacy.status(), 200);
  assert.match(await privacy.text(), /Supprimer l'espace de la famille/);
  const links = await gwenNew.request.get(`${BASE}/.well-known/assetlinks.json`);
  assert.equal(links.status(), 200);
  assert.equal((await links.json())[0].target.package_name, 'com.latanieregeek.onvote');
  await gwenNew.goto(`${BASE}/#/reglages`);
  await gwenNew.getByRole('heading', { name: '🗑 Supprimer l\'espace de la famille' }).waitFor();
  await gwenNew.getByRole('link', { name: 'Politique de confidentialité' }).waitFor();

  const otherFamily = sql("SELECT id FROM families WHERE name = 'Famille Autre'");
  assert.equal((await call(otherKid, 'admin/family/delete', { confirm: 'Famille Autre' })).status, 403);
  assert.equal((await call(other, 'admin/family/delete', { confirm: 'Famille Test' })).status, 422);
  assert.equal((await call(other, 'admin/family/delete', { confirm: '  famille autre ' })).status, 200);
  for (const table of ['profiles', 'devices', 'polls', 'ideas', 'invitations']) {
    assert.equal(sql(`SELECT count(*) FROM ${table} WHERE family_id = '${otherFamily}'`), '0', `plus rien dans ${table}`);
  }
  assert.equal((await call(other, 'home')).status, 401);
  assert.equal((await call(otherKid, 'home')).status, 401);
  assert.equal((await call(lea, 'home')).status, 200, 'la première famille n\'est pas touchée');
  assert.equal(sql('SELECT count(*) FROM families'), '1');
  log('Google Play : page de confidentialité, assetlinks.json, et suppression complète d\'un espace familial par son admin');

  /* ---------- 16. Protection CSRF ---------- */
  const csrf = await call(alex, 'ideas', { title: 'x', category: 'Film' }, {});
  assert.equal(csrf.status, 403);
  log('Une requête sans en-tête de l\'application est refusée (CSRF)');

  assert.deepEqual(pageErrors, [], 'aucune erreur JavaScript');
  log('Aucune erreur JavaScript dans les navigateurs');

  console.log(`\nTous les tests sont passés (${step} vérifications).`);
} catch (error) {
  console.error('\n✗ Échec :', error.message);
  if (pageErrors.length) console.error('Erreurs JS :', pageErrors);
  if (process.env.SCREENSHOT_DIR) {
    for (const [i, page] of allPages.entries()) {
      await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/fail-${i}.png`, fullPage: true }).catch(() => {});
    }
  }
  process.exitCode = 1;
} finally {
  pushServer.close();
  await browser.close();
}
