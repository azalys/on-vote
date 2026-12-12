// On vote ? — application monopage, sans framework.
// Toutes les données viennent de api.php ; le serveur applique les règles
// (droits, confidentialité des réponses). L'interface ne fait qu'afficher.

const REFRESH_MS = 5000;
const ANSWERS = [
  { value: 2, label: 'Carrément', emoji: '😍' },
  { value: 1, label: 'Ça me va', emoji: '👍' },
  { value: 0, label: 'Pas ce soir', emoji: '🌙' },
];

const $app = document.getElementById('app');
const $header = document.getElementById('app-header');
const $tabbar = document.getElementById('tabbar');
const $toast = document.getElementById('toast');

const state = {
  session: null,      // réponse de /session
  controller: null,   // vue affichée : { refresh?, destroy? }
  timer: null,
  installPrompt: null,
};

/* ------------------------------------------------------------------ */
/* Outils                                                             */
/* ------------------------------------------------------------------ */

/** Crée un élément : h('button', { class: 'btn', onclick }, 'Texte', enfant…) */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function api(path, body) {
  const options = {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-OnVote': '1', Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
  };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch('api.php/' + path, options);
  } catch {
    throw new ApiError('Pas de connexion. Vérifie le réseau puis réessaie.', 'network', 0);
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    /* réponse vide ou non JSON */
  }
  if (!response.ok) {
    const error = new ApiError(data?.message || 'Erreur inattendue.', data?.error || 'unknown', response.status);
    if (response.status === 401 && state.session?.status === 'member') {
      signedOut(error.code);
    }
    throw error;
  }
  return data;
}

let toastTimer;
function toast(message, isError = false) {
  $toast.textContent = message;
  $toast.classList.toggle('error', isError);
  $toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($toast.hidden = true), isError ? 5000 : 2800);
}

/** Les dates PostgreSQL (« 2026-12-09 13:32:49.731+00 ») converties pour tous les navigateurs. */
function parseDate(value) {
  if (!value) return null;
  const iso = String(value).replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1').replace(/\+00(:00)?$/, 'Z');
  return new Date(iso);
}

function formatDate(value) {
  const date = parseDate(value);
  if (!date) return '';
  return date.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
}

function timeAgo(value) {
  const date = parseDate(value);
  if (!date) return '';
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'à l\'instant';
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  return 'le ' + formatDate(value);
}

function plural(count, singular, pluralForm = singular + 's') {
  return `${count} ${count > 1 ? pluralForm : singular}`;
}

function memberPosition(id) {
  const member = (state.session?.members || []).find((m) => m.id === id);
  return member ? member.position : 1;
}

function avatar(name, id, large = false, position = null) {
  const color = ((position ?? (id ? memberPosition(id) : 1)) - 1) % 8 + 1;
  return h('span', { class: `avatar avatar-${color}${large ? ' avatar-lg' : ''}`, 'aria-hidden': 'true' },
    (name || '?').charAt(0).toUpperCase());
}

function notice(type, ...content) {
  return h('div', { class: `notice notice-${type}`, role: type === 'error' ? 'alert' : null }, ...content);
}

function errorBox(container) {
  return {
    show(message) {
      container.replaceChildren(notice('error', message));
    },
    clear() {
      container.replaceChildren();
    },
  };
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Lien copié');
  } catch {
    const field = h('textarea', { readonly: true });
    field.value = text;
    document.body.append(field);
    field.select();
    document.execCommand('copy');
    field.remove();
    toast('Lien copié');
  }
}

/** Empêche un double envoi et affiche l'état « en cours » sur un bouton. */
async function busy(button, task) {
  if (button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (button.textContent !== label && button.isConnected) button.textContent = label;
  }
}

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function platform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'other';
}

function go(hash, replace = false) {
  if (replace) {
    history.replaceState(null, '', hash);
    route();
  } else if (location.hash === hash) {
    route();
  } else {
    location.hash = hash;
  }
}

/* ------------------------------------------------------------------ */
/* Session et navigation                                              */
/* ------------------------------------------------------------------ */

async function loadSession() {
  state.session = await api('session');
  return state.session;
}

function signedOut(code) {
  state.session = { ...state.session, status: code === 'revoked' ? 'revoked' : 'anonymous' };
  stopRefresh();
  route();
}

function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { name: parts[0] || 'accueil', param: parts[1] || null };
}

function stopRefresh() {
  clearInterval(state.timer);
  state.timer = null;
}

function startRefresh() {
  stopRefresh();
  if (!state.controller?.refresh) return;
  state.timer = setInterval(() => {
    if (!document.hidden) state.controller?.refresh?.();
  }, REFRESH_MS);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.session?.status === 'member') {
    // Retour dans l'onglet : on vérifie la session et on rafraîchit tout de suite.
    state.controller?.refresh?.();
  }
});

function renderChrome(tab) {
  const member = state.session?.status === 'member';
  $header.hidden = false;
  $tabbar.hidden = !member;
  $app.classList.toggle('no-nav', !member);
  $header.replaceChildren(
    h('a', { class: 'logo', href: '#/' }, 'On vote ', h('span', {}, '?')),
    member
      ? h('a', { class: 'me-chip', href: '#/reglages', 'aria-label': 'Réglages' },
          avatar(state.session.me.name, state.session.me.id), state.session.me.name, ' ⚙️')
      : ''
  );
  $tabbar.querySelectorAll('a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

const MEMBER_VIEWS = {
  accueil: { tab: 'home', view: viewHome },
  nouveau: { tab: 'home', view: viewNewPoll },
  vote: { tab: 'home', view: viewPoll },
  reserve: { tab: 'reserve', view: viewReserve },
  historique: { tab: 'history', view: viewHistory },
  reglages: { tab: null, view: viewSettings },
  rejoindre: { tab: null, view: viewJoin },
};

const GUEST_VIEWS = {
  creer: viewSetup,
  rejoindre: viewJoin,
  recuperer: viewRecover,
  transfert: viewTransfer,
};

function route() {
  state.controller?.destroy?.();
  state.controller = null;
  stopRefresh();
  const { name, param } = parseRoute();
  const session = state.session;
  $app.replaceChildren();
  window.scrollTo(0, 0);

  if (session.status === 'member') {
    const entry = MEMBER_VIEWS[name] || MEMBER_VIEWS.accueil;
    renderChrome(entry.tab);
    state.controller = entry.view($app, param) || null;
  } else {
    renderChrome(null);
    if (GUEST_VIEWS[name]) state.controller = GUEST_VIEWS[name]($app, param) || null;
    else state.controller = viewWelcome($app);
  }
  startRefresh();
}

window.addEventListener('hashchange', route);

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  state.installPrompt = event;
});

/* ------------------------------------------------------------------ */
/* Accueil                                                            */
/* ------------------------------------------------------------------ */

function memberStatusList(members, { phase = 'vote', counted = [], onRemind = null } = {}) {
  return h('ul', { class: 'members' }, members.map((m) => {
    let status;
    let done;
    if (phase === 'closed') {
      done = counted.includes(m.name);
      status = done ? '✓ compté' : 'non compté';
    } else if (phase === 'propose') {
      done = m.ready;
      status = m.ready ? '✓ prêt' : 'réfléchit…';
    } else {
      done = m.complete;
      if (m.complete) status = '✓ a voté';
      else if (m.answered > 0) status = 'en cours';
      else status = 'pas encore';
    }
    const remind = onRemind && m.remindable
      ? h('button', {
          type: 'button', class: 'remind-btn', title: `Relancer ${m.name}`, 'aria-label': `Relancer ${m.name} par une notification`,
          onclick: (event) => onRemind(m, event.currentTarget),
        }, '🔔')
      : '';
    return h('li', { class: 'member' + (done ? ' done' : '') },
      avatar(m.name, m.id),
      h('div', { class: 'member-text' },
        h('div', { class: 'member-name' }, m.name, m.isMe ? ' (moi)' : ''),
        h('div', { class: 'member-status' }, status),
        m.remindable && m.remindedAt ? h('div', { class: 'member-reminded' }, `🔔 relancé ${timeAgo(m.remindedAt)}`) : ''),
      remind);
  }));
}

/** Bouton « Annuler ce vote » : supprime le vote en cours pour tout le monde et revient à l'accueil. */
function cancelButton(pollId, label = 'Annuler ce vote et revenir au début') {
  const button = h('button', { type: 'button', class: 'btn btn-danger btn-block' }, label);
  button.addEventListener('click', () => {
    if (!confirm('Annuler ce vote ? Il disparaît pour toute la famille (propositions et votes compris). Vous pourrez en lancer un autre.')) return;
    busy(button, async () => {
      try {
        await api(`polls/${pollId}/cancel`, {});
        toast('Vote annulé : vous pouvez en lancer un autre');
        if (location.hash === '#/' || location.hash === '') route();
        else go('#/', true);
      } catch (error) {
        toast(error.message, true);
      }
    });
  });
  return button;
}

function cancelCard(pollId) {
  return h('section', { class: 'card stack' },
    h('h2', {}, 'Annuler ce vote'),
    h('p', { class: 'hint' }, 'Pour repartir de zéro : le vote est supprimé pour tout le monde, sans résultat, et vous revenez à l\'accueil.'),
    cancelButton(pollId));
}

