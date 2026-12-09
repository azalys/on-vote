// Test de bout en bout : plusieurs navigateurs indépendants (un contexte
// Playwright = un téléphone avec ses propres cookies).
// Lancer via : bash tests/run.sh

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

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
  await lea.goto(`${BASE}/#/reserve`);
  await lea.getByLabel('Titre').fill('Film D');
  await lea.getByRole('button', { name: 'Film', exact: true }).click();
  await lea.getByLabel('Lien').fill('example.org/film-d');
  await lea.getByRole('button', { name: 'Garder cette idée' }).click();
  await lea.locator('.list-item-title', { hasText: 'Film D' }).waitFor();
  log('Léa ajoute « Film D » à la réserve');

  /* ---------- 7. Création d'un vote ---------- */
  await alex.goto(`${BASE}/#/nouveau`);
  await alex.getByLabel('La question').fill('On regarde quoi ce soir ?');
  const optionInputs = alex.getByLabel('Option', { exact: true });
  await optionInputs.nth(0).fill('Film A');
  await optionInputs.nth(1).fill('Film B');
  await alex.getByRole('button', { name: '＋ Ajouter une option' }).click();
  await optionInputs.nth(2).fill('Film C');
  await alex.getByRole('button', { name: 'Ouvrir le vote' }).click();
  await alex.getByRole('heading', { name: 'On regarde quoi ce soir ?' }).waitFor();
  const pollId = alex.url().split('/').pop();
  log('Alex lance un vote avec trois propositions');

  // Un lien de vote seul ne donne aucun accès.
  await intruder.goto(`${BASE}/#/vote/${pollId}`);
  await intruder.getByText('associé à aucune famille').waitFor();
  assert.ok(!/\bnull\b|undefined|\[object /.test(await intruder.locator('main').innerText()), 'texte parasite sur l\'accueil');
  assert.equal((await call(intruder, `polls/${pollId}`)).status, 401);
  log('Le lien du vote ne donne aucun accès à un appareil non associé');

  await gwen.goto(BASE);
  await gwen.getByRole('heading', { name: 'On regarde quoi ce soir ?' }).waitFor();
  await gwen.getByText('0 sur 4 ont répondu').waitFor();
  log('Le vote en cours apparaît sur l\'accueil de Gwen');

  /* ---------- 8. Réponses et confidentialité ---------- */
  await answer(alex, 'Film A', 'Carrément');
  await answer(alex, 'Film B', 'Ça me va');
  await answer(alex, 'Film C', 'Pas ce soir');
  await alex.getByText('C\'est tout bon').waitFor();

  // Tentative de voter au nom de Gwen : le profil est ignoré, seule la session compte.
  const optionA = sql(`SELECT id FROM poll_options WHERE poll_id = '${pollId}' AND label = 'Film A'`);
  const gwenId = sql("SELECT id FROM profiles WHERE name = 'Gwen'");
  await call(alex, `polls/${pollId}/answers`, { optionId: optionA, value: 2, profileId: gwenId });
  assert.equal(sql(`SELECT count(*) FROM answers WHERE profile_id = '${gwenId}'`), '0');
  log('Alex répond à tout ; impossible de voter au nom d\'un autre membre');

  const seen = await call(gwen, `polls/${pollId}`);
  assert.equal(seen.status, 200);
  assert.ok(seen.data.options.every((o) => o.myAnswer === null), 'Gwen ne voit que ses propres réponses');
  assert.equal(seen.data.result, undefined);
  const alexStatus = seen.data.members.find((m) => m.name === 'Alex');
  assert.deepEqual([alexStatus.complete, alexStatus.answered], [true, 3]);
  const serialized = JSON.stringify(seen.data);
  for (const forbidden of ['"value"', '"yes"', '"no"', '"ok"', 'ranking']) {
    assert.ok(!serialized.includes(forbidden), `aucune donnée de vote d'autrui (${forbidden})`);
  }
  await gwen.goto(`${BASE}/#/vote/${pollId}`);
  await gwen.getByText('Qui a répondu ? 1/4').waitFor();
  assert.equal(await gwen.locator('.answer[aria-pressed="true"]').count(), 0);
  log('Avant la clôture, Gwen voit qu\'Alex a terminé, sans voir ses choix (interface et API)');

  // Seuls l'auteur et l'administrateur peuvent clôturer.
  assert.equal((await call(lea, `polls/${pollId}/close`, {})).status, 403);
  log('Léa (ni autrice ni admin) ne peut pas clôturer le vote');

  /* ---------- 9. Ajout d'une idée pendant le vote ---------- */
  await alex.goto(`${BASE}/#/vote/${pollId}`);
  await alex.getByText('C\'est tout bon').waitFor();
  await lea.goto(`${BASE}/#/vote/${pollId}`);
  await lea.getByLabel('Nouvelle proposition').fill('brouillon en cours');
  await lea.getByRole('button', { name: '💡 Piocher dans la réserve' }).click();
  await lea.locator('.picker-item', { hasText: 'Film D' }).click();
  await lea.locator('article.option[aria-label="Film D"]').waitFor();
  assert.equal(await lea.getByLabel('Nouvelle proposition').inputValue(), 'brouillon en cours', 'saisie préservée');
  await lea.getByLabel('Nouvelle proposition').fill('');
  log('Léa pioche « Film D » dans la réserve pendant le vote (sa saisie en cours est préservée)');

  // Alex avait terminé : il ne retrouve que la nouvelle proposition.
  await alex.getByText('il te reste juste celle-ci').waitFor({ timeout: 12000 });
  const visibleCards = alex.locator('main > div > article.option');
  assert.equal(await visibleCards.count(), 1);
  assert.equal(await visibleCards.first().getAttribute('aria-label'), 'Film D');
  await alex.getByText('Mes autres réponses (3)').waitFor();
  await answer(alex, 'Film D', 'Ça me va');
  log('Alex, qui avait fini, ne voit que « Film D » à évaluer (synchronisation automatique)');

  /* ---------- 10. Les autres votent ; clôture automatique ; égalité ---------- */
  // Film A et Film B : 0 « Pas ce soir » et 3 « Carrément » chacun → égalité en tête.
  await answer(gwen, 'Film A', 'Carrément');
  await answer(gwen, 'Film B', 'Carrément');
  await answer(gwen, 'Film C', 'Pas ce soir');
  await answer(gwen, 'Film D', 'Ça me va');

  await answer(lea, 'Film A', 'Ça me va');
  await answer(lea, 'Film B', 'Carrément');
  await answer(lea, 'Film C', 'Ça me va');
  await answer(lea, 'Film D', 'Pas ce soir');
  // Léa change d'avis avant la clôture.
  await answer(lea, 'Film C', 'Pas ce soir');
  await answer(lea, 'Film C', 'Ça me va');

  await tom.goto(`${BASE}/#/vote/${pollId}`);
  await answer(tom, 'Film A', 'Carrément');
  await answer(tom, 'Film B', 'Carrément');
  await answer(tom, 'Film C', 'Carrément');
  assert.equal(sql(`SELECT closed_at IS NULL FROM polls WHERE id = '${pollId}'`), 't', 'pas encore clos');
  await tom.locator('article.option[aria-label="Film D"]').getByRole('button', { name: 'Pas ce soir' }).click();
  await tom.getByText('Égalité !').waitFor();
  assert.equal(sql(`SELECT closed_by IS NULL AND cardinality(counted_profiles) = 4 FROM polls WHERE id = '${pollId}'`), 't');
  log('Le 4e bulletin complet clôt automatiquement le vote (4 bulletins comptés)');

  const result = (await call(tom, `polls/${pollId}`)).data.result;
  // [libellé, rang, « Pas ce soir », « Carrément »]
  assert.deepEqual(result.ranking.map((r) => [r.label, r.rank, r.no, r.yes]), [
    ['Film A', 1, 0, 3], ['Film B', 1, 0, 3], ['Film C', 3, 2, 1], ['Film D', 4, 2, 0],
  ]);
  assert.equal(result.tiedOptionIds.length, 2);
  assert.equal(result.winnerId, null);
  log('Classement correct : moins de « Pas ce soir », puis plus de « Carrément » ; égalité A/B');

  // Deux membres lancent le tirage en même temps : un seul résultat enregistré.
  const [d1, d2] = await Promise.all([call(lea, `polls/${pollId}/draw`, {}), call(gwen, `polls/${pollId}/draw`, {})]);
  assert.equal(d1.data.result.winnerId, d2.data.result.winnerId);
  const winnerLabel = d1.data.options.find((o) => o.id === d1.data.result.winnerId).label;
  assert.ok(['Film A', 'Film B'].includes(winnerLabel));
  const again = await call(alex, `polls/${pollId}/draw`, {});
  assert.equal(again.data.result.winnerId, d1.data.result.winnerId);
  log(`Tirage au sort enregistré côté serveur : « ${winnerLabel} », identique même si relancé`);

  for (const page of [gwen, alex, lea, tom]) {
    await page.goto(`${BASE}/#/vote/${pollId}`);
    await page.reload();
    const shown = (await page.locator('.winner-label').textContent()).trim();
    assert.equal(shown, winnerLabel, `${page.name} voit le même résultat`);
  }
  log('Les quatre téléphones affichent le même résultat');

  assert.equal((await call(lea, `polls/${pollId}/answers`, { optionId: optionA, value: 0 })).status, 409);
  log('Après la clôture, les réponses ne peuvent plus changer');

  /* ---------- 11. Clôture anticipée : seuls les bulletins complets comptent ---------- */
  await gwen.goto(`${BASE}/#/nouveau`);
  await gwen.getByRole('button', { name: 'On joue à quoi ?' }).click();
  const gOptions = gwen.getByLabel('Option', { exact: true });
  await gOptions.nth(0).fill('Jeu 1');
  await gOptions.nth(1).fill('Jeu 2');
  await gwen.getByRole('button', { name: 'Ouvrir le vote' }).click();
  await gwen.getByRole('heading', { name: 'On joue à quoi ?' }).waitFor();
  const poll2 = gwen.url().split('/').pop();
  assert.equal(await gwen.getByRole('button', { name: 'Clôturer le vote maintenant' }).isDisabled(), true);

  await answer(gwen, 'Jeu 1', 'Ça me va');
  await answer(gwen, 'Jeu 2', 'Carrément');
  await tom.goto(`${BASE}/#/vote/${poll2}`);
  await answer(tom, 'Jeu 1', 'Carrément'); // Tom ne répond qu'à moitié
  await alex.goto(`${BASE}/#/vote/${poll2}`);
  await answer(alex, 'Jeu 1', 'Pas ce soir');
  await answer(alex, 'Jeu 2', 'Ça me va');

  await gwen.reload();
  gwen.once('dialog', (d) => d.accept());
  await gwen.getByRole('button', { name: 'Clôturer le vote maintenant' }).click();
  await gwen.getByText('2 bulletins comptés sur 4').waitFor();
  const early = (await call(gwen, `polls/${poll2}`)).data.result;
  assert.deepEqual(early.countedNames.sort(), ['Alex', 'Gwen']);
  assert.equal(early.ranking[0].label, 'Jeu 2');
  assert.equal(early.ranking.find((r) => r.label === 'Jeu 1').yes, 0, 'le bulletin incomplet de Tom est ignoré');
  log('Clôture anticipée par l\'administratrice : 2 bulletins complets comptés sur 4, Tom ignoré');

  await lea.goto(`${BASE}/#/historique`);
  await lea.getByText('On joue à quoi ?').waitFor();
  await lea.getByText('On regarde quoi ce soir ?').waitFor();
  log('Les deux votes figurent dans l\'historique');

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

  const firstIdea = sql("SELECT id FROM ideas WHERE title = 'Film D'");
  const leaId = sql("SELECT id FROM profiles WHERE name = 'Léa'");
  assert.equal((await call(other, `polls/${pollId}`)).status, 404);
  assert.equal((await call(other, `polls/${pollId}/answers`, { optionId: optionA, value: 2 })).status, 404);
  assert.equal((await call(other, `polls/${pollId}/options`, { label: 'Intrus' })).status, 404);
  assert.equal((await call(other, `polls/${pollId}/draw`, {})).status, 404);
  assert.equal((await call(other, `ideas/${firstIdea}/delete`, {})).status, 404);
  assert.equal((await call(other, 'admin/invitations', { profileId: leaId })).status, 404);
  assert.equal((await call(other, 'admin/devices/revoke', { profileId: leaId })).status, 404);
  const otherHome = (await call(other, 'home')).data;
  assert.deepEqual([otherHome.current, otherHome.history], [null, []]);
  assert.deepEqual((await call(other, 'ideas')).data.ideas, []);
  assert.deepEqual((await call(other, 'history')).data.polls, []);
  assert.deepEqual((await call(other, 'admin/devices')).data.profiles.map((p) => p.name), ['Sam', 'Gwen']);
  const stolenIdea = await call(other, 'polls', { question: 'Q ?', options: [{ ideaId: firstIdea }, { label: 'B' }] });
  assert.equal(stolenIdea.status, 404);
  log('La seconde famille ne voit ni ne modifie rien de la première (votes, idées, membres, appareils)');

  // Chaque famille a son propre vote en cours, et sa clôture automatique à 2 membres.
  const otherPoll = await call(other, 'polls', { question: 'On sort ?', options: [{ label: 'Parc' }, { label: 'Musée' }] });
  assert.equal(otherPoll.status, 201);
  for (const option of otherPoll.data.options) {
    await call(other, `polls/${otherPoll.data.id}/answers`, { optionId: option.id, value: 2 });
  }
  const otherKid = await newPhone('Famille Autre – enfant');
  await otherKid.goto(BASE);
  const kidInvite = await call(other, 'admin/invitations', { profileId: otherHome && (await call(other, 'admin/devices')).data.profiles[1].id });
  await call(otherKid, 'invitations/accept', { token: kidInvite.data.url.split('/').pop() });
  let last;
  for (const option of otherPoll.data.options) {
    last = await call(otherKid, `polls/${otherPoll.data.id}/answers`, { optionId: option.id, value: option.label === 'Parc' ? 2 : 0 });
  }
  assert.equal(last.data.closed, true);
  assert.equal(last.data.result.countedCount, 2);
  assert.equal((await call(lea, 'home')).data.history.some((p) => p.question === 'On sort ?'), false);
  assert.equal((await call(otherKid, `polls/${pollId}`)).status, 404);
  log('Vote de la seconde famille clos automatiquement à 2 membres, invisible pour la première');

  /* ---------- 15. Ajout d'un membre ---------- */
  const added = await call(gwenNew, 'admin/members', { name: 'Zoé', kind: 'child' });
  assert.equal(added.status, 201);
  assert.deepEqual(added.data.members.map((m) => `${m.name}:${m.kind}`), ['Gwen:adult', 'Alex:adult', 'Léa:child', 'Tom:child', 'Zoé:child']);
  assert.equal((await call(gwenNew, 'admin/members', { name: 'zoé', kind: 'child' })).status, 409);
  assert.equal((await call(alex, 'admin/members', { name: 'Max', kind: 'child' })).status, 403);
  log('L\'administratrice ajoute Zoé (enfant) ; doublon et non-admin refusés');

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
  await browser.close();
}
