<?php
declare(strict_types=1);

/*
 * Espace familial : création, session, invitations, récupération
 * administrateur, transfert vers l'app installée et gestion des appareils.
 */

function members_of(string $familyId, ?string $meProfileId = null): array
{
    $rows = q('SELECT id, name, position, kind, is_admin FROM profiles WHERE family_id = ? ORDER BY position', [$familyId])->fetchAll();
    return array_map(fn($p) => [
        'id'       => $p['id'],
        'name'     => $p['name'],
        'kind'     => $p['kind'],
        'position' => (int) $p['position'],
        'isAdmin'  => (bool) $p['is_admin'],
        'isMe'     => $p['id'] === $meProfileId,
    ], $rows);
}

function member_count(string $familyId): int
{
    return (int) q('SELECT count(*) FROM profiles WHERE family_id = ?', [$familyId])->fetchColumn();
}

/** Nettoie et valide un prénom. */
function clean_name(mixed $name): string
{
    $name = is_string($name) ? trim(preg_replace('/\s+/u', ' ', $name)) : '';
    if ($name === '' || mb_strlen($name) > 30) {
        fail(422, 'members', 'Chaque prénom doit faire entre 1 et 30 caractères.');
    }
    return $name;
}

/** GET /session — qui suis-je ? */
function api_session(): never
{
    $device = current_device();
    if ($device && $device['revoked_at'] === null) {
        // Prolonge la durée de vie du cookie à chaque ouverture de l'app.
        set_session_cookie($_COOKIE[SESSION_COOKIE]);
        q('UPDATE devices SET last_seen_at = now() WHERE id = ?', [$device['device_id']]);
        json_response([
            'status'     => 'member',
            'me'         => ['id' => $device['profile_id'], 'name' => $device['name'], 'isAdmin' => (bool) $device['is_admin']],
            'family'     => ['name' => $device['family_name']],
            'members'    => members_of($device['family_id'], $device['profile_id']),
            'categories' => IDEA_CATEGORIES,
            'limits'     => family_limits(),
        ]);
    }
    json_response([
        'status' => $device ? 'revoked' : 'anonymous',
        'limits' => family_limits(),
    ]);
}

function family_limits(): array
{
    return ['maxAdults' => MAX_ADULTS, 'maxChildren' => MAX_CHILDREN, 'minMembers' => MIN_MEMBERS, 'maxMembers' => MAX_MEMBERS];
}

/**
 * POST /setup — création d'un nouvel espace familial par un adulte.
 * Corps : { familyName, members: [{ name, kind: "adult"|"child" }], adminIndex }
 * adminIndex désigne, dans members, l'adulte qui crée l'espace.
 */
function api_setup(): never
{
    $device = current_device();
    if ($device && $device['revoked_at'] === null) {
        fail(409, 'already_associated', 'Ce navigateur est déjà associé au profil de ' . $device['name'] . ' dans une famille.');
    }

    $familyName = input_string('familyName', 60, false) ?? 'Notre famille';
    $members = request_body()['members'] ?? null;
    $adminIndex = request_body()['adminIndex'] ?? null;

    if (!is_array($members) || !array_is_list($members)) {
        fail(422, 'members', 'Indique les prénoms de la famille.');
    }
    $profiles = [];
    foreach ($members as $member) {
        $kind = is_array($member) ? ($member['kind'] ?? null) : null;
        if (!in_array($kind, ['adult', 'child'], true)) {
            fail(422, 'members', 'Chaque membre doit être un adulte ou un enfant.');
        }
        $profiles[] = ['name' => clean_name($member['name'] ?? null), 'kind' => $kind];
    }
    $adults = count(array_filter($profiles, fn($p) => $p['kind'] === 'adult'));
    $children = count($profiles) - $adults;
    if ($adults < 1 || $adults > MAX_ADULTS) {
        fail(422, 'members', 'Il faut entre 1 et ' . MAX_ADULTS . ' adultes.');
    }
    if ($children > MAX_CHILDREN) {
        fail(422, 'members', 'Pas plus de ' . MAX_CHILDREN . ' enfants.');
    }
    if (count($profiles) < MIN_MEMBERS || count($profiles) > MAX_MEMBERS) {
        fail(422, 'members', 'Une famille compte entre ' . MIN_MEMBERS . ' et ' . MAX_MEMBERS . ' membres.');
    }
    if (count(array_unique(array_map(fn($p) => mb_strtolower($p['name']), $profiles))) !== count($profiles)) {
        fail(422, 'members', 'Deux prénoms sont identiques.');
    }
    if (!is_int($adminIndex) || !isset($profiles[$adminIndex]) || $profiles[$adminIndex]['kind'] !== 'adult') {
        fail(422, 'admin', 'Choisis ton prénom parmi les adultes.');
    }

    $recoveryCode = readable_code(20);

    transaction(function () use ($familyName, $profiles, $adminIndex, $recoveryCode) {
        $familyId = q('INSERT INTO families (name, recovery_hash) VALUES (?, ?) RETURNING id', [$familyName, token_hash($recoveryCode)])->fetchColumn();

        // Le profil de l'administrateur occupe la première place.
        $ordered = array_merge([$profiles[$adminIndex]], array_values(array_diff_key($profiles, [$adminIndex => true])));
        $adminProfileId = null;
        foreach ($ordered as $i => $profile) {
            $id = q(
                'INSERT INTO profiles (family_id, position, name, kind, is_admin) VALUES (?, ?, ?, ?, ?) RETURNING id',
                [$familyId, $i + 1, $profile['name'], $profile['kind'], $i === 0 ? 'true' : 'false']
            )->fetchColumn();
            $adminProfileId ??= $id;
        }
        create_device($familyId, $adminProfileId);
    });

    json_response(['recoveryCode' => $recoveryCode], 201);
}