/** 🔔 Relance un membre qui n'a pas encore répondu ; renvoie la vue du vote à jour. */
async function remindMember(pollId, member, button, onDone) {
  await busy(button, async () => {
    try {
      const next = await api(`polls/${pollId}/remind`, { profileId: member.id });
      toast(`🔔 ${next.reminded} a été relancé`);
      onDone?.(next);
    } catch (error) {
      toast(error.message, true);
    }
  });
}

function viewHome(container) {
  const currentZone = h('div', {}, h('div', { class: 'spinner' }, 'Chargement…'));
  const historyZone = h('div');
  container.append(currentZone, notificationPrompt(), historyZone);
  let last = '';

  async function refresh() {
    let data;
    try {
      data = await api('home');
    } catch (error) {
      if (error.status !== 401) currentZone.replaceChildren(notice('error', error.message));
      return;
    }
    const json = JSON.stringify(data);
    if (json === last) return;
    last = json;
    renderCurrent(data.current);
    renderHistory(data.history);
  }

  function renderCurrent(poll) {
    if (!poll) {
      currentZone.replaceChildren(
        h('div', { class: 'card center' },
          h('span', { class: 'emoji', 'aria-hidden': 'true' }, '🍿'),
          h('h1', {}, 'Pas de vote en cours'),
          h('p', { class: 'muted' }, 'Choisis un ou plusieurs thèmes : chacun propose une idée, puis toute la famille vote.'),
          h('a', { class: 'btn btn-block', href: '#/nouveau' }, '＋ Lancer un vote')));
      return;
    }
    let line;
    let action;
    if (poll.phase === 'propose') {
      line = `Propositions · ${poll.readyCount} sur ${poll.members.length} prêts`;
      action = poll.myReady ? 'Voir qui est prêt' : '💡 Faire ma proposition';
    } else {
      line = `Vote · ${poll.completeCount} sur ${poll.members.length} ont voté · ${plural(poll.optionCount, 'proposition')}`;
      action = poll.myRemaining === 0 ? 'Voir le vote' : `Voter (${plural(poll.myRemaining, 'proposition')} à évaluer)`;
    }
    currentZone.replaceChildren(
      h('section', { class: 'card card-highlight', 'aria-labelledby': 'current-title' },
        h('p', { class: 'muted small' }, `Vote en cours · lancé par ${poll.createdBy}`),
        h('h1', { id: 'current-title' }, poll.question),
        poll.themes.length ? h('div', { class: 'chips poll-themes' }, poll.themes.map((t) => h('span', { class: 'tag' }, t))) : '',
        h('p', { class: 'progress-line' }, line),
        memberStatusList(poll.members, {
          phase: poll.phase,
          onRemind: (m, button) => remindMember(poll.id, m, button, () => { last = ''; refresh(); }),
        }),
        poll.members.some((m) => m.remindable) ? h('p', { class: 'hint' }, 'Quelqu\'un met du temps ? Touche 🔔 pour lui envoyer une notification.') : '',
        h('div', { class: 'stack' },
          h('a', { class: 'btn btn-block', href: `#/vote/${poll.id}` }, action),
          poll.canCancel ? cancelButton(poll.id, 'Annuler ce vote') : '')),
      h('button', { class: 'btn btn-secondary btn-block', disabled: true }, '＋ Lancer un vote'),
      h('p', { class: 'hint center' }, 'Un seul vote à la fois : termine celui-ci pour en lancer un autre.'));
  }

  function renderHistory(polls) {
    historyZone.replaceChildren(
      h('section', { class: 'card' },
        h('h2', {}, 'Votes précédents'),
        polls.length
          ? h('ul', { class: 'list' }, polls.map((p) => historyItem(p, () => { last = ''; refresh(); })))
          : h('p', { class: 'muted' }, 'Aucun vote terminé pour l\'instant.'),
        polls.some((p) => p.canDelete) ? h('p', { class: 'hint' }, 'Glisse un vote vers la gauche pour le supprimer.') : '',
        polls.length ? h('a', { class: 'btn btn-ghost btn-block', href: '#/historique' }, 'Tout l\'historique') : ''));
  }

  refresh();
  return { refresh };
}

/**
 * Élément d'historique. S'il peut être supprimé, on le glisse vers la gauche
 * pour faire apparaître le bouton « Supprimer » (au clavier : le bouton
 * devient visible quand il reçoit le focus).
 */
function historyItem(poll, onDeleted) {
  const result = poll.winner
    ? `🏆 ${poll.winner}`
    : poll.pendingDraw ? '🎲 Égalité, tirage au sort à faire' : '—';
  const link = h('a', { class: 'list-link list-item-main', href: `#/vote/${poll.id}` },
    h('div', { class: 'list-item-title' }, poll.question),
    h('div', { class: 'small' }, result),
    h('div', { class: 'small muted' }, `${formatDate(poll.closedAt)} · ${plural(poll.counted, 'bulletin')} compté${poll.counted > 1 ? 's' : ''}`));
  const content = h('div', { class: 'swipe-content' }, link, h('span', { 'aria-hidden': 'true' }, '›'));
  if (!poll.canDelete) return h('li', { class: 'list-item' }, content);

  const deleteButton = h('button', { type: 'button', class: 'swipe-delete', 'aria-label': `Supprimer « ${poll.question} » de l'historique` }, '🗑 Supprimer');
  const item = h('li', { class: 'list-item swipe-item' }, deleteButton, content);
  const OPEN = -104;
  let startX = 0;
  let startY = 0;
  let offset = 0;
  let base = 0;
  let dragging = false;
  let moved = false;

  const setOffset = (x, animate) => {
    offset = x;
    content.style.transition = animate ? 'transform .2s ease' : 'none';
    content.style.transform = x ? `translateX(${x}px)` : '';
    item.classList.toggle('swipe-open', x <= OPEN / 2);
  };

  content.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    dragging = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    base = offset;
  });
  content.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!moved && Math.abs(dx) < 8) return;
    if (!moved && Math.abs(dy) > Math.abs(dx)) { dragging = false; return; } // défilement vertical
    moved = true;
    content.setPointerCapture?.(event.pointerId);
    setOffset(Math.max(OPEN - 20, Math.min(0, base + dx)), false);
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    if (moved) setOffset(offset < OPEN / 2 ? OPEN : 0, true);
  };
  content.addEventListener('pointerup', end);
  content.addEventListener('pointercancel', end);
  // Après un glissement, le relâchement ne doit pas ouvrir le vote.
  link.addEventListener('click', (event) => {
    if (moved || offset !== 0) {
      event.preventDefault();
      if (!moved) setOffset(0, true);
      moved = false;
    }
  });
  deleteButton.addEventListener('focus', () => setOffset(OPEN, true));
  deleteButton.addEventListener('click', async () => {
    if (!confirm(`Supprimer « ${poll.question} » de l'historique ? C'est définitif, pour toute la famille.`)) {
      setOffset(0, true);
      return;
    }
    try {
      await api(`polls/${poll.id}/delete`, {});
      item.remove();
      toast('Vote supprimé de l\'historique');
      onDeleted?.();
    } catch (error) {
      toast(error.message, true);
      setOffset(0, true);
    }
  });
  return item;
}

function viewHistory(container) {
  const zone = h('div', {}, h('div', { class: 'spinner' }, 'Chargement…'));
  container.append(h('h1', {}, 'Historique'), zone);
  let last = '';
  async function refresh() {
    try {
      const data = await api('history');
      const json = JSON.stringify(data);
      if (json === last) return;
      last = json;
      zone.replaceChildren(data.polls.length
        ? h('div', { class: 'card' },
            h('ul', { class: 'list' }, data.polls.map((p) => historyItem(p, () => { last = ''; refresh(); }))),
            data.polls.some((p) => p.canDelete) ? h('p', { class: 'hint' }, 'Glisse un vote vers la gauche pour le supprimer.') : '')
        : h('div', { class: 'empty' }, h('span', { class: 'emoji' }, '📜'), 'Les votes terminés apparaîtront ici.'));
    } catch (error) {
      if (error.status !== 401) zone.replaceChildren(notice('error', error.message));
    }
  }
  refresh();
  return { refresh };
}

/* ------------------------------------------------------------------ */
/* Réserve d'idées                                                    */
/* ------------------------------------------------------------------ */

function categoryChips(categories, selected, onChange, { allowAll = false } = {}) {
  const wrap = h('div', { class: 'chips', role: 'group' });
  const values = allowAll ? ['Toutes', ...categories] : categories;
  const draw = () => {
    wrap.replaceChildren(...values.map((c) =>
      h('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(c === selected),
        onclick: () => { selected = c; draw(); onChange(c); },
      }, c)));
  };
  draw();
  return wrap;
}

