<?php
declare(strict_types=1);
require __DIR__ . '/lib/storage.php';
require __DIR__ . '/lib/layout.php';

$id = (string) ($_GET['id'] ?? '');
$key = (string) ($_GET['key'] ?? '');

try {
    $poll = poll_load($id);
} catch (InvalidArgumentException) {
    $poll = null;
}

if (!$poll) {
    http_response_code(404);
    page_header('Sondage introuvable');
    echo '<h1>Sondage introuvable</h1><p><a href="index.php">Retour aux sondages</a></p>';
    page_footer();
    exit;
}

voter_hash(); // pose le cookie du votant avant tout affichage
$admin = is_admin($poll, $key);
$scheme = !empty($_SERVER['HTTPS']) ? 'https' : 'http';
$base = $scheme . '://' . ($_SERVER['HTTP_HOST'] ?? 'localhost') . strtok($_SERVER['REQUEST_URI'] ?? '/poll.php', '?');
$shareUrl = $base . '?id=' . $poll['id'];

page_header($poll['question']);
?>
<?php if ($admin && isset($_GET['new'])): ?>
    <div class="alert alert-info">
        <p><strong>Sondage créé.</strong> Garde ce lien d'administration (il permet de clore le sondage) :</p>
        <input type="text" readonly class="copy-field" value="<?= e($base . '?id=' . $poll['id'] . '&key=' . $key) ?>">
    </div>
<?php endif; ?>

<section class="card" id="poll"
         data-id="<?= e($poll['id']) ?>"
         data-key="<?= $admin ? e($key) : '' ?>">
    <h1><?= e($poll['question']) ?></h1>
    <div id="poll-body"><p class="muted">Chargement…</p></div>
    <p id="poll-message" class="message" role="status"></p>
</section>

<section class="card share">
    <label for="share">Lien à partager</label>
    <div class="copy-row">
        <input type="text" id="share" readonly class="copy-field" value="<?= e($shareUrl) ?>">
        <button type="button" class="button button-secondary" data-copy="#share">Copier</button>
    </div>
</section>

<?php if ($admin): ?>
    <section class="card admin">
        <h2>Administration</h2>
        <button type="button" class="button button-danger" id="close-poll" <?= $poll['closed'] ? 'disabled' : '' ?>>
            <?= $poll['closed'] ? 'Sondage clos' : 'Clore le sondage' ?>
        </button>
    </section>
<?php endif; ?>

<noscript><p class="alert alert-error">JavaScript est nécessaire pour voter.</p></noscript>
<?php
page_footer(['assets/poll.js']);
