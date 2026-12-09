<?php
declare(strict_types=1);

/*
 * Chargement de la configuration (.env + variables d'environnement)
 * et connexion PostgreSQL.
 */

const MIN_MEMBERS = 2;
const MAX_MEMBERS = 12;
const MAX_ADULTS = 6;
const MAX_CHILDREN = 10;
const INVITATION_TTL_MINUTES = 15;
const TRANSFER_TTL_MINUTES = 10;
const SESSION_COOKIE = 'onvote_session';
const SESSION_LIFETIME_DAYS = 400;
const MAX_OPTIONS = 12;
const IDEA_CATEGORIES = ['Film', 'Série', 'Jeu de société', 'Jeu vidéo', 'Sortie', 'Activité', 'Repas', 'Autre'];

function load_env(string $file): void
{
    if (!is_file($file)) {
        return;
    }
    foreach (file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
        $line = trim($line);
        if ($line === '' || $line[0] === '#' || !str_contains($line, '=')) {
            continue;
        }
        [$key, $value] = array_map('trim', explode('=', $line, 2));
        $value = trim($value, "\"'");
        // Les vraies variables d'environnement restent prioritaires.
        if (getenv($key) === false) {
            putenv("$key=$value");
        }
    }
}

load_env(dirname(__DIR__) . '/.env');

function env(string $key, string $default = ''): string
{
    $value = getenv($key);
    return $value === false || $value === '' ? $default : $value;
}

function is_production(): bool
{
    return env('APP_ENV', 'development') === 'production';
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo) {
        return $pdo;
    }
    $url = env('DATABASE_URL');
    if ($url === '') {
        throw new RuntimeException('DATABASE_URL n\'est pas configurée (voir .env.example).');
    }
    $form = ' Forme attendue : postgres://utilisateur:motdepasse@hote:5432/base';
    if (!preg_match('#^postgres(ql)?://#', $url)) {
        throw new RuntimeException('DATABASE_URL doit commencer par « postgres:// » (début lu : « ' . substr($url, 0, 11) . ' »).' . $form);
    }
    if (preg_match('/\s/', $url)) {
        throw new RuntimeException('DATABASE_URL contient un espace : retire-le.' . $form);
    }
    if (substr_count($url, '@') !== 1) {
        throw new RuntimeException('DATABASE_URL doit contenir exactement un « @ » (avant le nom du serveur). Si ton mot de passe contient « @ », remplace-le par %40.' . $form);
    }
    $parts = parse_url($url);
    if (!$parts) {
        throw new RuntimeException('DATABASE_URL illisible. Causes fréquentes : port qui n\'est pas un nombre, ou mot de passe contenant « / », « : », « # » ou « ? » (encode-les : %2F, %3A, %23, %3F).' . $form);
    }
    foreach (['user' => 'l\'utilisateur', 'pass' => 'le mot de passe', 'host' => 'le serveur', 'path' => 'le nom de la base'] as $key => $label) {
        if (($parts[$key] ?? '') === '' || ($key === 'path' && ltrim($parts['path'], '/') === '')) {
            throw new RuntimeException("DATABASE_URL : il manque $label." . $form);
        }
    }
    $dsn = sprintf(
        'pgsql:host=%s;port=%d;dbname=%s',
        $parts['host'] ?? 'localhost',
        $parts['port'] ?? 5432,
        ltrim($parts['path'] ?? '', '/')
    );
    parse_str($parts['query'] ?? '', $query);
    if (!empty($query['sslmode'])) {
        $dsn .= ';sslmode=' . $query['sslmode'];
    }
    $pdo = new PDO($dsn, rawurldecode($parts['user'] ?? ''), rawurldecode($parts['pass'] ?? ''), [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES   => false,
    ]);
    $pdo->exec("SET TIME ZONE 'UTC'");
    return $pdo;
}

/** Exécute $fn dans une transaction ; annule tout en cas d'exception. */
function transaction(callable $fn): mixed
{
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $result = $fn($pdo);
        $pdo->commit();
        return $result;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function q(string $sql, array $params = []): PDOStatement
{
    $stmt = db()->prepare($sql);
    $stmt->execute($params);
    return $stmt;
}

/** Jeton aléatoire encodé en base64 url (256 bits par défaut). */
function random_token(int $bytes = 32): string
{
    return rtrim(strtr(base64_encode(random_bytes($bytes)), '+/', '-_'), '=');
}

/** Code lisible (sans 0/O/1/I/L), groupé par 4 : ABCD-EFGH-… */
function readable_code(int $length): string
{
    $alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
    $code = '';
    for ($i = 0; $i < $length; $i++) {
        $code .= $alphabet[random_int(0, strlen($alphabet) - 1)];
    }
    return implode('-', str_split($code, 4));
}

/** Normalise un code saisi à la main (espaces, tirets, minuscules). */
function normalize_code(string $code): string
{
    $code = strtoupper(preg_replace('/[^0-9A-Za-z]/', '', $code));
    return implode('-', str_split($code, 4));
}

function token_hash(string $token): string
{
    return hash('sha256', $token);
}

/** URL publique de l'application, utilisée dans les QR codes. */
function app_url(): string
{
    $configured = rtrim(env('APP_URL'), '/');
    if ($configured !== '') {
        return $configured;
    }
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
    return ($https ? 'https' : 'http') . '://' . ($_SERVER['HTTP_HOST'] ?? 'localhost');
}

function request_is_https(): bool
{
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
}