function viewReserve(container) {
  const categories = state.session.categories;
  let category = categories[0];
  let filter = 'Toutes';
  let ideas = [];
  let last = '';

  const errors = h('div');
  const title = h('input', { type: 'text', id: 'idea-title', maxlength: '80', required: true, placeholder: 'Ex. : Le Voyage de Chihiro', autocomplete: 'off' });
  const url = h('input', { type: 'url', id: 'idea-url', maxlength: '500', placeholder: 'https://… (facultatif)', inputmode: 'url', autocomplete: 'off' });
  const submit = h('button', { type: 'submit', class: 'btn btn-block' }, 'Garder cette idée');
  const form = h('form', { class: 'card', novalidate: true },
    h('h2', {}, 'Nouvelle idée'),
    errors,
    h('div', { class: 'form-group' }, h('label', { class: 'field', for: 'idea-title' }, 'Titre'), title),
    h('div', { class: 'form-group' }, h('span', { class: 'field' }, 'Catégorie'),
      categoryChips(categories, category, (c) => (category = c))),
    h('div', { class: 'form-group' }, h('label', { class: 'field', for: 'idea-url' }, 'Lien'), url,
      h('p', { class: 'hint' }, 'Une bande-annonce, la règle du jeu, le site du lieu…')),
    submit);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!title.value.trim()) {
      errorBox(errors).show('Donne un titre à ton idée.');
      title.focus();
      return;
    }
    busy(submit, async () => {
      try {
        await api('ideas', { title: title.value, category, url: url.value });
        title.value = '';
        url.value = '';
        errorBox(errors).clear();
        toast('Idée ajoutée à la réserve');
        await refresh();
      } catch (error) {
        errorBox(errors).show(error.message);
      }
    });
  });

  const listZone = h('div');
  const filterZone = categoryChips(categories, filter, (c) => { filter = c; drawList(); }, { allowAll: true });
  container.append(
    h('h1', {}, 'Réserve d\'idées'),
    h('p', { class: 'muted' }, 'Gardez ici vos envies. Au moment de lancer un vote, il suffira de piocher dedans.'),
    form,
    h('section', { class: 'card' }, h('h2', {}, 'Nos idées'), filterZone, h('div', { class: 'stack' }, listZone)));

  function drawList() {
    const shown = ideas.filter((i) => filter === 'Toutes' || i.category === filter);
    listZone.replaceChildren(shown.length
      ? h('ul', { class: 'list' }, shown.map((idea) =>
          h('li', { class: 'list-item' },
            h('div', { class: 'list-item-main' },
              h('div', { class: 'list-item-title' }, idea.title),
              h('div', { class: 'small muted' }, h('span', { class: 'tag' }, idea.category), ` · ajoutée par ${idea.author}`),
              idea.url ? h('a', { class: 'small', href: idea.url, target: '_blank', rel: 'noopener noreferrer' }, 'Ouvrir le lien ↗') : null),
            idea.canDelete
              ? h('button', {
                  class: 'icon-btn', type: 'button', 'aria-label': `Supprimer ${idea.title}`,
                  onclick: async () => {
                    if (!confirm(`Supprimer « ${idea.title} » de la réserve ?`)) return;
                    try {
                      await api(`ideas/${idea.id}/delete`, {});
                      toast('Idée supprimée');
                      refresh();
                    } catch (error) {
                      toast(error.message, true);
                    }
                  },
                }, '🗑')
              : null)))
      : h('p', { class: 'empty' }, filter === 'Toutes' ? 'La réserve est vide pour l\'instant.' : 'Aucune idée dans cette catégorie.'));
  }

  async function refresh() {
    try {
      const data = await api('ideas');
      const json = JSON.stringify(data);
      if (json === last) return;
      last = json;
      ideas = data.ideas;
      drawList();
    } catch (error) {
      if (error.status !== 401) listZone.replaceChildren(notice('error', error.message));
    }
  }
  refresh();
  return { refresh };
}

/* ------------------------------------------------------------------ */
/* Nouveau vote                                                       */
/* ------------------------------------------------------------------ */

function viewNewPoll(container) {
  const categories = state.session.categories;
  const themes = new Set();
  const errors = h('div');
  const question = h('input', { type: 'text', id: 'question', maxlength: '120', placeholder: 'On fait quoi samedi ?', autocomplete: 'off' });

  const themeZone = h('div', { class: 'chips', role: 'group', 'aria-label': 'Thèmes du vote' });
  const drawThemes = () => themeZone.replaceChildren(...categories.map((c) =>
    h('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(themes.has(c)),
      onclick: () => { themes.has(c) ? themes.delete(c) : themes.add(c); drawThemes(); },
    }, c)));
  drawThemes();

  const submit = h('button', { type: 'submit', class: 'btn btn-block' }, 'Lancer le vote');
  const form = h('form', { novalidate: true },
    h('h1', {}, 'Nouveau vote'),
    errors,
    h('section', { class: 'card' },
      h('h2', {}, 'Les thèmes'),
      h('p', { class: 'hint' }, 'Un ou plusieurs. Chacun pourra piocher une idée de la réserve dans ces thèmes, ou écrire la sienne.'),
      themeZone),
    h('section', { class: 'card' },
      h('div', { class: 'form-group' },
        h('label', { class: 'field', for: 'question' }, 'La question (facultatif)'), question,
        h('p', { class: 'hint' }, 'Sans question, le titre reprend les thèmes.'))),
    h('section', { class: 'card' },
      h('h2', {}, 'Comment ça marche'),
      h('ol', { class: 'steps' },
        h('li', {}, 'Chacun choisit une proposition et appuie sur « Je suis prêt ».'),
        h('li', {}, 'Quand tout le monde est prêt, les propositions sont dévoilées.'),
        h('li', {}, 'Chacun vote pour les propositions des autres (pas la sienne).'))),
    h('div', { class: 'sticky-actions' }, submit));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!themes.size) {
      errorBox(errors).show('Choisis au moins un thème.');
      return;
    }
    busy(submit, async () => {
      try {
        const poll = await api('polls', { question: question.value, themes: [...themes] });
        toast('Vote lancé : à chacun sa proposition !');
        go(`#/vote/${poll.id}`, true);
      } catch (error) {
        errorBox(errors).show(error.message);
        window.scrollTo(0, 0);
      }
    });
  });

  container.append(form);
}

/* ------------------------------------------------------------------ */
/* Vote                                                               */
/* ------------------------------------------------------------------ */

