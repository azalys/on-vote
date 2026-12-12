<?php
declare(strict_types=1);

/*
 * Politique de confidentialité (exigée par Google Play).
 * Contact et hébergeur réglables dans .env : CONTACT_EMAIL, HOSTING_NAME.
 */

require dirname(__DIR__) . '/src/bootstrap.php';

header("Content-Security-Policy: default-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'");
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');

$e = static fn(string $v): string => htmlspecialchars($v, ENT_QUOTES);
$contact = env('CONTACT_EMAIL');
$hosting = env('HOSTING_NAME', 'l\'hébergeur de ce site');
$updated = '12 décembre 2026';
?><!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>Confidentialité · On vote ?</title>
    <link rel="stylesheet" href="assets/app.css?v=<?= (string) @filemtime(__DIR__ . '/assets/app.css') ?>">
</head>
<body>
<main class="legal">
    <p><a href="./">← Retour à On vote ?</a></p>
    <h1>Politique de confidentialité</h1>
    <p class="muted small">Dernière mise à jour : <?= $e($updated) ?></p>

    <section class="card">
        <h2>En bref</h2>
        <ul>
            <li>On vote ? sert uniquement à choisir ensemble une activité en famille.</li>
            <li>Aucun compte, aucune adresse e-mail, aucun numéro de téléphone, aucune localisation.</li>
            <li>Aucune publicité, aucun outil de statistiques ou de pistage, aucune revente de données.</li>
            <li>Chaque famille ne voit que ses propres données.</li>
        </ul>
    </section>

    <section class="card">
        <h2>Données enregistrées</h2>
        <ul>
            <li><strong>La famille</strong> : son nom, et le prénom de chaque membre, avec la mention adulte ou enfant.</li>
            <li><strong>Le contenu créé</strong> : idées de la réserve (titre, catégorie, lien facultatif), votes, propositions, réponses et résultats.</li>
            <li><strong>Les téléphones associés</strong> : un identifiant de connexion aléatoire (seule son empreinte est conservée), le type d'appareil et de navigateur, et la date de dernière utilisation. Cela sert à garder chaque téléphone connecté et à permettre à l'administrateur de la famille de les gérer.</li>
            <li><strong>Les notifications</strong>, si vous les activez : l'adresse technique fournie par votre navigateur pour vous les envoyer.</li>
            <li><strong>Un cookie de connexion</strong>, strictement nécessaire au fonctionnement. Il n'y a aucun autre cookie.</li>
        </ul>
    </section>

    <section class="card">
        <h2>Où vont les données</h2>
        <ul>
            <li>Elles sont stockées sur le serveur de <?= $e($hosting) ?>, et ne sont partagées avec personne.</li>
            <li>Les notifications passent par le service de notification de votre téléphone ou navigateur (Google, Apple, Mozilla ou Microsoft). Leur contenu est chiffré : ces services ne peuvent pas le lire.</li>
            <li>Les connexions sont chiffrées (HTTPS).</li>
        </ul>
    </section>

    <section class="card">
        <h2>Durée de conservation et suppression</h2>
        <ul>
            <li>Les données sont gardées tant que l'espace de la famille existe.</li>
            <li>Un vote peut être supprimé de l'historique par son auteur ou l'administrateur.</li>
            <li>L'administrateur peut déconnecter un téléphone (Réglages → Membres et appareils).</li>
            <li><strong>Supprimer toutes les données</strong> : l'administrateur de la famille ouvre <em>Réglages → Supprimer l'espace de la famille</em>. Tout est effacé immédiatement et définitivement : membres, téléphones, idées, votes et notifications.</li>
            <li>Les notifications se désactivent dans Réglages → Notifications, ou dans les réglages du téléphone.</li>
        </ul>
    </section>

    <section class="card">
        <h2>Enfants</h2>
        <p>Une famille peut inscrire des enfants. Ils sont enregistrés uniquement par leur prénom, par un adulte de la famille, et seule leur famille les voit.</p>
    </section>

    <section class="card">
        <h2>Vos droits et contact</h2>
        <p>Vous pouvez demander l'accès à vos données, leur correction ou leur suppression.</p>
        <?php if ($contact !== ''): ?>
            <p>Contact : <a href="mailto:<?= $e($contact) ?>"><?= $e($contact) ?></a></p>
        <?php else: ?>
            <p>Adressez-vous à l'administrateur de votre famille, ou à la personne qui gère ce site.</p>
        <?php endif; ?>
    </section>
</main>
</body>
</html>
