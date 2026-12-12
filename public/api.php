<?php
declare(strict_types=1);

/*
 * Point d'entrée de l'API JSON : /api.php/<route>
 */

require dirname(__DIR__) . '/src/bootstrap.php';
require dirname(__DIR__) . '/src/http.php';
require dirname(__DIR__) . '/src/family.php';
require dirname(__DIR__) . '/src/polls.php';
require dirname(__DIR__) . '/src/ideas.php';
require dirname(__DIR__) . '/src/push.php';

header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = '/' . trim($_SERVER['PATH_INFO'] ?? '', '/');

const UUID = '([0-9a-f-]{36})';

$routes = [
    ['GET',  '#^/session$#',                      'api_session'],
    ['POST', '#^/setup$#',                        'api_setup'],
    ['POST', '#^/invitations/preview$#',          'api_invitation_preview'],
    ['POST', '#^/invitations/accept$#',           'api_invitation_accept'],
    ['POST', '#^/recover$#',                      'api_recover'],
    ['POST', '#^/transfer/create$#',              'api_transfer_create'],
    ['POST', '#^/transfer/redeem$#',              'api_transfer_redeem'],
    ['GET',  '#^/admin/devices$#',                'api_admin_devices'],
    ['POST', '#^/admin/invitations$#',            'api_admin_invite'],
    ['POST', '#^/admin/devices/revoke$#',         'api_admin_revoke'],
    ['POST', '#^/admin/recovery$#',               'api_admin_new_recovery'],
    ['POST', '#^/admin/members$#',                'api_admin_add_member'],
    ['POST', '#^/admin/family/delete$#',          'api_admin_delete_family'],
    ['GET',  '#^/home$#',                         'api_home'],
    ['GET',  '#^/history$#',                      'api_history'],
    ['POST', '#^/polls$#',                        'api_poll_create'],
    ['GET',  '#^/polls/' . UUID . '$#',           'api_poll_get'],
    ['POST', '#^/polls/' . UUID . '/proposal$#',  'api_poll_propose'],
    ['POST', '#^/polls/' . UUID . '/proposal/withdraw$#', 'api_poll_withdraw'],
    ['POST', '#^/polls/' . UUID . '/start$#',     'api_poll_start'],
    ['POST', '#^/polls/' . UUID . '/cancel$#',    'api_poll_cancel'],
    ['POST', '#^/polls/' . UUID . '/delete$#',    'api_poll_delete'],
    ['POST', '#^/polls/' . UUID . '/remind$#',    'api_poll_remind'],
    ['POST', '#^/polls/' . UUID . '/answers$#',   'api_poll_answer'],
    ['POST', '#^/polls/' . UUID . '/close$#',     'api_poll_close'],
    ['POST', '#^/polls/' . UUID . '/draw$#',      'api_poll_draw'],
    ['GET',  '#^/push/key$#',                     'api_push_key'],
    ['POST', '#^/push/subscribe$#',               'api_push_subscribe'],
    ['POST', '#^/push/unsubscribe$#',             'api_push_unsubscribe'],
    ['POST', '#^/push/test$#',                    'api_push_test'],
    ['GET',  '#^/ideas$#',                        'api_ideas_list'],
    ['POST', '#^/ideas$#',                        'api_ideas_create'],
    ['POST', '#^/ideas/' . UUID . '/delete$#',    'api_ideas_delete'],
];

try {
    foreach ($routes as [$verb, $pattern, $handler]) {
        if (preg_match($pattern, $path, $matches)) {
            if ($verb !== $method) {
                continue;
            }
            if ($method !== 'GET') {
                check_csrf();
            }
            $handler(...array_slice($matches, 1));
        }
    }
    fail(404, 'not_found', 'Route inconnue.');
} catch (ApiError $e) {
    json_response(['error' => $e->errorCode, 'message' => $e->getMessage()], $e->status);
} catch (Throwable $e) {
    error_log('[on-vote] ' . $e);
    // En développement, le détail aide à diagnostiquer (base absente, migrations…).
    // En production, il reste uniquement dans le journal du serveur.
    $message = 'Erreur du serveur. Réessaie dans un instant.';
    if (!is_production()) {
        $message .= ' Détail (visible en développement uniquement) : ' . $e->getMessage();
    }
    json_response(['error' => 'server', 'message' => $message], 500);
}