function viewPoll(container, pollId) {
  let data = null;
  let last = '';
  let ideas = null;
  let choice = null;            // idée choisie dans la réserve (phase propositions)
  const pending = new Map();    // réponses en cours d'envoi : optionId → valeur

  const headZone = h('div', {}, h('div', { class: 'spinner' }, 'Chargement…'));
  const bodyZone = h('div');
  const membersZone = h('div');
  const actionsZone = h('div');

  // Formulaire de proposition : construit une seule fois pour ne jamais perdre la saisie.
  const proposeErrors = h('div');
  const ideasZone = h('div', {}, h('p', { class: 'muted' }, 'Chargement des idées…'));
  const freeInput = h('input', { type: 'text', id: 'free-proposal', maxlength: '80', placeholder: 'Écris ton idée', autocomplete: 'off' });
  const filterZone = h('div', { class: 'idea-filters' });
  const choiceZone = h('div');
  let ideaFilter = 'Tout';
  const readyButton = h('button', { type: 'submit', class: 'btn btn-block' }, '✋ Je suis prêt');
  const proposeForm = h('form', { class: 'card', novalidate: true },
    h('h2', {}, 'Ta proposition'),
    h('p', { class: 'hint' }, 'Une seule idée. Les autres ne la verront qu\'une fois tout le monde prêt.'),
    proposeErrors,
    h('div', { class: 'form-group' },
      h('label', { class: 'field', for: 'free-proposal' }, 'J\'ai une idée :'), freeInput),
    h('h3', {}, 'Pas d\'idée ? Je pioche dans la réserve d\'idées :'),
    filterZone,
    ideasZone,
    h('div', { class: 'sticky-actions' }, choiceZone, readyButton));
  const proposeZone = h('div', { hidden: true }, proposeForm);

  freeInput.addEventListener('input', () => {
    if (freeInput.value.trim() && choice) choice = null;
    drawIdeas();
  });

  proposeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const label = freeInput.value.trim();
    if (!choice && !label) {
      errorBox(proposeErrors).show('Choisis une idée dans la liste ou écris la tienne.');
      return;
    }
    busy(readyButton, async () => {
      try {
        apply(await api(`polls/${pollId}/proposal`, choice ? { ideaId: choice.id } : { label }));
        errorBox(proposeErrors).clear();
        toast(data.phase === 'vote' ? 'Tout le monde est prêt : place au vote !' : 'C\'est noté, tu es prêt !');
      } catch (error) {
        errorBox(proposeErrors).show(error.message);
      }
    });
  });

  async function loadIdeas() {
    if (ideas) return;
    try {
      ideas = (await api('ideas')).ideas;
    } catch (error) {
      ideasZone.replaceChildren(notice('error', error.message));
      return;
    }
    drawIdeas();
  }

  function drawIdeas() {
    if (!ideas || !data) return;
    const label = freeInput.value.trim();
    choiceZone.replaceChildren(choice?.title || label
      ? h('p', { class: 'small center' }, 'Ta proposition : ', h('strong', {}, choice?.title || label))
      : '');
    const inThemes = ideas.filter((i) => data.themes.includes(i.category));
    if (!inThemes.length) {
      filterZone.replaceChildren();
      ideasZone.replaceChildren(h('p', { class: 'muted' },
        `Aucune idée de la réserve dans ${data.themes.length > 1 ? 'ces thèmes' : 'ce thème'}. Écris la tienne au-dessus.`));
      return;
    }
    // Filtre par type, utile seulement s'il y a plusieurs thèmes.
    if (!['Tout', ...data.themes].includes(ideaFilter)) ideaFilter = 'Tout';
    filterZone.replaceChildren(data.themes.length > 1
      ? h('div', { class: 'chips', role: 'group', 'aria-label': 'Filtrer les suggestions' }, ['Tout', ...data.themes].map((t) => {
          const count = t === 'Tout' ? inThemes.length : inThemes.filter((i) => i.category === t).length;
          return h('button', {
            type: 'button', class: 'chip', 'aria-pressed': String(t === ideaFilter),
            onclick: () => { ideaFilter = t; drawIdeas(); },
          }, `${t} (${count})`);
        }))
      : '');
    const available = inThemes.filter((i) => ideaFilter === 'Tout' || i.category === ideaFilter);
    if (!available.length) {
      ideasZone.replaceChildren(h('p', { class: 'muted' }, `Aucune idée « ${ideaFilter} » dans la réserve.`));
      return;
    }
    ideasZone.replaceChildren(h('div', { role: 'radiogroup', 'aria-label': 'Idées de la réserve' }, available.map((idea) =>
      h('button', {
        type: 'button', class: 'picker-item', role: 'radio', 'aria-checked': String(choice?.id === idea.id),
        onclick: () => {
          choice = choice?.id === idea.id ? null : idea;
          if (choice) freeInput.value = '';
          errorBox(proposeErrors).clear();
          drawIdeas();
        },
      },
      h('span', { class: 'picker-check picker-radio', 'aria-hidden': 'true' }),
      h('span', {}, h('strong', {}, idea.title), h('br'), h('span', { class: 'small muted' }, idea.category))))));
  }

  container.append(headZone, bodyZone, proposeZone, membersZone, actionsZone);

  function apply(next) {
    const json = JSON.stringify(next);
    if (json === last) return;
    last = json;
    const wasProposing = data?.phase === 'propose';
    data = next;
    if (wasProposing && data.phase === 'vote') toast('Tout le monde est prêt : place au vote !');
    render();
  }

  async function refresh() {
    try {
      apply(await api(`polls/${pollId}`));
    } catch (error) {
      if (error.status === 404 && data && !data.closed) {
        toast('Ce vote a été annulé');
        go('#/', true);
      } else if (error.status === 404) headZone.replaceChildren(notice('error', error.message), h('a', { class: 'btn btn-block', href: '#/' }, 'Retour à l\'accueil'));
      else if (error.status !== 401 && !data) headZone.replaceChildren(notice('error', error.message));
    }
  }

  function myAnswer(option) {
    return pending.has(option.id) ? pending.get(option.id) : option.myAnswer;
  }

  async function answer(option, value) {
    pending.set(option.id, value);
    render();
    try {
      const next = await api(`polls/${pollId}/answers`, { optionId: option.id, value });
      pending.delete(option.id);
      apply(next);
      if (next.closed) toast('Tout le monde a voté : voici le résultat !');
    } catch (error) {
      pending.delete(option.id);
      toast(error.message, true);
      last = '';
      refresh();
    }
  }

  function optionCard(option) {
    if (option.mine) {
      return h('article', { class: 'option option-mine', 'aria-label': option.label },
        h('h3', { class: 'option-title' }, option.label),
        h('div', { class: 'option-meta' }, '⭐ Ta proposition : tu ne votes pas pour elle',
          option.url ? [' · ', h('a', { href: option.url, target: '_blank', rel: 'noopener noreferrer' }, 'voir le lien ↗')] : ''));
    }
    const current = myAnswer(option);
    return h('article', { class: 'option', 'aria-label': option.label },
      h('h3', { class: 'option-title' }, option.label),
      option.url ? h('div', { class: 'option-meta' }, h('a', { href: option.url, target: '_blank', rel: 'noopener noreferrer' }, 'voir le lien ↗')) : '',
      h('div', { class: 'answers', role: 'group', 'aria-label': `Mon avis sur ${option.label}` },
        ANSWERS.map((a) => h('button', {
          type: 'button',
          class: `answer answer-${a.value}` + (pending.get(option.id) === a.value ? ' saving' : ''),
          'aria-pressed': String(current === a.value),
          onclick: () => { if (current !== a.value) answer(option, a.value); },
        }, h('span', { class: 'emoji', 'aria-hidden': 'true' }, a.emoji), a.label))));
  }

  function render() {
    if (!data) return;
    const labels = { propose: 'Propositions en cours', vote: 'Vote en cours', closed: `Vote terminé · ${formatDate(data.closedAt)}` };
    headZone.replaceChildren(
      h('p', { class: 'muted small' }, labels[data.phase], data.phase !== 'closed' ? ` · lancé par ${data.createdBy.name}` : ''),
      h('h1', {}, data.question),
      data.themes.length ? h('div', { class: 'chips poll-themes' }, data.themes.map((t) => h('span', { class: 'tag' }, t))) : '');

    proposeZone.hidden = !(data.phase === 'propose' && !data.mySubmission);
    if (data.phase === 'propose') {
      renderProposing();
      if (!proposeZone.hidden) loadIdeas().then(drawIdeas);
    } else if (data.phase === 'vote') {
      renderVoting();
    } else {
      renderResults();
    }

    const titles = {
      propose: `Qui est prêt ? ${data.readyCount}/${data.memberCount}`,
      vote: `Qui a voté ? ${data.completeCount}/${data.memberCount}`,
      closed: 'Participation',
    };
    const hints = {
      propose: 'Les propositions restent secrètes jusqu\'à ce que tout le monde soit prêt.',
      vote: 'Les choix des autres restent secrets jusqu\'à la fin du vote.',
    };
    membersZone.replaceChildren(h('section', { class: 'card' },
      h('h2', {}, titles[data.phase]),
      hints[data.phase] ? h('p', { class: 'hint' }, hints[data.phase]) : '',
      memberStatusList(data.members, { phase: data.phase, counted: data.result?.countedNames || [], onRemind: remind }),
      data.members.some((m) => m.remindable) ? h('p', { class: 'hint' }, 'Quelqu\'un met du temps ? Touche 🔔 pour lui envoyer une notification.') : ''));

    renderActions();
  }

  function remind(member, button) {
    return remindMember(pollId, member, button, apply);
  }

  function renderProposing() {
    if (!data.mySubmission) {
      bodyZone.replaceChildren();
      return;
    }
    const changeButton = h('button', { type: 'button', class: 'btn btn-secondary btn-block change-proposal' }, 'Changer ma proposition');
    changeButton.addEventListener('click', () => busy(changeButton, async () => {
      try {
        const previous = data.mySubmission;
        const next = await api(`polls/${pollId}/proposal/withdraw`, {});
        choice = previous.ideaId ? { id: previous.ideaId, title: previous.label } : null;
        freeInput.value = previous.ideaId ? '' : previous.label;
        apply(next);
        drawIdeas();
      } catch (error) {
        toast(error.message, true);
      }
    }));
    const waiting = data.memberCount - data.readyCount;
    bodyZone.replaceChildren(
      notice('success',
        h('p', {}, h('strong', {}, '✓ Tu es prêt !'), ' Ta proposition : ', h('strong', {}, data.mySubmission.label)),
        h('p', {}, waiting > 0 ? `On attend encore ${plural(waiting, 'personne')}. Le vote s'ouvrira tout seul.` : 'Le vote va s\'ouvrir.')),
      changeButton);
  }

  function renderVoting() {
    const toRate = data.options.filter((o) => !o.mine);
    const remaining = toRate.filter((o) => myAnswer(o) === null).length;
    const parts = [];
    if (remaining === 0) {
      parts.push(notice('success', h('p', {}, h('strong', {}, '✓ C\'est tout bon !'),
        ' Tu peux changer d\'avis jusqu\'à la clôture du vote.')));
    } else {
      parts.push(h('p', { class: 'progress-line' }, `Encore ${plural(remaining, 'proposition')} à évaluer`));
    }
    parts.push(...toRate.map(optionCard), ...data.options.filter((o) => o.mine).map(optionCard));
    bodyZone.replaceChildren(...parts);
  }

  function renderActions() {
    actionsZone.replaceChildren();
    if (!data.canManage || data.phase === 'closed') return;

    if (data.phase === 'propose') {
      const startButton = h('button', { type: 'button', class: 'btn btn-secondary btn-block', disabled: !data.canStart }, 'Ouvrir le vote sans attendre');
      startButton.addEventListener('click', () => {
        if (!confirm(`Ouvrir le vote maintenant avec les propositions des ${data.readyCount} personnes prêtes ?`)) return;
        busy(startButton, async () => {
          try {
            apply(await api(`polls/${pollId}/start`, {}));
          } catch (error) {
            toast(error.message, true);
          }
        });
      });
      actionsZone.append(h('section', { class: 'card stack' },
        h('h2', {}, 'Quelqu\'un ne répond pas ?'),
        h('p', { class: 'hint' }, data.canStart
          ? 'Tu peux ouvrir le vote avec les propositions déjà faites. Ceux qui n\'ont rien proposé voteront quand même.'
          : 'Possible dès que deux personnes sont prêtes.'),
        startButton));
      actionsZone.append(cancelCard(pollId));
      return;
    }

    const closeButton = h('button', { type: 'button', class: 'btn btn-danger btn-block', disabled: !data.canClose },
      'Clôturer le vote maintenant');
    closeButton.addEventListener('click', () => {
      const count = data.completeCount;
      if (!confirm(`Clôturer maintenant ? Seuls les ${plural(count, 'bulletin complet', 'bulletins complets')} (sur ${data.memberCount}) seront comptés.`)) return;
      busy(closeButton, async () => {
        try {
          apply(await api(`polls/${pollId}/close`, {}));
        } catch (error) {
          toast(error.message, true);
        }
      });
    });
    actionsZone.append(h('section', { class: 'card' },
      h('h2', {}, 'Clôturer plus tôt'),
      h('p', { class: 'hint' }, data.canClose
        ? `Le vote se termine tout seul quand les ${data.memberCount} ont voté. Tu peux aussi le clôturer maintenant : seuls les bulletins complets (${data.completeCount}) seront comptés.`
        : 'Possible dès qu\'au moins une personne a évalué toutes les propositions.'),
      closeButton),
    cancelCard(pollId));
  }

  function renderResults() {
    const r = data.result;
    const byId = Object.fromEntries(data.options.map((o) => [o.id, o]));
    const parts = [];
    const tied = r.tiedOptionIds.map((id) => byId[id]?.label).filter(Boolean);
    const by = (id) => (byId[id]?.proposedBy?.length ? `proposé par ${byId[id].proposedBy.join(' et ')}` : '');

    if (r.winnerId) {
      parts.push(h('section', { class: 'winner', 'aria-live': 'polite' },
        h('div', { 'aria-hidden': 'true' }, r.drawn ? '🎲' : '🏆'),
        h('div', { class: 'muted small' }, r.drawn ? `Tiré au sort par ${r.drawnBy} parmi ${tied.join(', ')}` : 'Le choix de la famille'),
        h('div', { class: 'winner-label' }, byId[r.winnerId]?.label || ''),
        h('div', { class: 'small muted' }, by(r.winnerId)),
        byId[r.winnerId]?.url ? h('a', { href: byId[r.winnerId].url, target: '_blank', rel: 'noopener noreferrer' }, 'Ouvrir le lien ↗') : ''));
    } else if (tied.length > 1) {
      const drawButton = h('button', { type: 'button', class: 'btn btn-block' }, '🎲 Tirer au sort');
      drawButton.addEventListener('click', () => busy(drawButton, async () => {
        try {
          apply(await api(`polls/${pollId}/draw`, {}));
        } catch (error) {
          toast(error.message, true);
        }
      }));
      parts.push(h('section', { class: 'winner' },
        h('div', { 'aria-hidden': 'true' }, '⚖️'),
        h('div', { class: 'winner-label' }, 'Égalité !'),
        h('p', {}, tied.join(' · ')),
        h('p', { class: 'small muted' }, 'Le tirage est fait une seule fois par le serveur : tout le monde verra le même résultat.'),
        drawButton));
    }

    parts.push(h('section', { class: 'card' },
      h('h2', {}, 'Classement'),
      h('p', { class: 'hint' }, 'Les propositions avec le moins de « Pas ce soir » passent devant ; à égalité, celles avec le plus de « Carrément ». Personne ne vote pour sa propre proposition.'),
      h('ol', { class: 'ranking' }, r.ranking.map((row) =>
        h('li', { class: row.rank === 1 ? 'first' : '' },
          h('span', { class: 'rank', 'aria-label': `Rang ${row.rank}` }, row.rank),
          h('div', {},
            h('div', { class: 'list-item-title' }, row.label),
            h('div', { class: 'small muted' }, by(row.optionId)),
            h('div', { class: 'tally' },
              h('span', {}, '😍 ', h('b', {}, row.yes), ' Carrément'),
              h('span', {}, '👍 ', h('b', {}, row.ok), ' Ça me va'),
              h('span', {}, '🌙 ', h('b', {}, row.no), ' Pas ce soir'))))))));

    parts.push(notice('info',
      h('p', {}, h('strong', {}, `${plural(r.countedCount, 'bulletin')} compté${r.countedCount > 1 ? 's' : ''} sur ${data.memberCount}`),
        r.countedNames.length ? ` (${r.countedNames.join(', ')})` : ''),
      h('p', {}, r.automatic ? 'Clôturé automatiquement : tout le monde avait voté.' : `Clôturé par ${r.closedBy}. Seuls les bulletins complets sont comptés.`)));
    bodyZone.replaceChildren(...parts);
  }

  refresh();
  return { refresh };
}

