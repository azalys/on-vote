<?php
declare(strict_types=1);

/*
 * Coquille de l'application (une seule page). Tout le contenu est chargé
 * par assets/app.js depuis l'API ; aucune donnée familiale n'est ici.
 */

$version = static fn(string $file): string => (string) @filemtime(__DIR__ . '/' . $file);
// Écrit par deploy.sh : permet de vérifier dans Réglages quelle version est en ligne.
$appVersion = trim((string) @file_get_contents(dirname(__DIR__) . '/VERSION')) ?: 'locale';

header("Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-cache');
?><!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="theme-color" content="#fff7ee">
    <meta name="description" content="Choisir ensemble un film, un jeu ou une sortie en famille.">
    <meta name="robots" content="noindex, nofollow">
    <meta name="app-version" content="<?= htmlspecialchars($appVersion) ?>">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-title" content="On vote ?">
    <meta name="apple-mobile-web-app-status-bar-style" content="default">
    <title>On vote ?</title>
    <link rel="manifest" href="manifest.json">
    <link rel="icon" href="icons/icon.svg" type="image/svg+xml">
    <link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
    <link rel="stylesheet" href="assets/app.css?v=<?= $version('assets/app.css') ?>">
    <script src="vendor/qrcode.js?v=<?= $version('vendor/qrcode.js') ?>" defer></script>
    <script type="module" src="assets/app.js?v=<?= $version('assets/app.js') ?>"></script>
</head>
<body>
<header class="app-header" id="app-header" hidden></header>
<main id="app"><div class="spinner">Chargement…</div></main>
<nav class="tabbar" id="tabbar" aria-label="Navigation principale" hidden>
    <a href="#/" data-tab="home"><span class="emoji" aria-hidden="true">🏠</span>Accueil</a>
    <a href="#/reserve" data-tab="reserve"><span class="emoji" aria-hidden="true">💡</span>Réserve</a>
    <a href="#/historique" data-tab="history"><span class="emoji" aria-hidden="true">📜</span>Historique</a>
</nav>
<div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
<noscript><p class="card">On vote ? a besoin de JavaScript.</p></noscript>
</body>
</html>
