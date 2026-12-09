// Formulaire de création : ajout / suppression dynamique des choix.
(function () {
  const form = document.getElementById('create-form');
  if (!form) return;

  const list = document.getElementById('options');
  const addButton = document.getElementById('add-option');
  const max = Number(form.dataset.max);
  const min = Number(form.dataset.min);

  function rows() {
    return list.querySelectorAll('.option-row');
  }

  function refresh() {
    rows().forEach((row, i) => {
      const input = row.querySelector('input');
      input.placeholder = 'Choix ' + (i + 1);
      input.required = i < min;
      row.querySelector('.remove-option').hidden = rows().length <= min;
    });
    addButton.disabled = rows().length >= max;
  }

  addButton.addEventListener('click', () => {
    if (rows().length >= max) return;
    const row = rows()[0].cloneNode(true);
    row.querySelector('input').value = '';
    list.appendChild(row);
    refresh();
    row.querySelector('input').focus();
  });

  list.addEventListener('click', (event) => {
    const button = event.target.closest('.remove-option');
    if (!button || rows().length <= min) return;
    button.closest('.option-row').remove();
    refresh();
  });

  refresh();
})();
