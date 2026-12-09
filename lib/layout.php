<?php
declare(strict_types=1);

function page_header(string $title): void
{
    ?><!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title><?= e($title) ?> · On vote</title>
    <link rel="stylesheet" href="assets/style.css">
</head>
<body>
<header class="site-header">
    <a class="brand" href="index.php">On vote</a>
    <a class="button" href="create.php">+ Nouveau sondage</a>
</header>
<main class="container">
<?php
}

function page_footer(array $scripts = []): void
{
    ?>
</main>
<?php foreach ($scripts as $src): ?>
<script src="<?= e($src) ?>"></script>
<?php endforeach; ?>
</body>
</html>
<?php
}
