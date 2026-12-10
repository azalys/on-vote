<?php
declare(strict_types=1);

/*
 * Notifications Web Push, sans bibliothèque externe (extensions openssl et curl).
 *  - clés VAPID (RFC 8292) générées automatiquement au premier besoin et
 *    gardées en base ;
 *  - chiffrement du message « aes128gcm » (RFC 8291 / RFC 8188).
 *
 * Sur iPhone, les notifications ne fonctionnent que dans l'app ajoutée à
 * l'écran d'accueil (iOS 16.4 ou plus récent).
 */

/** Services de notification autorisés en production (évite d'envoyer des requêtes n'importe où). */
const PUSH_HOSTS = [
    'fcm.googleapis.com',             // Chrome, Edge, Android
    'updates.push.services.mozilla.com', // Firefox
    'web.push.apple.com',             // Safari, iPhone
    'notify.windows.com',             // Edge (Windows)
];

function b64url_encode(string $data): string
{
    return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
}

function b64url_decode(string $data): string
{
    $decoded = base64_decode(strtr($data, '-_', '+/'), true);
    return $decoded === false ? '' : $decoded;
}

/** Clé publique EC P-256 brute (65 octets, 0x04‖X‖Y) d'une clé OpenSSL. */
function ec_raw_public_key(OpenSSLAsymmetricKey $key): string
{
    $ec = openssl_pkey_get_details($key)['ec'];
    return "\x04" . str_pad($ec['x'], 32, "\0", STR_PAD_LEFT) . str_pad($ec['y'], 32, "\0", STR_PAD_LEFT);
}

/** Clé publique brute (65 octets) → clé OpenSSL. */
function ec_public_key_from_raw(string $raw): OpenSSLAsymmetricKey
{
    if (strlen($raw) !== 65 || $raw[0] !== "\x04") {
        throw new InvalidArgumentException('Clé publique P-256 invalide.');
    }
    // En-tête DER SubjectPublicKeyInfo pour id-ecPublicKey / prime256v1.
    $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . $raw;
    $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
    $key = openssl_pkey_get_public($pem);
    if (!$key) {
        throw new InvalidArgumentException('Clé publique P-256 invalide.');
    }
    return $key;
}