/** POST /admin/members — ajoute un membre à la famille. */
function api_admin_add_member(): never
{
    $me = require_admin();
    $name = clean_name(request_body()['name'] ?? null);
    $kind = request_body()['kind'] ?? null;
    if (!in_array($kind, ['adult', 'child'], true)) {
        fail(422, 'kind', 'Choisis adulte ou enfant.');
    }
    $id = transaction(function () use ($me, $name, $kind) {
        // Verrou sur la famille : deux ajouts simultanés ne prennent pas la même place.
        q('SELECT id FROM families WHERE id = ? FOR UPDATE', [$me['family_id']]);
        $rows = q('SELECT kind, lower(name) AS name, position FROM profiles WHERE family_id = ?', [$me['family_id']])->fetchAll();
        if (in_array(mb_strtolower($name), array_column($rows, 'name'), true)) {
            fail(409, 'duplicate_name', 'Il y a déjà un membre qui s\'appelle ' . $name . '.');
        }
        $sameKind = count(array_filter($rows, fn($r) => $r['kind'] === $kind));
        if ($kind === 'adult' && $sameKind >= MAX_ADULTS) {
            fail(409, 'too_many', 'Pas plus de ' . MAX_ADULTS . ' adultes.');
        }
        if ($kind === 'child' && $sameKind >= MAX_CHILDREN) {
            fail(409, 'too_many', 'Pas plus de ' . MAX_CHILDREN . ' enfants.');
        }
        if (count($rows) >= MAX_MEMBERS) {
            fail(409, 'too_many', 'Une famille compte au plus ' . MAX_MEMBERS . ' membres.');
        }
        $position = max(array_map('intval', array_column($rows, 'position'))) + 1;
        return q(
            'INSERT INTO profiles (family_id, position, name, kind) VALUES (?, ?, ?, ?) RETURNING id',
            [$me['family_id'], $position, $name, $kind]
        )->fetchColumn();
    });
    json_response(['id' => $id, 'members' => members_of($me['family_id'], $me['profile_id'])], 201);
}

/** Charge une invitation à partir du jeton et vérifie sa validité. */
function find_valid_invitation(string $token, bool $lock): array
{
    $sql = 'SELECT i.*, p.name AS profile_name, f.name AS family_name, (i.expires_at < now()) AS expired
              FROM invitations i
              JOIN profiles p ON p.id = i.profile_id
              JOIN families f ON f.id = i.family_id
             WHERE i.token_hash = ?' . ($lock ? ' FOR UPDATE OF i' : '');
    $invitation = q($sql, [token_hash($token)])->fetch();

    if (!$invitation) {
        fail(404, 'invitation_invalid', 'Cette invitation n\'existe pas. Vérifie le lien ou demande un nouveau QR code.');
    }
    if ($invitation['used_at'] !== null) {
        fail(410, 'invitation_used', 'Cette invitation a déjà été utilisée. Demande un nouveau QR code à l\'administrateur.');
    }
    if ($invitation['revoked_at'] !== null) {
        fail(410, 'invitation_replaced', 'Cette invitation a été remplacée par une plus récente.');
    }
    if ($invitation['expired']) {
        fail(410, 'invitation_expired', 'Cette invitation a expiré (validité ' . INVITATION_TTL_MINUTES . ' minutes). Demande un nouveau QR code.');
    }
    return $invitation;
}