/* ------------------------------------------------------------------ */
/* Réglages, appareils et installation                                */
/* ------------------------------------------------------------------ */

function drawQr(canvas, text) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const scale = 8;
  const margin = 2;
  const size = (count + margin * 2) * scale;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) ctx.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale);
    }
  }
}

function countdown(expiresAt) {
  const seconds = Math.max(0, Math.round((parseDate(expiresAt).getTime() - Date.now()) / 1000));
  if (!seconds) return 'expiré';
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`;
}

function installHelp() {
  const os = platform();
  const parts = [];
  if (isStandalone()) {
    parts.push(notice('success', 'L\'app est ouverte depuis l\'écran d\'accueil. 👍'));
  } else if (os === 'ios') {
    parts.push(h('ol', { class: 'steps' },
      h('li', {}, 'Ouvre cette page dans ', h('strong', {}, 'Safari'), '.'),
      h('li', {}, 'Touche le bouton ', h('strong', {}, 'Partager'), ' (carré avec une flèche vers le haut).'),
      h('li', {}, 'Choisis ', h('strong', {}, '« Sur l\'écran d\'accueil »'), ', puis « Ajouter ».'),
      h('li', {}, 'Ouvre l\'app depuis la nouvelle icône. Si elle te demande de rejoindre la famille, génère ci-dessous un code de transfert et saisis-le dans l\'app.')));
  } else if (os === 'android') {
    if (state.installPrompt) {
      parts.push(h('button', {
        type: 'button', class: 'btn btn-block',
        onclick: async () => {
          state.installPrompt.prompt();
          await state.installPrompt.userChoice;
          state.installPrompt = null;
        },
      }, '📲 Installer l\'app'));
    }
    parts.push(h('ol', { class: 'steps' },
      h('li', {}, 'Dans Chrome, touche le menu ', h('strong', {}, '⋮'), ' en haut à droite.'),
      h('li', {}, 'Choisis ', h('strong', {}, '« Installer l\'application »'), ' ou « Ajouter à l\'écran d\'accueil ».'),
      h('li', {}, 'Ouvre l\'app depuis l\'icône. Si elle te demande de rejoindre la famille, utilise un code de transfert (ci-dessous).')));
  } else {
    parts.push(h('p', {}, 'Sur téléphone : Safari (iPhone) → Partager → « Sur l\'écran d\'accueil » ; Chrome (Android) → menu ⋮ → « Installer l\'application ».'));
  }
  if (!window.isSecureContext) {
    parts.push(notice('warn', 'L\'installation nécessite une adresse en https://. En test sur le Wi-Fi (http), utilise simplement le navigateur.'));
  }
  return parts;
}

function transferSection() {
  const zone = h('div');
  const button = h('button', { type: 'button', class: 'btn btn-secondary btn-block' }, 'Générer un code de transfert');
  button.addEventListener('click', () => busy(button, async () => {
    try {
      const data = await api('transfer/create', {});
      zone.replaceChildren(
        h('div', { class: 'recovery-code', 'aria-label': 'Code de transfert' }, data.code),
        h('p', { class: 'hint' }, `Valable ${data.minutes} minutes, une seule fois. Dans l'app installée, choisis « J'ai installé l'app » et saisis ce code. Ce navigateur sera alors déconnecté : l'association passe à l'app.`));
    } catch (error) {
      zone.replaceChildren(notice('error', error.message));
    }
  }));
  return h('div', { class: 'stack' }, button, zone);
}

