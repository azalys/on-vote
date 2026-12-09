<?php
declare(strict_types=1);

/*
 * Votes : création, propositions, réponses, clôture, classement et tirage.
 *
 * Règle de confidentialité : tant qu'un vote est ouvert, le serveur ne
 * renvoie à un membre que SES réponses, et seulement le nombre de réponses
 * des autres. Les totaux n'apparaissent qu'après la clôture.
 */

const ANSWER_LABELS = [2 => 'Carrément', 1 => 'Ça me va', 0 => 'Pas ce soir'];

function load_poll(string $id, array $me, bool $lock = false): array
{
    if (!is_uuid($id)) {
        fail(404, 'poll_not_found', 'Vote introuvable.');
    }
    $poll = q('SELECT * FROM polls WHERE id = ? AND family_id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id, $me['family_id']])->fetch();
    if (!$poll) {
        fail(404, 'poll_not_found', 'Vote introuvable.');
    }
    return $poll;
}

function pg_array(?string $value): array
{
    if ($value === null || $value === '{}') {
        return [];
    }
    return explode(',', trim($value, '{}'));
}

/** Nombre de réponses de chaque membre pour un vote. */
function poll_progress(array $poll): array
{
    return q(
        'SELECT p.id, p.name, p.position,
                (SELECT count(*) FROM answers a WHERE a.poll_id = ? AND a.profile_id = p.id) AS answered
           FROM profiles p WHERE p.family_id = ? ORDER BY p.position',
        [$poll['id'], $poll['family_id']]
    )->fetchAll();
}

function option_count(string $pollId): int
{
    return (int) q('SELECT count(*) FROM poll_options WHERE poll_id = ?', [$pollId])->fetchColumn();
}

/** Vue complète d'un vote pour un membre donné. */
function poll_view(string $pollId, array $me): array
{
    $poll = load_poll($pollId, $me);
    $names = array_column(q('SELECT id, name FROM profiles WHERE family_id = ?', [$me['family_id']])->fetchAll(), 'name', 'id');
    $closed = $poll['closed_at'] !== null;

    $options = q(
        'SELECT o.id, o.label, o.url, o.added_by, a.value AS my_answer
           FROM poll_options o
      LEFT JOIN answers a ON a.option_id = o.id AND a.profile_id = ?
          WHERE o.poll_id = ?
       ORDER BY o.created_at, o.id',
        [$me['profile_id'], $poll['id']]
    )->fetchAll();
    $total = count($options);

    $members = array_map(fn($m) => [
        'id'       => $m['id'],
        'name'     => $m['name'],
        'isMe'     => $m['id'] === $me['profile_id'],
        'answered' => (int) $m['answered'],
        'complete' => $total > 0 && (int) $m['answered'] === $total,
    ], poll_progress($poll));
    $completeCount = count(array_filter($members, fn($m) => $m['complete']));

    $view = [
        'id'          => $poll['id'],
        'question'    => $poll['question'],
        'createdBy'   => ['id' => $poll['created_by'], 'name' => $names[$poll['created_by']] ?? '?'],
        'createdAt'   => $poll['created_at'],
        'closed'      => $closed,
        'closedAt'    => $poll['closed_at'],
        'options'     => array_map(fn($o) => [
            'id'       => $o['id'],
            'label'    => $o['label'],
            'url'      => $o['url'],
            'addedBy'  => $names[$o['added_by']] ?? '?',
            'myAnswer' => $o['my_answer'] === null ? null : (int) $o['my_answer'],
        ], $options),
        'members'       => $members,
        'completeCount' => $completeCount,
        'memberCount'   => count($members),
        'canClose'      => !$closed && $completeCount >= 1
                           && ($poll['created_by'] === $me['profile_id'] || $me['is_admin']),
        'canManage'     => $poll['created_by'] === $me['profile_id'] || (bool) $me['is_admin'],
        'canAddOption'  => !$closed && $total < MAX_OPTIONS,
    ];

    if ($closed) {
        $counted = pg_array($poll['counted_profiles']);
        $view['result'] = [
            'closedBy'      => $poll['closed_by'] ? ($names[$poll['closed_by']] ?? '?') : null,
            'automatic'     => $poll['closed_by'] === null,
            'countedCount'  => count($counted),
            'countedNames'  => array_values(array_map(fn($id) => $names[$id] ?? '?', $counted)),
            'ranking'       => json_decode($poll['results'], true),
            'tiedOptionIds' => pg_array($poll['tied_option_ids']),
            'winnerId'      => $poll['winner_option_id'],
            'drawn'         => $poll['drawn_at'] !== null,
            'drawnBy'       => $poll['drawn_by'] ? ($names[$poll['drawn_by']] ?? '?') : null,
        ];
    }
    return $view;
}

/**
 * Classement : moins de « Pas ce soir » d'abord, puis plus de « Carrément ».
 * Les options à égalité sur ces deux critères partagent le même rang.
 */
function rank_options(array $options): array
{
    usort($options, fn($a, $b) => [$a['no'], -$a['yes'], $a['order']] <=> [$b['no'], -$b['yes'], $b['order']]);
    $rank = 0;
    $previous = null;
    foreach ($options as $i => &$option) {
        $key = $option['no'] . '/' . $option['yes'];
        if ($key !== $previous) {
            $rank = $i + 1;
            $previous = $key;
        }
        $option['rank'] = $rank;
        unset($option['order']);
    }
    return $options;
}

/** Clôt le vote en ne comptant que les bulletins complets. Appelée sous verrou. */
function close_poll(array $poll, ?string $closedBy): void
{
    $total = option_count($poll['id']);
    $counted = array_values(array_map(
        fn($m) => $m['id'],
        array_filter(poll_progress($poll), fn($m) => $total > 0 && (int) $m['answered'] === $total)
    ));
    if (!$counted) {
        fail(409, 'no_complete_ballot', 'Au moins une personne doit avoir répondu à toutes les propositions.');
    }

    $placeholders = implode(',', array_fill(0, count($counted), '?'));
    $rows = q(
        "SELECT o.id, o.label,
                count(*) FILTER (WHERE a.value = 2) AS yes,
                count(*) FILTER (WHERE a.value = 1) AS ok,
                count(*) FILTER (WHERE a.value = 0) AS no
           FROM poll_options o
      LEFT JOIN answers a ON a.option_id = o.id AND a.profile_id IN ($placeholders)
          WHERE o.poll_id = ?
       GROUP BY o.id, o.label, o.created_at
       ORDER BY o.created_at, o.id",
        [...$counted, $poll['id']]
    )->fetchAll();

    $ranking = rank_options(array_map(fn($r, $i) => [
        'optionId' => $r['id'],
        'label'    => $r['label'],
        'yes'      => (int) $r['yes'],
        'ok'       => (int) $r['ok'],
        'no'       => (int) $r['no'],
        'order'    => $i,
    ], $rows, array_keys($rows)));

    $tied = array_values(array_map(fn($o) => $o['optionId'], array_filter($ranking, fn($o) => $o['rank'] === 1)));
    $winner = count($tied) === 1 ? $tied[0] : null;

    q(
        'UPDATE polls SET closed_at = now(), closed_by = ?, counted_profiles = ?::uuid[], results = ?::jsonb,
                tied_option_ids = ?::uuid[], winner_option_id = ? WHERE id = ?',
        [
            $closedBy,
            '{' . implode(',', $counted) . '}',
            json_encode($ranking, JSON_UNESCAPED_UNICODE),
            '{' . implode(',', count($tied) > 1 ? $tied : []) . '}',
            $winner,
            $poll['id'],
        ]
    );
}

/** Clôture automatique quand tous les membres de la famille ont répondu à tout. */
function maybe_auto_close(array $poll): void
{
    $total = option_count($poll['id']);
    $progress = poll_progress($poll);
    $complete = array_filter($progress, fn($m) => $total > 0 && (int) $m['answered'] === $total);
    if (count($complete) === count($progress)) {
        close_poll($poll, null);
    }
}

/** Lit une proposition depuis la requête : texte libre ou idée de la réserve. */
function option_from_input(array $raw, array $me): array
{
    $ideaId = $raw['ideaId'] ?? null;
    if ($ideaId !== null) {
        if (!is_uuid($ideaId)) {
            fail(422, 'idea', 'Idée invalide.');
        }
        $idea = q('SELECT id, title, url FROM ideas WHERE id = ? AND family_id = ?', [$ideaId, $me['family_id']])->fetch();
        if (!$idea) {
            fail(404, 'idea', 'Cette idée n\'existe plus dans la réserve.');
        }
        return ['label' => $idea['title'], 'url' => $idea['url'], 'ideaId' => $idea['id']];
    }
    $label = is_string($raw['label'] ?? null) ? trim(preg_replace('/\s+/u', ' ', $raw['label'])) : '';
    if ($label === '' || mb_strlen($label) > 80) {
        fail(422, 'label', 'Chaque proposition doit faire entre 1 et 80 caractères.');
    }
    return ['label' => $label, 'url' => null, 'ideaId' => null];
}

function insert_option(string $pollId, array $option, string $profileId): void
{
    try {
        q('SAVEPOINT add_option');
        q(
            'INSERT INTO poll_options (poll_id, label, url, idea_id, added_by) VALUES (?, ?, ?, ?, ?)',
            [$pollId, $option['label'], $option['url'], $option['ideaId'], $profileId]
        );
        q('RELEASE SAVEPOINT add_option');
    } catch (PDOException $e) {
        if ($e->getCode() === '23505') {
            q('ROLLBACK TO SAVEPOINT add_option');
            fail(409, 'duplicate_option', '« ' . $option['label'] . ' » est déjà proposé.');
        }
        throw $e;
    }
}

/** GET /home — vote en cours et derniers résultats. */
function api_home(): never
{
    $me = require_member();
    $open = q('SELECT id FROM polls WHERE family_id = ? AND closed_at IS NULL', [$me['family_id']])->fetchColumn();
    $current = null;
    if ($open) {
        $view = poll_view($open, $me);
        $mine = array_values(array_filter($view['members'], fn($m) => $m['isMe']))[0];
        $current = [
            'id'            => $view['id'],
            'question'      => $view['question'],
            'createdBy'     => $view['createdBy']['name'],
            'optionCount'   => count($view['options']),
            'members'       => $view['members'],
            'completeCount' => $view['completeCount'],
            'myRemaining'   => count($view['options']) - $mine['answered'],
        ];
    }
    json_response(['current' => $current, 'history' => history_rows($me, 3)]);
}

function history_rows(array $me, int $limit): array
{
    $rows = q(
        'SELECT p.id, p.question, p.closed_at, p.results, p.winner_option_id, p.tied_option_ids,
                cardinality(p.counted_profiles) AS counted, w.label AS winner
           FROM polls p
      LEFT JOIN poll_options w ON w.id = p.winner_option_id
          WHERE p.family_id = ? AND p.closed_at IS NOT NULL
       ORDER BY p.closed_at DESC LIMIT ?',
        [$me['family_id'], $limit]
    )->fetchAll();
    return array_map(fn($r) => [
        'id'          => $r['id'],
        'question'    => $r['question'],
        'closedAt'    => $r['closed_at'],
        'winner'      => $r['winner'],
        'pendingDraw' => $r['winner'] === null && count(pg_array($r['tied_option_ids'])) > 1,
        'counted'     => (int) $r['counted'],
    ], $rows);
}

/** GET /history */
function api_history(): never
{
    $me = require_member();
    json_response(['polls' => history_rows($me, 200)]);
}

/** POST /polls — lance un vote. */
function api_poll_create(): never
{
    $me = require_member();
    $question = input_string('question', 120);
    $rawOptions = request_body()['options'] ?? null;
    if (!is_array($rawOptions)) {
        fail(422, 'options', 'Propose au moins deux options.');
    }
    $options = [];
    foreach ($rawOptions as $raw) {
        if (!is_array($raw)) {
            fail(422, 'options', 'Proposition invalide.');
        }
        $option = option_from_input($raw, $me);
        $options[mb_strtolower($option['label'])] ??= $option; // doublons ignorés
    }
    if (count($options) < 2) {
        fail(422, 'options', 'Propose au moins deux options différentes.');
    }
    if (count($options) > MAX_OPTIONS) {
        fail(422, 'options', 'Pas plus de ' . MAX_OPTIONS . ' propositions.');
    }

    $pollId = transaction(function () use ($me, $question, $options) {
        q('SELECT id FROM families WHERE id = ? FOR UPDATE', [$me['family_id']]);
        if (q('SELECT 1 FROM polls WHERE family_id = ? AND closed_at IS NULL', [$me['family_id']])->fetchColumn()) {
            fail(409, 'poll_open', 'Un vote est déjà en cours. Termine-le avant d\'en lancer un autre.');
        }
        $pollId = q('INSERT INTO polls (family_id, question, created_by) VALUES (?, ?, ?) RETURNING id',
            [$me['family_id'], $question, $me['profile_id']])->fetchColumn();
        foreach ($options as $option) {
            insert_option($pollId, $option, $me['profile_id']);
        }
        return $pollId;
    });
    json_response(poll_view($pollId, $me), 201);
}

/** GET /polls/{id} */
function api_poll_get(string $id): never
{
    $me = require_member();
    json_response(poll_view($id, $me));
}

/** POST /polls/{id}/options — ajoute une idée à un vote en cours. */
function api_poll_add_option(string $id): never
{
    $me = require_member();
    $option = option_from_input(request_body(), $me);
    transaction(function () use ($id, $me, $option) {
        $poll = load_poll($id, $me, true);
        if ($poll['closed_at'] !== null) {
            fail(409, 'poll_closed', 'Ce vote est terminé.');
        }
        if (option_count($id) >= MAX_OPTIONS) {
            fail(409, 'too_many_options', 'Pas plus de ' . MAX_OPTIONS . ' propositions.');
        }
        insert_option($id, $option, $me['profile_id']);
    });
    json_response(poll_view($id, $me), 201);
}

/** POST /polls/{id}/answers — enregistre ou modifie la réponse du membre connecté. */
function api_poll_answer(string $id): never
{
    $me = require_member();
    $optionId = request_body()['optionId'] ?? null;
    $value = request_body()['value'] ?? null;
    if (!is_uuid($optionId) || !in_array($value, [0, 1, 2], true)) {
        fail(422, 'answer', 'Réponse invalide.');
    }
    transaction(function () use ($id, $me, $optionId, $value) {
        $poll = load_poll($id, $me, true);
        if ($poll['closed_at'] !== null) {
            fail(409, 'poll_closed', 'Ce vote est terminé, les réponses ne peuvent plus changer.');
        }
        if (!q('SELECT 1 FROM poll_options WHERE id = ? AND poll_id = ?', [$optionId, $id])->fetchColumn()) {
            fail(404, 'option', 'Cette proposition n\'existe pas.');
        }
        // Le profil vient toujours de la session : impossible de voter pour quelqu'un d'autre.
        q(
            'INSERT INTO answers (poll_id, option_id, profile_id, value) VALUES (?, ?, ?, ?)
             ON CONFLICT (option_id, profile_id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
            [$id, $optionId, $me['profile_id'], $value]
        );
        maybe_auto_close($poll);
    });
    json_response(poll_view($id, $me));
}

/** POST /polls/{id}/close — clôture anticipée par l'auteur ou l'administrateur. */
function api_poll_close(string $id): never
{
    $me = require_member();
    transaction(function () use ($id, $me) {
        $poll = load_poll($id, $me, true);
        if ($poll['created_by'] !== $me['profile_id'] && !$me['is_admin']) {
            fail(403, 'not_allowed', 'Seul l\'auteur du vote ou l\'administrateur peut le clôturer.');
        }
        if ($poll['closed_at'] !== null) {
            fail(409, 'poll_closed', 'Ce vote est déjà terminé.');
        }
        close_poll($poll, $me['profile_id']);
    });
    json_response(poll_view($id, $me));
}

/** POST /polls/{id}/draw — tirage au sort entre les ex æquo, enregistré une fois pour toutes. */
function api_poll_draw(string $id): never
{
    $me = require_member();
    transaction(function () use ($id, $me) {
        $poll = load_poll($id, $me, true);
        $tied = pg_array($poll['tied_option_ids']);
        if ($poll['closed_at'] === null || count($tied) < 2) {
            fail(409, 'no_draw', 'Aucun tirage au sort à faire pour ce vote.');
        }
        if ($poll['winner_option_id'] !== null) {
            return; // déjà tiré : le résultat reste le même pour tout le monde
        }
        $winner = $tied[random_int(0, count($tied) - 1)];
        q('UPDATE polls SET winner_option_id = ?, drawn_at = now(), drawn_by = ? WHERE id = ?', [$winner, $me['profile_id'], $id]);
    });
    json_response(poll_view($id, $me));
}