function invitation_token_input(): string
{
    $token = request_body()['token'] ?? '';
    if (!is_string($token) || !preg_match('/^[A-Za-z0-9_-]{40,64}$/', $token)) {
        fail(404, 'invitation_invalid', 'Ce lien d\'invitation est incomplet ou invalide.');
    }
    return $token;
}

/** POST /invitations/preview — affiche le prénom sans consommer l'invitation. */
function api_invitation_preview(): never
{
    $invitation = find_valid_invitation(invitation_token_input(), false);
    $device = current_device();
    json_response([
        'profileName'       => $invitation['profile_name'],
        'familyName'        => $invitation['family_name'],
        'expiresAt'         => $invitation['expires_at'],
        'alreadyAssociated' => $device && $device['revoked_at'] === null ? $device['name'] : null,
    ]);
}

/** POST /invitations/accept — consomme l'invitation (usage unique, transactionnel). */
function api_invitation_accept(): never
{
    $token = invitation_token_input();
    $device = current_device();
    if ($device && $device['revoked_at'] === null) {
        fail(409, 'already_associated', 'Ce navigateur est déjà associé au profil de ' . $device['name'] . '.');
    }

    $profileName = transaction(function () use ($token) {
        // FOR UPDATE : un second appareil qui utilise le même jeton attend
        // la fin de cette transaction puis voit l'invitation comme utilisée.
        $invitation = find_valid_invitation($token, true);
        $active = q('SELECT 1 FROM devices WHERE profile_id = ? AND revoked_at IS NULL', [$invitation['profile_id']])->fetchColumn();
        if ($active) {
            fail(409, 'profile_taken', 'Le profil de ' . $invitation['profile_name'] . ' est déjà associé à un autre appareil.');
        }
        $deviceId = create_device($invitation['family_id'], $invitation['profile_id']);
        q('UPDATE invitations SET used_at = now(), used_by_device = ? WHERE id = ?', [$deviceId, $invitation['id']]);
        return $invitation['profile_name'];
    });

    json_response(['profileName' => $profileName]);
}

/** POST /recover — remplace le téléphone administrateur avec le code de récupération. */
function api_recover(): never
{
    $code = normalize_code((string) (request_body()['code'] ?? ''));
    $device = current_device();
    if ($device && $device['revoked_at'] === null && !$device['is_admin']) {
        fail(409, 'already_associated', 'Ce navigateur est déjà associé au profil de ' . $device['name'] . '.');
    }
    $newCode = readable_code(20);

    $adminName = transaction(function () use ($code, $newCode) {
        $family = q('SELECT id FROM families WHERE recovery_hash = ? FOR UPDATE', [token_hash($code)])->fetch();
        if (!$family) {
            fail(403, 'bad_recovery_code', 'Code de récupération incorrect ou déjà utilisé.');
        }
        $admin = q('SELECT id, name FROM profiles WHERE family_id = ? AND is_admin', [$family['id']])->fetch();
        q('UPDATE devices SET revoked_at = now() WHERE profile_id = ? AND revoked_at IS NULL', [$admin['id']]);
        create_device($family['id'], $admin['id']);
        // L'ancien code est invalidé : seul le nouveau fonctionnera.
        q('UPDATE families SET recovery_hash = ? WHERE id = ?', [token_hash($newCode), $family['id']]);
        return $admin['name'];
    });

    json_response(['profileName' => $adminName, 'recoveryCode' => $newCode]);
}

/** POST /transfer/create — code court pour l'app installée sur l'écran d'accueil. */
function api_transfer_create(): never
{
    $me = require_member();
    $code = readable_code(8);
    transaction(function () use ($me, $code) {
        q('UPDATE transfer_codes SET used_at = now() WHERE device_id = ? AND used_at IS NULL', [$me['device_id']]);
        q(
            "INSERT INTO transfer_codes (device_id, code_hash, expires_at) VALUES (?, ?, now() + make_interval(mins => ?))",
            [$me['device_id'], token_hash($code), TRANSFER_TTL_MINUTES]
        );
    });
    json_response(['code' => $code, 'minutes' => TRANSFER_TTL_MINUTES]);
}