function viewSettings(container) {
  const { me, family } = state.session;
  container.append(
    h('h1', {}, 'Réglages'),
    h('section', { class: 'card' },
      h('div', { class: 'input-row' }, avatar(me.name, me.id, true),
        h('div', {}, h('div', { class: 'list-item-title' }, me.name, me.isAdmin ? ' · administrateur' : ''),
          h('div', { class: 'muted small' }, family.name))),
      h('p', { class: 'small muted' },
        'Ce navigateur est associé à ton profil, sans compte ni e-mail. Si tu effaces les données du navigateur, utilises la navigation privée ou un autre navigateur, il faudra une nouvelle association.')),
    h('section', { class: 'card' },
      h('h2', {}, '📲 Ajouter à l\'écran d\'accueil'),
      ...installHelp(),
      h('h3', {}, 'Transférer vers l\'app installée'),
      h('p', { class: 'small muted' }, 'Sur iPhone, l\'app installée peut ne pas partager la connexion de Safari. Ce code permet de la reprendre sans nouvelle invitation.'),
      transferSection()),
    notificationSection(),
    h('p', { class: 'small muted center' },
      h('a', { href: 'confidentialite.php', target: '_blank', rel: 'noopener' }, 'Politique de confidentialité'),
      ` · Version ${document.querySelector('meta[name="app-version"]')?.content || 'locale'}`));

  if (!me.isAdmin) return null;

  const devicesZone = h('div', {}, h('p', { class: 'muted' }, 'Chargement…'));
  const warningZone = h('div');
  const invites = new Map(); // profileId → { url, expiresAt }
  let profiles = [];
  let last = '';

  const recoveryZone = h('div');
  const recoveryButton = h('button', { type: 'button', class: 'btn btn-secondary btn-block' }, 'Générer un nouveau code de récupération');
  recoveryButton.addEventListener('click', () => {
    if (!confirm('Générer un nouveau code ? L\'ancien ne fonctionnera plus.')) return;
    busy(recoveryButton, async () => {
      try {
        const data = await api('admin/recovery', {});
        recoveryZone.replaceChildren(recoveryCodeBlock(data.recoveryCode));
      } catch (error) {
        recoveryZone.replaceChildren(notice('error', error.message));
      }
    });
  });

  // Ajout d'un membre (naissance, enfant qui a désormais un téléphone…).
  let newKind = 'child';
  const memberErrors = h('div');
  const memberName = h('input', { type: 'text', maxlength: '30', autocomplete: 'off', 'aria-label': 'Prénom du nouveau membre', placeholder: 'Prénom' });
  const addMemberButton = h('button', { type: 'submit', class: 'btn btn-secondary btn-block' }, '＋ Ajouter à la famille');
  const memberForm = h('form', { class: 'stack', novalidate: true },
    h('h3', {}, 'Ajouter un membre'),
    memberErrors,
    memberName,
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Adulte ou enfant' },
      ...[['adult', 'Adulte'], ['child', 'Enfant']].map(([kind, label]) => {
        const chip = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(kind === newKind) }, label);
        chip.addEventListener('click', () => {
          newKind = kind;
          chip.parentElement.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
        });
        return chip;
      })),
    addMemberButton);
  memberForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!memberName.value.trim()) return memberName.focus();
    busy(addMemberButton, async () => {
      try {
        const data = await api('admin/members', { name: memberName.value, kind: newKind });
        state.session.members = data.members;
        toast(`${memberName.value.trim()} fait maintenant partie de la famille`);
        memberName.value = '';
        errorBox(memberErrors).clear();
        last = '';
        await refresh();
      } catch (error) {
        errorBox(memberErrors).show(error.message);
      }
    });
  });

  container.append(
    h('section', { class: 'card' },
      h('h2', {}, '👨‍👩‍👧‍👦 Membres et appareils'),
      h('p', { class: 'small muted' }, 'Un téléphone par personne. Pour associer un téléphone, génère son QR code et scanne-le avec l\'appareil photo de ce téléphone.'),
      warningZone,
      devicesZone,
      memberForm),
    h('section', { class: 'card' },
      h('h2', {}, '🔑 Code de récupération'),
      h('p', { class: 'small muted' }, 'Il permet de remplacer ton téléphone d\'administrateur (perte, changement). Il a été affiché à la création de la famille. Si tu l\'as perdu, génères-en un nouveau et garde-le en lieu sûr.'),
      recoveryButton, recoveryZone),
    deleteFamilySection(family));

  async function invite(profile, button) {
    await busy(button, async () => {
      try {
        const data = await api('admin/invitations', { profileId: profile.id });
        invites.set(profile.id, data);
        last = '';
        drawDevices();
      } catch (error) {
        toast(error.message, true);
      }
    });
  }

  async function revoke(profile, button) {
    if (!confirm(`Déconnecter le téléphone de ${profile.name} ? Il ne pourra plus rien voir ni voter, même s'il est ouvert.`)) return;
    await busy(button, async () => {
      try {
        await api('admin/devices/revoke', { profileId: profile.id });
        toast(`Appareil de ${profile.name} déconnecté`);
        last = '';
        await refresh();
      } catch (error) {
        toast(error.message, true);
      }
    });
  }

  function invitePanel(profile, data) {
    const canvas = h('canvas', { role: 'img', 'aria-label': `QR code d'invitation pour ${profile.name}` });
    drawQr(canvas, data.url);
    const link = h('input', { type: 'text', class: 'link-field', readonly: true, value: data.url, 'aria-label': 'Lien d\'invitation' });
    return h('div', { class: 'qr-box stack' },
      canvas,
      h('p', { class: 'small' }, `À scanner par le téléphone de ${profile.name}. Expire dans `,
        h('strong', { 'data-expires': data.expiresAt }, countdown(data.expiresAt)), '.'),
      h('p', { class: 'hint' }, 'iPhone : l\'appareil photo suffit. Android : si l\'appareil photo ne réagit pas, utilise Google Lens (icône Lens de l\'appareil photo ou appli Google) ou active « Scanner les codes QR » dans les réglages de l\'appareil photo (Samsung). Sinon, envoie le lien ci-dessous.'),
      link,
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-secondary btn-small', onclick: () => copyText(data.url) }, '📋 Copier le lien'),
        navigator.share
          ? h('button', { type: 'button', class: 'btn btn-secondary btn-small', onclick: () => navigator.share({ title: 'On vote ?', text: `Invitation pour ${profile.name}`, url: data.url }).catch(() => {}) }, '📤 Partager')
          : null),
      h('p', { class: 'hint' }, 'Lien confidentiel, valable une seule fois pendant 15 minutes. Envoie-le uniquement à cette personne.'));
  }

  function drawDevices() {
    const json = JSON.stringify([profiles, [...invites.entries()]]);
    if (json === last) return;
    last = json;
    devicesZone.replaceChildren(h('ul', { class: 'list' }, profiles.map((profile) => {
      const pending = invites.get(profile.id);
      const actions = [];
      let status;
      if (profile.device) {
        status = `✓ Associé · ${profile.device.label} · actif ${timeAgo(profile.device.lastSeen)} · ${profile.device.notifications ? '🔔 notifications activées' : '🔕 notifications non activées'}`;
        if (!profile.isMe) {
          const button = h('button', { type: 'button', class: 'btn btn-danger btn-small' }, 'Révoquer');
          button.addEventListener('click', () => revoke(profile, button));
          actions.push(button);
        }
      } else {
        status = pending ? 'Invitation en attente' : 'Aucun téléphone associé';
        const button = h('button', { type: 'button', class: 'btn btn-small' }, pending ? 'Nouveau QR code' : 'Générer le QR code');
        button.addEventListener('click', () => invite(profile, button));
        actions.push(button);
      }
      return h('li', { class: 'device-item' },
        h('div', { class: 'input-row' },
          avatar(profile.name, profile.id, false, profile.position),
          h('div', { class: 'list-item-main' },
            h('div', { class: 'list-item-title' }, profile.name, profile.isAdmin ? ' · admin' : '', profile.isMe ? ' (moi)' : ''),
            h('div', { class: 'small muted' }, profile.kind === 'child' ? 'Enfant' : 'Adulte'),
            h('div', { class: 'small muted' }, status)),
          actions),
        pending && !profile.device ? invitePanel(profile, pending) : null);
    })));
  }

  async function refresh() {
    try {
      const data = await api('admin/devices');
      // Une invitation utilisée ou expirée disparaît de l'écran.
      for (const profile of data.profiles) {
        const pending = invites.get(profile.id);
        if (pending && profile.device) {
          invites.delete(profile.id);
          toast(`${profile.name} a rejoint la famille 🎉`);
        } else if (pending && parseDate(pending.expiresAt) < new Date()) {
          invites.delete(profile.id);
        }
      }
      profiles = data.profiles;
      warningZone.replaceChildren(data.appUrlWarning ? notice('warn', data.appUrlWarning) : '');
      drawDevices();
    } catch (error) {
      if (error.status !== 401) devicesZone.replaceChildren(notice('error', error.message));
    }
  }

  const ticker = setInterval(() => {
    document.querySelectorAll('[data-expires]').forEach((el) => (el.textContent = countdown(el.dataset.expires)));
  }, 1000);

  refresh();
  return { refresh, destroy: () => clearInterval(ticker) };
}

/* ------------------------------------------------------------------ */
/* Écrans hors famille : création, invitation, récupération, transfert */
/* ------------------------------------------------------------------ */

/** Suppression définitive de l'espace familial (administrateur). */
function deleteFamilySection(family) {
  const errors = h('div');
  const input = h('input', { type: 'text', id: 'delete-family', autocomplete: 'off', placeholder: family.name });
  const button = h('button', { type: 'submit', class: 'btn btn-danger btn-block' }, 'Supprimer définitivement');
  const form = h('form', { class: 'card stack', novalidate: true },
    h('h2', {}, '🗑 Supprimer l\'espace de la famille'),
    h('p', { class: 'small muted' }, 'Efface définitivement toutes les données de la famille : membres, téléphones associés, idées, votes et historique. Impossible à annuler.'),
    errors,
    h('label', { class: 'field', for: 'delete-family' }, `Pour confirmer, écris le nom de la famille : « ${family.name} »`),
    input,
    button);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!confirm('Dernière confirmation : supprimer toutes les données de la famille ?')) return;
    busy(button, async () => {
      try {
        await api('admin/family/delete', { confirm: input.value });
        await loadSession();
        toast('L\'espace de la famille a été supprimé');
        go('#/', true);
      } catch (error) {
        errorBox(errors).show(error.message);
      }
    });
  });
  return form;
}

function recoveryCodeBlock(code) {
  return h('div', { class: 'stack' },
    h('div', { class: 'recovery-code', 'aria-label': 'Code de récupération' }, code),
    h('button', { type: 'button', class: 'btn btn-secondary btn-block', onclick: () => copyText(code) }, '📋 Copier le code'),
    h('p', { class: 'hint' }, 'Garde-le hors de ce téléphone (gestionnaire de mots de passe, papier rangé). Il ne sera plus affiché.'));
}

function associationNote() {
  return h('p', { class: 'small muted' },
    'Pas de compte ni d\'e-mail : c\'est ce navigateur qui est associé à ton profil. Si tu effaces ses données, utilises la navigation privée ou un autre navigateur, il faudra une nouvelle association.');
}

