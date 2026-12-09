<?php
declare(strict_types=1);
require __DIR__ . '/lib/storage.php';
require __DIR__ . '/lib/layout.php';

$polls = poll_list();

page_header('Sondages');
?>
<h1>Sondages</h1>

<?php if (!$polls): ?>
    <p class="empty">Aucun sondage pour le moment. <a href="create.php">Créer le premier</a>.</p>
<?php else: ?>
    <ul class="poll-list">
        <?php foreach ($polls as $poll): $total = poll_total($poll); ?>
            <li>
                <a href="poll.php?id=<?= e($poll['id']) ?>">
                    <span class="poll-question"><?= e($poll['question']) ?></span>
                    <span class="poll-meta">
                        <?= $total ?> vote<?= $total > 1 ? 's' : '' ?>
                        <?php if ($poll['closed']): ?><span class="badge">Clos</span><?php endif; ?>
                    </span>
                </a>
            </li>
        <?php endforeach; ?>
    </ul>
<?php endif; ?>
<?php
page_footer();
