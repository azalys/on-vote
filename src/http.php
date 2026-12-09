<?php
declare(strict_types=1);

/*
 * Réponses JSON, erreurs, protection CSRF et session d'appareil.
 */

final class ApiError extends RuntimeException
{
    public function __construct(public readonly int $status, public readonly string $errorCode, string $message)
    {
        parent::__construct($message);
    }
}

function fail(int $status, string $code, string $message): never
{
    throw new ApiError($status, $code, $message);
}

function json_response(mixed $data, int $status = 200, ?callable $after = null): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($after) {
        // Envoie la réponse tout de suite, puis fait le travail lent (notifications)
        // sans faire attendre l'utilisateur quand le serveur le permet (PHP-FPM).
        header('Content-Length: ' . strlen($json));
        header('Connection: close');
        echo $json;
        if (function_exists('fastcgi_finish_request')) {
            fastcgi_finish_request();
        } else {
            while (ob_get_level() > 0) {
                ob_end_flush();
            }
            flush();
        }
        ignore_user_abort(true);
        $after();
        exit;
    }
    echo $json;
    exit;
}

function request_body(): array
{
    static $body = null;
    if ($body === null) {
        $raw = (string) file_get_contents('php://input');
        $body = $raw === '' ? [] : json_decode($raw, true);
        if (!is_array($body)) {
            fail(400, 'bad_json', 'Requête invalide.');
        }
    }
    return $body;
}

function input_string(string $key, int $max, bool $required = true): ?string
{
    $value = request_body()[$key] ?? null;
    if ($value === null || (is_string($value) && trim($value) === '')) {
        if ($required) {
            fail(422, 'missing_' . $key, 'Champ obligatoire manquant.');
        }
        return null;
    }
    if (!is_string($value)) {
        fail(422, 'invalid_' . $key, 'Valeur invalide.');
    }
    $value = trim(preg_replace('/\s+/u', ' ', $value));
    if (mb_strlen($value) > $max) {
        fail(422, 'too_long_' . $key, "Texte trop long ($max caractères maximum).");
    }
    return $value;
}

function input_url(string $key): ?string
{
    $url = input_string($key, 500, false);
    if ($url === null) {
        return null;
    }
    if (!preg_match('~^https?://~i', $url)) {
        $url = 'https://' . $url;
    }
    if (!filter_var($url, FILTER_VALIDATE_URL)) {
        fail(422, 'invalid_url', 'Le lien n\'est pas valide.');
    }
    return $url;
}

function is_uuid(mixed $value): bool
{
    return is_string($value)
        && (bool) preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $value);
}

/**
 * Les requêtes qui modifient des données doivent venir de l'application :
 * en-tête personnalisé (impossible à envoyer depuis un autre site sans
 * autorisation CORS) et, si le navigateur l'indique, même origine.
 */
function check_csrf(): void
{
    if (($_SERVER['HTTP_X_ONVOTE'] ?? '') !== '1') {
        fail(403, 'csrf', 'Requête refusée.');
    }
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($origin !== '') {
        $host = parse_url($origin, PHP_URL_HOST) . (parse_url($origin, PHP_URL_PORT) ? ':' . parse_url($origin, PHP_URL_PORT) : '');
        if ($host !== ($_SERVER['HTTP_HOST'] ?? '')) {
            fail(403, 'csrf', 'Origine refusée.');
        }
    }
}

function set_session_cookie(string $token): void
{
    setcookie(SESSION_COOKIE, $token, [
        'expires'  => time() + SESSION_LIFETIME_DAYS * 86400,
        'path'     => '/',
        'secure'   => is_production() || request_is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

function clear_session_cookie(): void
{
    setcookie(SESSION_COOKIE, '', [
        'expires'  => time() - 3600,
        'path'     => '/',
        'secure'   => is_production() || request_is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

/**
 * Crée une session pour un profil et pose le cookie.
 * Doit être appelée dans une transaction.
 */
function create_device(string $familyId, string $profileId): string
{
    $token = random_token();
    $deviceId = q(
        'INSERT INTO devices (family_id, profile_id, token_hash, user_agent) VALUES (?, ?, ?, ?) RETURNING id',
        [$familyId, $profileId, token_hash($token), mb_substr($_SERVER['HTTP_USER_AGENT'] ?? '', 0, 300)]
    )->fetchColumn();
    set_session_cookie($token);
    return $deviceId;
}

/** Appareil courant d'après le cookie, ou null. Ne lève pas d'erreur. */
function current_device(): ?array
{
    static $cache = false;
    if ($cache !== false) {
        return $cache;
    }
    $token = $_COOKIE[SESSION_COOKIE] ?? '';
    if (!is_string($token) || strlen($token) < 20) {
        return $cache = null;
    }
    $device = q(
        'SELECT d.id AS device_id, d.revoked_at, d.last_seen_at, p.id AS profile_id, p.name, p.is_admin,
                p.position, f.id AS family_id, f.name AS family_name
           FROM devices d
           JOIN profiles p ON p.id = d.profile_id
           JOIN families f ON f.id = d.family_id
          WHERE d.token_hash = ?',
        [token_hash($token)]
    )->fetch();
    return $cache = ($device ?: null);
}

/** Exige une session active ; un appareil révoqué est bloqué immédiatement. */
function require_member(): array
{
    $device = current_device();
    if (!$device) {
        fail(401, 'no_session', 'Cet appareil n\'est pas associé à la famille.');
    }
    if ($device['revoked_at'] !== null) {
        fail(401, 'revoked', 'Cet appareil a été déconnecté par l\'administrateur.');
    }
    // Mise à jour légère de la dernière activité (au plus une fois par minute).
    if (strtotime($device['last_seen_at']) < time() - 60) {
        q('UPDATE devices SET last_seen_at = now() WHERE id = ?', [$device['device_id']]);
    }
    return $device;
}

function require_admin(): array
{
    $me = require_member();
    if (!$me['is_admin']) {
        fail(403, 'not_admin', 'Réservé à l\'administrateur.');
    }
    return $me;
}