/** Compteur − / + accessible (gros boutons). */
function stepper({ id, label, value, min, max, onChange }) {
  const output = h('output', { class: 'stepper-value', id: `${id}-value`, 'aria-live': 'polite' }, value);
  const minus = h('button', { type: 'button', class: 'stepper-btn', 'aria-label': `Retirer un ${label.toLowerCase().replace(/s$/, '')}` }, '−');
  const plus = h('button', { type: 'button', class: 'stepper-btn', 'aria-label': `Ajouter un ${label.toLowerCase().replace(/s$/, '')}` }, '+');
  const sync = () => {
    output.textContent = value;
    minus.disabled = value <= min();
    plus.disabled = value >= max();
  };
  minus.addEventListener('click', () => { if (value > min()) { value--; onChange(value); sync(); } });
  plus.addEventListener('click', () => { if (value < max()) { value++; onChange(value); sync(); } });
  const el = h('div', { class: 'stepper', role: 'group', 'aria-labelledby': `${id}-label` },
    h('span', { class: 'stepper-label', id: `${id}-label` }, label), minus, output, plus);
  el.sync = sync;
  sync();
  return el;
}

function viewSetup(container) {
  const limits = state.session.limits;
  const errors = h('div');
  const familyName = h('input', { type: 'text', id: 'family-name', maxlength: '60', placeholder: 'La famille Martin', autocomplete: 'off' });

  // Les champs déjà remplis sont conservés quand on change les nombres.
  const adults = [];
  const children = [];
  let adminIndex = 0; // parmi les adultes
  const namesZone = h('div');

  function makeInput(kind, i) {
    const label = kind === 'adult' ? 'Adulte' : 'Enfant';
    return h('input', {
      type: 'text', maxlength: '30', autocomplete: 'off',
      'aria-label': `Prénom ${label.toLowerCase()} ${i + 1}`, placeholder: `${label} ${i + 1} – prénom`,
    });
  }
  function resize(list, kind, count) {
    while (list.length < count) list.push(makeInput(kind, list.length));
    list.length = count;
  }
  function drawNames() {
    if (adminIndex >= adults.length) adminIndex = 0;
    namesZone.replaceChildren(
      h('h3', {}, 'Adultes'),
      h('p', { class: 'hint' }, 'Coche « moi » à côté de ton prénom : ce téléphone deviendra le tien et sera administrateur.'),
      ...adults.map((input, i) => h('div', { class: 'input-row' }, input,
        h('label', { class: 'chip' },
          h('input', { type: 'radio', name: 'me', checked: i === adminIndex, 'aria-label': `C'est moi (adulte ${i + 1})`, onchange: () => (adminIndex = i) }),
          ' moi'))),
      children.length ? h('h3', {}, 'Enfants') : '',
      ...children.map((input) => h('div', { class: 'input-row' }, input)));
  }

  const total = () => adults.length + children.length;
  let adultStepper;
  let childStepper;
  adultStepper = stepper({
    id: 'adults', label: 'Adultes', value: 2,
    min: () => Math.max(1, limits.minMembers - children.length),
    max: () => Math.min(limits.maxAdults, limits.maxMembers - children.length),
    onChange: (n) => { resize(adults, 'adult', n); drawNames(); childStepper?.sync(); },
  });
  childStepper = stepper({
    id: 'children', label: 'Enfants', value: 2,
    min: () => Math.max(0, limits.minMembers - adults.length),
    max: () => Math.min(limits.maxChildren, limits.maxMembers - adults.length),
    onChange: (n) => { resize(children, 'child', n); drawNames(); adultStepper.sync(); },
  });
  resize(adults, 'adult', 2);
  resize(children, 'child', 2);
  drawNames();
  adultStepper.sync();
  childStepper.sync();

  const submit = h('button', { type: 'submit', class: 'btn btn-block' }, 'Créer notre espace');
  const form = h('form', { novalidate: true },
    h('h1', {}, 'Créer l\'espace de ma famille'),
    h('p', {}, 'Un espace privé pour choisir ensemble un film, un jeu ou une sortie. Seuls les membres de ta famille y auront accès.'),
    errors,
    h('section', { class: 'card' },
      h('div', { class: 'form-group' }, h('label', { class: 'field', for: 'family-name' }, 'Nom de la famille'), familyName),
      h('h2', {}, 'Qui fait partie de la famille ?'),
      h('div', { class: 'stack' }, adultStepper, childStepper),
      h('p', { class: 'hint' }, `Entre ${limits.minMembers} et ${limits.maxMembers} personnes. Tu pourras ajouter quelqu'un plus tard.`)),
    h('section', { class: 'card' }, h('h2', {}, 'Les prénoms'), namesZone),
    h('section', { class: 'card' }, associationNote()),
    submit,
    h('a', { class: 'btn btn-ghost btn-block', href: '#/' }, 'Annuler'));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const members = [
      ...adults.map((input) => ({ name: input.value.trim(), kind: 'adult' })),
      ...children.map((input) => ({ name: input.value.trim(), kind: 'child' })),
    ];
    const missing = [...adults, ...children].find((input) => !input.value.trim());
    if (missing) {
      errorBox(errors).show(`Renseigne les ${total()} prénoms.`);
      missing.focus();
      return;
    }
    busy(submit, async () => {
      try {
        const data = await api('setup', {
          familyName: familyName.value, members, adminIndex,
        });
        await loadSession();
        showRecoveryCode(container, data.recoveryCode, 'Espace créé !');
      } catch (error) {
        errorBox(errors).show(error.message);
        window.scrollTo(0, 0);
      }
    });
  });
  container.append(form);
}

/** Affiche le code de récupération une seule fois, avant d'entrer dans l'app. */
function showRecoveryCode(container, code, title) {
  renderChrome(null);
  $tabbar.hidden = true;
  const confirmBox = h('input', { type: 'checkbox', id: 'saved' });
  const next = h('button', { type: 'button', class: 'btn btn-block', disabled: true, onclick: () => go('#/reglages', true) }, 'Continuer');
  confirmBox.addEventListener('change', () => (next.disabled = !confirmBox.checked));
  container.replaceChildren(
    h('h1', {}, title),
    h('section', { class: 'card stack' },
      h('h2', {}, '🔑 Ton code de récupération'),
      h('p', {}, 'Si tu changes ou perds ce téléphone, ce code permettra de récupérer ton rôle d\'administrateur. Il ne marche qu\'une fois ; un nouveau code te sera alors donné.'),
      recoveryCodeBlock(code),
      h('label', { class: 'input-row', for: 'saved' }, confirmBox, 'J\'ai bien noté mon code')),
    next);
}

function viewWelcome(container) {
  const revoked = state.session.status === 'revoked';
  container.append(
    h('h1', {}, revoked ? 'Cet appareil a été déconnecté' : 'Bonjour ! 👋'),
    revoked
      ? notice('warn', 'L\'administrateur de la famille a retiré l\'accès de ce navigateur. Demande-lui une nouvelle invitation si besoin.')
      : h('p', {}, 'Bienvenue sur On vote ?, l\'appli pour choisir ensemble un film, un jeu ou une sortie en famille. Ce téléphone n\'est encore associé à aucune famille.'),
    isStandalone() ? h('section', { class: 'card card-highlight' },
      h('h2', {}, 'Tu viens d\'installer l\'app ?'),
      h('p', {}, 'Dans le navigateur déjà associé, va dans Réglages → « Générer un code de transfert », puis saisis-le ici.'),
      h('a', { class: 'btn btn-block', href: '#/transfert' }, 'Entrer un code de transfert')) : '',
    h('section', { class: 'card' },
      h('h2', {}, 'Rejoindre ma famille'),
      h('ol', { class: 'steps' },
        h('li', {}, 'Demande à l\'administrateur d\'ouvrir Réglages → Appareils de la famille.'),
        h('li', {}, 'Il génère le QR code de ton profil.'),
        h('li', {}, 'Scanne-le avec l\'appareil photo de ce téléphone, ou ouvre le lien qu\'il t\'envoie.')),
      associationNote()),
    revoked ? '' : h('section', { class: 'card stack' },
      h('h2', {}, 'Nouvelle famille ?'),
      h('p', {}, 'Crée l\'espace privé de ta famille, puis invite chacun avec un QR code.'),
      h('a', { class: 'btn btn-block', href: '#/creer' }, 'Créer l\'espace de ma famille')),
    h('section', { class: 'card stack' },
      h('h2', {}, 'Autres cas'),
      isStandalone() ? null : h('a', { class: 'btn btn-secondary btn-block', href: '#/transfert' }, 'J\'ai installé l\'app : code de transfert'),
      h('a', { class: 'btn btn-secondary btn-block', href: '#/recuperer' }, 'Je suis l\'administrateur et j\'ai changé de téléphone')),
    h('p', { class: 'small muted center' }, h('a', { href: 'confidentialite.php', target: '_blank', rel: 'noopener' }, 'Politique de confidentialité')));
}