/** POST /transfer/redeem — l'app installée reprend la session du navigateur. */
function api_transfer_redeem(): never
{
    $code = normalize_code((string) (request_body()['code'] ?? ''));
    $name = transaction(function () use ($code) {
        $row = q(
            'SELECT t.id, t.device_id, t.used_at, (t.expires_at < now()) AS expired, d.revoked_at, p.name
               FROM transfer_codes t
               JOIN devices d ON d.id = t.device_id
               JOIN profiles p ON p.id = d.profile_id
              WHERE t.code_hash = ? FOR UPDATE OF t, d',
            [token_hash($code)]
        )->fetch();
        if (!$row || $row['used_at'] !== null || $row['expired'] || $row['revoked_at'] !== null) {
            fail(403, 'bad_transfer_code', 'Code incorrect ou expiré. Génère un nouveau code depuis le navigateur associé.');
        }
        // Nouveau jeton pour le même appareil : l'ancien navigateur est déconnecté,
        // il reste donc un seul appareil actif pour ce profil.
        $token = random_token();
        q('UPDATE devices SET token_hash = ?, user_agent = ?, last_seen_at = now() WHERE id = ?',
            [token_hash($token), mb_substr($_SERVER['HTTP_USER_AGENT'] ?? '', 0, 300), $row['device_id']]);
        q('UPDATE transfer_codes SET used_at = now() WHERE id = ?', [$row['id']]);
        set_session_cookie($token);
        return $row['name'];
    });
    json_response(['profileName' => $name]);
}

/** GET /admin/devices — état des profils de la famille. */
function api_admin_devices(): never
{
    $me = require_admin();
    $rows = q(
        "SELECT p.id, p.name, p.kind, p.position, p.is_admin,
                d.created_at AS device_since, d.last_seen_at, d.user_agent,
                (SELECT count(*) FROM push_subscriptions s WHERE s.device_id = d.id) AS push_count,
                i.expires_at AS invitation_expires_at
           FROM profiles p
      LEFT JOIN devices d ON d.profile_id = p.id AND d.revoked_at IS NULL
      LEFT JOIN invitations i ON i.profile_id = p.id AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
          WHERE p.family_id = ?
       ORDER BY p.position",
        [$me['family_id']]
    )->fetchAll();

    json_response([
        'profiles' => array_map(fn($r) => [
            'id'                  => $r['id'],
            'name'                => $r['name'],
            'kind'                => $r['kind'],
            'position'            => (int) $r['position'],
            'isAdmin'             => (bool) $r['is_admin'],
            'isMe'                => $r['id'] === $me['profile_id'],
            'device'              => $r['device_since'] ? [
                'since'    => $r['device_since'],
                'lastSeen' => $r['last_seen_at'],
                'label'    => device_label((string) $r['user_agent']),
                // Le serveur a-t-il un abonnement aux notifications pour cet appareil ?
                'notifications' => (int) $r['push_count'] > 0,
            ] : null,
            'invitationExpiresAt' => $r['invitation_expires_at'],
        ], $rows),
        'appUrl'        => app_url(),
        'appUrlWarning' => app_url_warning(),
    ]);
}

function app_url_warning(): ?string
{
    $host = parse_url(app_url(), PHP_URL_HOST) ?? '';
    if ($host === 'localhost' || str_starts_with($host, '127.') || $host === '::1' || $host === '0.0.0.0') {
        return 'Les QR codes pointent vers ' . app_url() . ', une adresse inaccessible depuis les autres téléphones. Ouvre l\'app via l\'adresse IP de l\'ordinateur sur le Wi-Fi ou configure APP_URL.';
    }
    if (is_production() && !str_starts_with(app_url(), 'https://')) {
        return 'En production, APP_URL doit commencer par https://.';
    }
    return null;
}

/** Libellé lisible d'un appareil à partir du User-Agent. */
function device_label(string $ua): string
{
    $os = match (true) {
        str_contains($ua, 'iPhone')  => 'iPhone',
        str_contains($ua, 'iPad')    => 'iPad',
        str_contains($ua, 'Android') => 'Android',
        str_contains($ua, 'Mac OS')  => 'Mac',
        str_contains($ua, 'Windows') => 'Windows',
        str_contains($ua, 'Linux')   => 'Linux',
        default                      => 'Appareil',
    };
    $browser = match (true) {
        str_contains($ua, 'Edg/')     => 'Edge',
        str_contains($ua, 'Firefox')  => 'Firefox',
        str_contains($ua, 'CriOS'), str_contains($ua, 'Chrome') => 'Chrome',
        str_contains($ua, 'Safari')   => 'Safari',
        default                       => '',
    };
    return trim("$os $browser");
}

