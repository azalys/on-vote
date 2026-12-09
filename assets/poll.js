// Page d'un sondage : vote, résultats en direct, clôture (admin).
(function () {
  const section = document.getElementById('poll');
  if (!section) return;

  const id = section.dataset.id;
  const adminKey = section.dataset.key;
  const body = document.getElementById('poll-body');
  const message = document.getElementById('poll-message');
  const closeButton = document.getElementById('close-poll');
  const REFRESH_MS = 3000;

  let state = null; // { poll, hasVoted }

  async function api(method, payload) {
    const options = { method, headers: { Accept: 'application/json' } };
    let url = 'api.php';
    if (method === 'GET') {
      url += '?' + new URLSearchParams(payload);
    } else {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(payload);
    }
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Erreur inattendue.');
    return data;
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => {
      if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    });
    children.forEach((c) => node.appendChild(c));
    return node;
  }

  function renderVoteForm(poll) {
    const form = el('form', { class: 'vote-form' });
    poll.options.forEach((option, i) => {
      const input = el('input', { type: 'radio', name: 'option', value: String(i), id: 'opt-' + i });
      const label = el('label', { for: 'opt-' + i, class: 'vote-option' }, [input, el('span', { text: option.label })]);
      form.appendChild(label);
    });
    const submit = el('button', { type: 'submit', class: 'button', text: 'Voter' });
    form.appendChild(submit);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const checked = form.querySelector('input[name="option"]:checked');
      if (!checked) {
        showMessage('Choisis une réponse.', true);
        return;
      }
      submit.disabled = true;
      try {
        state = await api('POST', { action: 'vote', id, option: Number(checked.value) });
        showMessage('Merci, ton vote est enregistré.');
        render();
      } catch (error) {
        showMessage(error.message, true);
        submit.disabled = false;
        refresh();
      }
    });
    return form;
  }

  function renderResults(poll) {
    const wrapper = el('div', { class: 'results' });
    const max = Math.max(...poll.options.map((o) => o.votes));
    poll.options.forEach((option) => {
      const percent = poll.total ? Math.round((option.votes / poll.total) * 100) : 0;
      const bar = el('div', { class: 'bar' + (option.votes === max && max > 0 ? ' bar-winner' : '') });
      bar.style.width = percent + '%';
      wrapper.appendChild(
        el('div', { class: 'result' }, [
          el('div', { class: 'result-label' }, [
            el('span', { text: option.label }),
            el('span', { class: 'muted', text: option.votes + ' (' + percent + ' %)' }),
          ]),
          el('div', { class: 'bar-track' }, [bar]),
        ])
      );
    });
    const totalText = poll.total + ' vote' + (poll.total > 1 ? 's' : '') + (poll.closed ? ' · sondage clos' : ' · mise à jour en direct');
    wrapper.appendChild(el('p', { class: 'muted total', text: totalText }));
    return wrapper;
  }

  function render() {
    if (!state) return;
    const { poll, hasVoted } = state;
    body.replaceChildren(hasVoted || poll.closed ? renderResults(poll) : renderVoteForm(poll));
    if (closeButton && poll.closed) {
      closeButton.disabled = true;
      closeButton.textContent = 'Sondage clos';
    }
  }

  function showMessage(text, isError = false) {
    message.textContent = text;
    message.classList.toggle('message-error', isError);
  }

  async function refresh() {
    try {
      const next = await api('GET', { action: 'poll', id });
      // Ne pas effacer le formulaire si l'utilisateur est en train de choisir.
      const formShown = state && !state.hasVoted && !state.poll.closed;
      const formStillValid = !next.hasVoted && !next.poll.closed;
      state = next;
      if (!(formShown && formStillValid)) render();
    } catch (error) {
      showMessage(error.message, true);
    }
  }

  if (closeButton) {
    closeButton.addEventListener('click', async () => {
      if (!confirm('Clore ce sondage ? Plus personne ne pourra voter.')) return;
      try {
        state = await api('POST', { action: 'close', id, key: adminKey });
        showMessage('Sondage clos.');
        render();
      } catch (error) {
        showMessage(error.message, true);
      }
    });
  }

  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      const field = document.querySelector(button.dataset.copy);
      try {
        await navigator.clipboard.writeText(field.value);
      } catch {
        field.select();
        document.execCommand('copy');
      }
      button.textContent = 'Copié !';
      setTimeout(() => (button.textContent = 'Copier'), 1500);
    });
  });

  refresh();
  setInterval(() => {
    if (!document.hidden && !(state && state.poll.closed)) refresh();
  }, REFRESH_MS);
})();