function viewJoin(container, token) {
  const zone = h('div', {}, h('div', { class: 'spinner' }, 'Vérification de l\'invitation…'));
  container.append(zone);

  (async () => {
    let invitation;
    try {
      invitation = await api('invitations/preview', { token: token || '' });
    } catch (error) {
      zone.replaceChildren(
        h('h1', {}, 'Invitation impossible'),
        notice('error', error.message),
        h('a', { class: 'btn btn-secondary btn-block', href: '#/' }, 'Retour'));
      return;
    }
    if (invitation.alreadyAssociated) {
      zone.replaceChildren(
        h('h1', {}, 'Déjà associé'),
        notice('warn', `Ce navigateur est déjà associé au profil de ${invitation.alreadyAssociated}. L'invitation pour ${invitation.profileName} n'a pas été utilisée : ouvre-la sur le bon téléphone.`),
        h('a', { class: 'btn btn-block', href: '#/' }, 'Aller à l\'accueil'));
      return;
    }
    const errors = h('div');
    const join = h('button', { type: 'button', class: 'btn btn-block' }, 'Rejoindre la famille');
    join.addEventListener('click', () => busy(join, async () => {
      try {
        const data = await api('invitations/accept', { token });
        await loadSession();
        toast(`Bienvenue ${data.profileName} !`);
        go('#/', true);
      } catch (error) {
        errorBox(errors).show(error.message);
      }
    }));
    zone.replaceChildren(
      h('section', { class: 'card center stack' },
        h('p', { class: 'muted' }, `Invitation de ${invitation.familyName}`),
        h('div', {}, avatar(invitation.profileName, null, true)),
        h('h1', {}, invitation.profileName),
        h('p', {}, 'Ce téléphone va devenir celui de ', h('strong', {}, invitation.profileName), '.'),
        errors,
        join,
        h('p', { class: 'hint' }, 'Ce n\'est pas toi ? Ne touche à rien et préviens l\'administrateur.')),
      h('section', { class: 'card' }, associationNote()));
  })();
}

function codeForm({ title, intro, label, placeholder, buttonLabel, submitTo, onSuccess }) {
  const errors = h('div');
  const input = h('input', { type: 'text', id: 'code', class: 'code-input', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder });
  const submit = h('button', { type: 'submit', class: 'btn btn-block' }, buttonLabel);
  const form = h('form', { novalidate: true },
    h('h1', {}, title),
    h('p', {}, intro),
    errors,
    h('section', { class: 'card' },
      h('div', { class: 'form-group' }, h('label', { class: 'field', for: 'code' }, label), input),
      submit),
    h('a', { class: 'btn btn-ghost btn-block', href: '#/' }, 'Annuler'));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!input.value.trim()) return input.focus();
    busy(submit, async () => {
      try {
        onSuccess(await api(submitTo, { code: input.value }));
      } catch (error) {
        errorBox(errors).show(error.message);
      }
    });
  });
  return form;
}

function viewRecover(container) {
  container.append(codeForm({
    title: 'Nouveau téléphone administrateur',
    intro: 'Saisis le code de récupération reçu à la création de la famille. L\'ancien téléphone administrateur sera déconnecté.',
    label: 'Code de récupération',
    placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX',
    buttonLabel: 'Récupérer mon profil',
    submitTo: 'recover',
    onSuccess: async (data) => {
      await loadSession();
      showRecoveryCode(container, data.recoveryCode, `Re-bonjour ${data.profileName} !`);
    },
  }));
}

function viewTransfer(container) {
  container.append(codeForm({
    title: 'Code de transfert',
    intro: 'Dans le navigateur déjà associé à ton profil : Réglages → « Générer un code de transfert ». Saisis ce code ici.',
    label: 'Code de transfert',
    placeholder: 'XXXX-XXXX',
    buttonLabel: 'Continuer ici',
    submitTo: 'transfer/redeem',
    onSuccess: async (data) => {
      await loadSession();
      toast(`C'est bon, ${data.profileName} !`);
      go('#/', true);
    },
  }));
}

/* ------------------------------------------------------------------ */
/* Notifications                                                      */
/* ------------------------------------------------------------------ */

/** 'ok', 'ios-install' (iPhone : il faut l'app de l'écran d'accueil), 'insecure' ou 'unsupported'. */
function pushSupport() {
  if (!window.isSecureContext) return 'insecure';
  if (platform() === 'ios' && !isStandalone()) return 'ios-install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  return 'ok';
}

function base64UrlToBytes(value) {
  const base64 = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

async function pushSubscription() {
  if (pushSupport() !== 'ok') return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

/** À appeler depuis un clic (le navigateur exige un geste de l'utilisateur). */
async function enablePush() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notifications refusées. Tu peux les autoriser dans les réglages du téléphone, puis réessayer.');
  }
  const { publicKey } = await api('push/key');
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
  }
  await api('push/subscribe', subscription.toJSON());
  return subscription;
}

async function disablePush() {
  const subscription = await pushSubscription();
  if (!subscription) return;
  await api('push/unsubscribe', { endpoint: subscription.endpoint }).catch(() => {});
  await subscription.unsubscribe();
}

/** Au démarrage : si les notifications sont déjà actives, on (re)donne l'abonnement au serveur. */
async function syncPush() {
  try {
    if (pushSupport() !== 'ok' || Notification.permission !== 'granted') return;
    const subscription = await pushSubscription();
    if (subscription) await api('push/subscribe', subscription.toJSON());
  } catch {
    /* sans gravité : on réessaiera au prochain démarrage */
  }
}

/** Bloc « Notifications » des réglages. */
function notificationSection() {
  const zone = h('div', { class: 'stack' });
  const section = h('section', { class: 'card' }, h('h2', {}, '🔔 Notifications'),
    h('p', { class: 'small muted' }, 'Sois prévenu dès qu\'un vote est ouvert.'), zone);

  async function draw() {
    const support = pushSupport();
    if (support === 'ios-install') {
      zone.replaceChildren(notice('info', 'Sur iPhone, les notifications marchent seulement dans l\'app ajoutée à l\'écran d\'accueil (iOS 16.4 ou plus récent). Installe-la (voir plus bas), ouvre-la depuis son icône, puis reviens ici.'));
      return;
    }
    if (support === 'insecure') {
      zone.replaceChildren(notice('warn', 'Les notifications nécessitent une adresse en https://.'));
      return;
    }
    if (support === 'unsupported') {
      zone.replaceChildren(notice('warn', 'Ce navigateur ne gère pas les notifications.'));
      return;
    }
    const subscription = await pushSubscription().catch(() => null);
    if (subscription && Notification.permission === 'granted') {
      const testResult = h('div');
      const testButton = h('button', { type: 'button', class: 'btn btn-secondary btn-block' }, 'Envoyer une notification d\'essai');
      testButton.addEventListener('click', () => busy(testButton, async () => {
        try {
          await api('push/subscribe', subscription.toJSON());
          const { sent, errors } = await api('push/test', {});
          if (sent) {
            toast('Notification envoyée : elle doit arriver dans quelques secondes');
            testResult.replaceChildren();
          } else {
            testResult.replaceChildren(notice('error',
              h('p', {}, h('strong', {}, 'La notification n\'a pas pu partir.')),
              h('p', { class: 'small' }, 'Détail : ', (errors || []).join(' · ') || 'inconnu'),
              h('p', { class: 'small' }, 'Essaie « Désactiver sur cet appareil » puis « Activer les notifications ». Si ça recommence, envoie ce détail.')));
          }
        } catch (error) {
          toast(error.message, true);
        }
      }));
      const offButton = h('button', { type: 'button', class: 'btn btn-ghost btn-block' }, 'Désactiver sur cet appareil');
      offButton.addEventListener('click', () => busy(offButton, async () => {
        await disablePush();
        toast('Notifications désactivées');
        draw();
      }));
      zone.replaceChildren(notice('success', '✓ Activées sur cet appareil.'), testButton, testResult, offButton);
      return;
    }
    if (Notification.permission === 'denied') {
      zone.replaceChildren(notice('warn', 'Les notifications sont bloquées pour ce site. Autorise-les dans les réglages du téléphone ou du navigateur, puis recharge la page.'));
      return;
    }
    const onButton = h('button', { type: 'button', class: 'btn btn-block' }, '🔔 Activer les notifications');
    onButton.addEventListener('click', () => busy(onButton, async () => {
      try {
        await enablePush();
        toast('Notifications activées');
      } catch (error) {
        toast(error.message, true);
      }
      draw();
    }));
    zone.replaceChildren(onButton);
  }
  draw();
  return section;
}

/** Petite invitation sur l'accueil tant que les notifications ne sont pas activées. */
function notificationPrompt() {
  const support = pushSupport();
  if (localStorage.getItem('onvote-push-prompt') === 'non') return '';
  if (support === 'ok' && Notification.permission !== 'default') return '';
  if (support !== 'ok' && support !== 'ios-install') return '';
  const card = h('section', { class: 'card stack' },
    h('h2', {}, '🔔 Être prévenu des nouveaux votes'),
    support === 'ios-install'
      ? h('p', { class: 'small' }, 'Sur iPhone, ajoute d\'abord l\'app à l\'écran d\'accueil (Réglages ⚙️ → « Ajouter à l\'écran d\'accueil »), puis active les notifications depuis l\'app.')
      : h('p', { class: 'small' }, 'Reçois une notification dès qu\'un vote est ouvert.'));
  if (support === 'ok') {
    const onButton = h('button', { type: 'button', class: 'btn btn-block' }, 'Activer les notifications');
    onButton.addEventListener('click', () => busy(onButton, async () => {
      try {
        await enablePush();
        toast('Notifications activées');
        card.remove();
      } catch (error) {
        toast(error.message, true);
      }
    }));
    card.append(onButton);
  }
  card.append(h('button', {
    type: 'button', class: 'btn btn-ghost btn-block',
    onclick: () => { localStorage.setItem('onvote-push-prompt', 'non'); card.remove(); },
  }, 'Plus tard'));
  return card;
}

/* ------------------------------------------------------------------ */
/* Démarrage                                                          */
/* ------------------------------------------------------------------ */

async function start() {
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  try {
    await loadSession();
  } catch (error) {
    $app.replaceChildren(notice('error', error.message), h('button', { class: 'btn btn-block', onclick: () => location.reload() }, 'Réessayer'));
    return;
  }
  route();
  if (state.session.status === 'member') syncPush();
}

start();