function new_ec_key(): OpenSSLAsymmetricKey
{
    return openssl_pkey_new(['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC]);
}

/** Clés VAPID du serveur : ['private' => clé OpenSSL, 'public' => base64url]. */
function vapid_keys(): array
{
    static $keys = null;
    if ($keys) {
        return $keys;
    }
    $pem = q("SELECT value FROM app_settings WHERE key = 'vapid_private_pem'")->fetchColumn();
    if (!$pem) {
        openssl_pkey_export(new_ec_key(), $newPem);
        q("INSERT INTO app_settings (key, value) VALUES ('vapid_private_pem', ?) ON CONFLICT (key) DO NOTHING", [$newPem]);
        $pem = q("SELECT value FROM app_settings WHERE key = 'vapid_private_pem'")->fetchColumn();
    }
    $private = openssl_pkey_get_private($pem);
    return $keys = ['private' => $private, 'public' => b64url_encode(ec_raw_public_key($private))];
}

/** Signature ECDSA DER → format JWS (r‖s, 64 octets). */
function ecdsa_der_to_raw(string $der): string
{
    $offset = 3 + (ord($der[1]) & 0x80 ? ord($der[1]) & 0x7f : 0);
    $parts = '';
    for ($i = 0; $i < 2; $i++) {
        $length = ord($der[$offset]);
        $int = ltrim(substr($der, $offset + 1, $length), "\0");
        $parts .= str_pad($int, 32, "\0", STR_PAD_LEFT);
        $offset += $length + 2;
    }
    return $parts;
}

/** En-tête Authorization VAPID pour un service de notification. */
function vapid_header(string $endpoint): string
{
    $keys = vapid_keys();
    $url = parse_url($endpoint);
    $audience = $url['scheme'] . '://' . $url['host'] . (isset($url['port']) ? ':' . $url['port'] : '');
    $subject = env('PUSH_SUBJECT', str_starts_with(app_url(), 'https://') ? app_url() : 'mailto:onvote@example.invalid');
    $input = b64url_encode('{"typ":"JWT","alg":"ES256"}') . '.'
        . b64url_encode(json_encode(['aud' => $audience, 'exp' => time() + 12 * 3600, 'sub' => $subject], JSON_UNESCAPED_SLASHES));
    openssl_sign($input, $der, $keys['private'], OPENSSL_ALGO_SHA256);
    return 'vapid t=' . $input . '.' . b64url_encode(ecdsa_der_to_raw($der)) . ', k=' . $keys['public'];
}

/** Chiffre un message pour un abonnement (RFC 8291, aes128gcm). Renvoie le corps de la requête. */
function push_encrypt(string $payload, string $p256dh, string $auth): string
{
    $receiverPublic = b64url_decode($p256dh);
    $authSecret = b64url_decode($auth);
    if (strlen($authSecret) !== 16) {
        throw new InvalidArgumentException('Secret d\'abonnement invalide.');
    }
    $local = new_ec_key();
    $localPublic = ec_raw_public_key($local);
    $shared = openssl_pkey_derive(ec_public_key_from_raw($receiverPublic), $local, 32);
    if ($shared === false) {
        throw new RuntimeException('Échange de clés impossible.');
    }
    $ikm = hash_hkdf('sha256', $shared, 32, "WebPush: info\0" . $receiverPublic . $localPublic, $authSecret);
    $salt = random_bytes(16);
    $cek = hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\0", $salt);
    $nonce = hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\0", $salt);
    $cipher = openssl_encrypt($payload . "\x02", 'aes-128-gcm', $cek, OPENSSL_RAW_DATA, $nonce, $tag);
    return $salt . pack('N', 4096) . chr(65) . $localPublic . $cipher . $tag;
}

function push_endpoint_allowed(string $endpoint): bool
{
    $url = parse_url($endpoint);
    if (!$url || empty($url['host']) || !in_array($url['scheme'] ?? '', ['https', 'http'], true)) {
        return false;
    }
    if (!is_production()) {
        return true; // en développement, les tests utilisent un faux service local
    }
    if ($url['scheme'] !== 'https') {
        return false;
    }
    foreach (PUSH_HOSTS as $host) {
        if ($url['host'] === $host || str_ends_with($url['host'], '.' . $host)) {
            return true;
        }
    }
    return false;
}

/**
 * Envoie une notification à tous les appareils actifs d'une famille, sauf ceux
 * du profil $exceptProfileId.
 */
function push_to_family(string $familyId, ?string $exceptProfileId, array $message): int
{
    try {
        $subs = q(
            'SELECT s.id, s.endpoint, s.p256dh, s.auth
               FROM push_subscriptions s
               JOIN devices d ON d.id = s.device_id
              WHERE d.family_id = ? AND d.revoked_at IS NULL AND d.profile_id IS DISTINCT FROM ?',
            [$familyId, $exceptProfileId]
        )->fetchAll();
    } catch (Throwable $e) {
        error_log('[on-vote] notifications : ' . $e->getMessage());
        return 0;
    }
    return push_to_subscriptions($subs, $message);
}

/** Envoie une notification aux abonnements d'un seul appareil. */
function push_to_device(string $deviceId, array $message): int
{
    return push_to_subscriptions(
        q('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE device_id = ?', [$deviceId])->fetchAll(),
        $message
    );
}

/**
 * Envoi effectif, en parallèle. Les abonnements expirés (404/410) sont supprimés.
 * Ne lève jamais d'exception : une notification ratée ne doit pas casser l'action.
 */
function push_to_subscriptions(array $subs, array $message): int
{
    try {
        if (!$subs || !function_exists('curl_multi_init')) {
            return 0;
        }
        $payload = json_encode($message, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $multi = curl_multi_init();
        $handles = [];
        foreach ($subs as $sub) {
            if (!push_endpoint_allowed($sub['endpoint'])) {
                continue;
            }
            $ch = curl_init($sub['endpoint']);
            curl_setopt_array($ch, [
                CURLOPT_POST           => true,
                CURLOPT_POSTFIELDS     => push_encrypt($payload, $sub['p256dh'], $sub['auth']),
                CURLOPT_HTTPHEADER     => [
                    'Content-Type: application/octet-stream',
                    'Content-Encoding: aes128gcm',
                    'TTL: 86400',
                    'Urgency: high',
                    'Authorization: ' . vapid_header($sub['endpoint']),
                ],
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_CONNECTTIMEOUT => 3,
                CURLOPT_TIMEOUT        => 5,
            ]);
            curl_multi_add_handle($multi, $ch);
            $handles[$sub['id']] = $ch;
        }
        do {
            $status = curl_multi_exec($multi, $running);
            if ($running) {
                curl_multi_select($multi, 1.0);
            }
        } while ($running && $status === CURLM_OK);

        $sent = 0;
        foreach ($handles as $id => $ch) {
            $code = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            if ($code >= 200 && $code < 300) {
                $sent++;
            } elseif ($code === 404 || $code === 410) {
                q('DELETE FROM push_subscriptions WHERE id = ?', [$id]); // abonnement expiré
            } else {
                $detail = $code ? "réponse $code du service de notification : " . substr(trim((string) curl_multi_getcontent($ch)), 0, 200)
                                : 'connexion impossible au service de notification (' . curl_error($ch) . ')';
                $GLOBALS['push_errors'][] = $detail;
                error_log('[on-vote] notification non envoyée, ' . $detail);
            }
            if ($code === 404 || $code === 410) {
                $GLOBALS['push_errors'][] = "abonnement expiré (réponse $code) : il faut réactiver les notifications sur ce téléphone";
            }
            curl_multi_remove_handle($multi, $ch);
            curl_close($ch);
        }
        curl_multi_close($multi);
        return $sent;
    } catch (Throwable $e) {
        $GLOBALS['push_errors'][] = 'erreur du serveur : ' . $e->getMessage();
        error_log('[on-vote] notifications : ' . $e->getMessage());
        return 0;
    }
}

/** Nouveau vote : prévient tous les autres membres de la famille. */
function notify_poll_opened(string $pollId, array $me): void
{
    $question = (string) q('SELECT question FROM polls WHERE id = ?', [$pollId])->fetchColumn();
    push_to_family($me['family_id'], $me['profile_id'], [
        'title' => '🗳️ Un vote est ouvert !',
        'body'  => "{$me['name']} lance « {$question} ». Ne perdez pas de temps pour donner votre avis !",
        'url'   => '#/vote/' . $pollId,
        'tag'   => 'poll-' . $pollId,
    ]);
}

/** GET /push/key — clé publique VAPID à donner au navigateur. */
function api_push_key(): never
{
    require_member();
    json_response(['publicKey' => vapid_keys()['public']]);
}

/** POST /push/subscribe — { endpoint, keys: { p256dh, auth } } */
function api_push_subscribe(): never
{
    $me = require_member();
    $body = request_body();
    $endpoint = $body['endpoint'] ?? null;
    $p256dh = $body['keys']['p256dh'] ?? null;
    $auth = $body['keys']['auth'] ?? null;
    if (!is_string($endpoint) || strlen($endpoint) > 1000 || !push_endpoint_allowed($endpoint)) {
        fail(422, 'endpoint', 'Service de notification non reconnu.');
    }
    if (!is_string($p256dh) || !is_string($auth) || strlen(b64url_decode($auth)) !== 16) {
        fail(422, 'keys', 'Abonnement invalide.');
    }
    try {
        ec_public_key_from_raw(b64url_decode($p256dh));
    } catch (InvalidArgumentException) {
        fail(422, 'keys', 'Abonnement invalide.');
    }
    q(
        'INSERT INTO push_subscriptions (device_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET device_id = EXCLUDED.device_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth',
        [$me['device_id'], $endpoint, $p256dh, $auth]
    );
    json_response(['subscribed' => true]);
}

/** POST /push/unsubscribe — { endpoint } */
function api_push_unsubscribe(): never
{
    $me = require_member();
    $endpoint = request_body()['endpoint'] ?? '';
    q('DELETE FROM push_subscriptions WHERE endpoint = ? AND device_id = ?', [(string) $endpoint, $me['device_id']]);
    json_response(['subscribed' => false]);
}

/** POST /push/test — envoie une notification d'essai à cet appareil. */
function api_push_test(): never
{
    $me = require_member();
    $GLOBALS['push_errors'] = [];
    if (!q('SELECT 1 FROM push_subscriptions WHERE device_id = ?', [$me['device_id']])->fetchColumn()) {
        json_response(['sent' => 0, 'errors' => ['le serveur n\'a aucun abonnement pour ce téléphone']]);
    }
    if (!function_exists('curl_multi_init')) {
        json_response(['sent' => 0, 'errors' => ['l\'extension PHP curl est absente sur le serveur']]);
    }
    $sent = push_to_device($me['device_id'], [
        'title' => '🔔 Notifications activées',
        'body'  => 'Tu seras prévenu à chaque nouveau vote.',
        'url'   => '#/',
        'tag'   => 'test',
    ]);
    json_response(['sent' => $sent, 'errors' => $GLOBALS['push_errors']]);
}
