<?php
declare(strict_types=1);
require __DIR__ . '/lib/storage.php';

/*
 * API JSON utilisée par assets/poll.js
 *   GET  api.php?action=poll&id=XXX         -> sondage + "a déjà voté ?"
 *   POST api.php  {action:"vote",  id, option}
 *   POST api.php  {action:"close", id, key}
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function respond(array $data, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$input = $method === 'POST'
    ? (json_decode((string) file_get_contents('php://input'), true) ?: [])
    : $_GET;

$action = (string) ($input['action'] ?? '');
$id = (string) ($input['id'] ?? '');

try {
    $poll = poll_load($id);
} catch (InvalidArgumentException $e) {
    respond(['error' => $e->getMessage()], 400);
}
if (!$poll) {
    respond(['error' => 'Sondage introuvable.'], 404);
}

$voter = voter_hash();

switch ("$method $action") {
    case 'GET poll':
        respond([
            'poll'     => poll_public($poll),
            'hasVoted' => in_array($voter, $poll['voters'], true),
        ]);

    case 'POST vote':
        $option = $input['option'] ?? null;
        if (!is_int($option)) {
            respond(['error' => 'Choix invalide.'], 400);
        }
        $error = null;
        $poll = poll_update($id, function (array $poll) use ($option, $voter, &$error) {
            if ($poll['closed']) {
                $error = ['Ce sondage est clos.', 409];
            } elseif (in_array($voter, $poll['voters'], true)) {
                $error = ['Tu as déjà voté.', 409];
            } elseif (!isset($poll['options'][$option])) {
                $error = ['Choix invalide.', 400];
            } else {
                $poll['options'][$option]['votes']++;
                $poll['voters'][] = $voter;
            }
            return $poll;
        });
        if ($error) {
            respond(['error' => $error[0]], $error[1]);
        }
        respond(['poll' => poll_public($poll), 'hasVoted' => true]);

    case 'POST close':
        if (!is_admin($poll, (string) ($input['key'] ?? ''))) {
            respond(['error' => 'Clé d\'administration invalide.'], 403);
        }
        $poll = poll_update($id, function (array $poll) {
            $poll['closed'] = true;
            return $poll;
        });
        respond(['poll' => poll_public($poll), 'hasVoted' => in_array($voter, $poll['voters'], true)]);

    default:
        respond(['error' => 'Action inconnue.'], 400);
}
