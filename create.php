<?php
declare(strict_types=1);
require __DIR__ . '/lib/storage.php';
require __DIR__ . '/lib/layout.php';

$errors = [];
$question = '';
$options = ['', ''];

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $question = trim((string) ($_POST['question'] ?? ''));
    $rawOptions = is_array($_POST['options'] ?? null) ? $_POST['options'] : [];
    $options = array_values(array_filter(
        array_map(fn($o) => trim((string) $o), $rawOptions),
        fn($o) => $o !== ''
    ));

    if ($question === '' || mb_strlen($question) > 200) {
        $errors[] = 'La question est obligatoire (200 caractères maximum).';
    }
    if (count($options) < MIN_OPTIONS || count($options) > MAX_OPTIONS) {
        $errors[] = 'Il faut entre ' . MIN_OPTIONS . ' et ' . MAX_OPTIONS . ' choix.';
    }
    foreach ($options as $o) {
        if (mb_strlen($o) > 100) {
            $errors[] = 'Chaque choix fait 100 caractères maximum.';
            break;
        }
    }
    if (count(array_unique(array_map('mb_strtolower', $options))) !== count($options)) {
        $errors[] = 'Deux choix sont identiques.';
    }

    if (!$errors) {
        $created = poll_create($question, $options);
        header('Location: poll.php?id=' . $created['poll']['id'] . '&key=' . $created['admin_key'] . '&new=1');
        exit;
    }
    while (count($options) < MIN_OPTIONS) {
        $options[] = '';
    }
}

page_header('Nouveau sondage');
?>
<h1>Nouveau sondage</h1>

<?php if ($errors): ?>
    <div class="alert alert-error">
        <?php foreach ($errors as $error): ?><p><?= e($error) ?></p><?php endforeach; ?>
    </div>
<?php endif; ?>

<form method="post" class="card" id="create-form" data-max="<?= MAX_OPTIONS ?>" data-min="<?= MIN_OPTIONS ?>">
    <label for="question">Question</label>
    <input type="text" id="question" name="question" maxlength="200" required
           value="<?= e($question) ?>" placeholder="Où va-t-on manger vendredi ?">

    <fieldset>
        <legend>Choix</legend>
        <div id="options">
            <?php foreach ($options as $i => $option): ?>
                <div class="option-row">
                    <input type="text" name="options[]" maxlength="100" value="<?= e($option) ?>"
                           placeholder="Choix <?= $i + 1 ?>" <?= $i < MIN_OPTIONS ? 'required' : '' ?>>
                    <button type="button" class="icon-button remove-option" aria-label="Supprimer ce choix">×</button>
                </div>
            <?php endforeach; ?>
        </div>
        <button type="button" class="button button-secondary" id="add-option">+ Ajouter un choix</button>
    </fieldset>

    <button type="submit" class="button">Créer le sondage</button>
</form>
<?php
page_footer(['assets/create.js']);