/** POST /admin/invitations — génère (ou régénère) l'invitation d'un profil. */
function api_admin_invite(): never
{
    $me = require_admin();
    $profileId = request_body()['profileId'] ?? null;
    if (!is_uuid($profileId)) {
        fail(422, 'profile', 'Profil invalide.');
    }
    $token = random_token();

    $result = transaction(function () use ($me, $profileId, $token) {
        $profile = q('SELECT id, name FROM profiles WHERE id = ? AND family_id = ? FOR UPDATE', [$profileId, $me['family_id']])->fetch();
        if (!$profile) {
            fail(404, 'profile', 'Profil introuvable.');
        }
        if (q('SELECT 1 FROM devices WHERE profile_id = ? AND revoked_at IS NULL', [$profileId])->fetchColumn()) {
            fail(409, 'profile_has_device', $profile['name'] . ' a déjà un appareil associé. Révoque-le d\'abord pour en associer un autre.');
        }
        // Régénérer invalide l'invitation précédente.
        q('UPDATE invitations SET revoked_at = now() WHERE profile_id = ? AND used_at IS NULL AND revoked_at IS NULL', [$profileId]);
        $expiresAt = q(
            'INSERT INTO invitations (family_id, profile_id, token_hash, created_by, expires_at)
             VALUES (?, ?, ?, ?, now() + make_interval(mins => ?)) RETURNING expires_at',
            [$me['family_id'], $profileId, token_hash($token), $me['profile_id'], INVITATION_TTL_MINUTES]
        )->fetchColumn();
        return ['name' => $profile['name'], 'expiresAt' => $expiresAt];
    });

    json_response([
        'profileName' => $result['name'],
        'url'         => app_url() . '/#/rejoindre/' . $token,
        'expiresAt'   => $result['expiresAt'],
        'warning'     => app_url_warning(),
    ]);
}

/** POST /admin/recovery — remplace le code de récupération (l'ancien devient invalide). */
function api_admin_new_recovery(): never
{
    $me = require_admin();
    $code = readable_code(20);
    q('UPDATE families SET recovery_hash = ? WHERE id = ?', [token_hash($code), $me['family_id']]);
    json_response(['recoveryCode' => $code]);
}

/**
 * POST /admin/family/delete — { confirm: "nom de la famille" } : supprime définitivement
 * l'espace familial et TOUTES ses données (membres, appareils, idées, votes,
 * notifications). Exigé par Google Play (suppression du compte depuis l'app).
 */
function api_admin_delete_family(): never
{
    $me = require_admin();
    $typed = request_body()['confirm'] ?? '';
    $norm = fn(string $v) => mb_strtolower(trim(preg_replace('/\s+/u', ' ', $v)));
    if (!is_string($typed) || $norm($typed) !== $norm($me['family_name'])) {
        fail(422, 'confirm', 'Pour confirmer, écris exactement le nom de la famille : « ' . $me['family_name'] . ' ».');
    }
    // Ordre explicite : certaines tables pointent vers les profils/appareils sans
    // « ON DELETE CASCADE », la suppression en cascade seule échouerait.
    transaction(function () use ($me) {
        $f = [$me['family_id']];
        q('DELETE FROM polls WHERE family_id = ?', $f);
        q('DELETE FROM ideas WHERE family_id = ?', $f);
        q('DELETE FROM invitations WHERE family_id = ?', $f);
        q('DELETE FROM families WHERE id = ?', $f);
    });
    clear_session_cookie();
    json_response(['deleted' => true]);
}

/** POST /admin/devices/revoke — déconnecte l'appareil d'un profil. */
function api_admin_revoke(): never
{
    $me = require_admin();
    $profileId = request_body()['profileId'] ?? null;
    if (!is_uuid($profileId)) {
        fail(422, 'profile', 'Profil invalide.');
    }
    if ($profileId === $me['profile_id']) {
        fail(409, 'self', 'Tu ne peux pas révoquer ton propre appareil. Utilise le code de récupération sur ton nouveau téléphone.');
    }
    if (!q('SELECT 1 FROM profiles WHERE id = ? AND family_id = ?', [$profileId, $me['family_id']])->fetchColumn()) {
        fail(404, 'profile', 'Profil introuvable.');
    }
    $count = q(
        'UPDATE devices SET revoked_at = now() WHERE profile_id = ? AND family_id = ? AND revoked_at IS NULL',
        [$profileId, $me['family_id']]
    )->rowCount();
    json_response(['revoked' => $count]);
}
