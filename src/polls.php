<?php
declare(strict_types=1);

/*
 * Votes, en trois phases :
 *   1. « propose » : chaque membre choisit UNE proposition (une idée de la
 *      réserve dans les thèmes du vote, ou un texte libre) et se déclare prêt ;
 *   2. « vote »    : quand tout le monde est prêt (ou si l'auteur/l'admin lance
 *      le vote plus tôt), les propositions sont dévoilées ; chacun évalue
 *      celles des autres, jamais la sienne ;
 *   3. « closed »  : résultat figé.
 *
 * Confidentialité : pendant la phase 1, le serveur ne renvoie à un membre que
 * SA proposition et qui est prêt ; pendant la phase 2, que SES réponses et
 * l'avancement des autres. Les totaux et les auteurs n'apparaissent qu'à la fin.
 */

const ANSWER_LABELS = [2 => 'Carrément', 1 => 'Ça me va', 0 => 'Pas ce soir'];
const REMIND_COOLDOWN_MINUTES = 1;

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

function poll_phase(array $poll): string
{
    if ($poll['closed_at'] !== null) {
        return 'closed';
    }
    return $poll['voting_started_at'] === null ? 'propose' : 'vote';
}

/**
 * État d'avancement : propositions (avec leurs auteurs) et, pour chaque membre,
 * s'il est prêt, combien de propositions il doit évaluer et combien il a évaluées.
 */
function poll_state(array $poll): array
{
    $options = q('SELECT id, label, url, proposed_by, added_by FROM poll_options WHERE poll_id = ? ORDER BY created_at, id', [$poll['id']])->fetchAll();
    foreach ($options as &$option) {
        $option['owners'] = pg_array($option['proposed_by']);
    }
    unset($option);
    $answered = array_column(q('SELECT profile_id, count(*) AS n FROM answers WHERE poll_id = ? GROUP BY profile_id', [$poll['id']])->fetchAll(), 'n', 'profile_id');
    $ready = array_flip(array_column(q('SELECT profile_id FROM poll_submissions WHERE poll_id = ?', [$poll['id']])->fetchAll(), 'profile_id'));
    $voting = $poll['voting_started_at'] !== null;

    $members = [];
    foreach (q('SELECT id, name, position FROM profiles WHERE family_id = ? ORDER BY position', [$poll['family_id']])->fetchAll() as $m) {
        $required = count(array_filter($options, fn($o) => !in_array($m['id'], $o['owners'], true)));
        $done = (int) ($answered[$m['id']] ?? 0);
        $members[] = [
            'id'       => $m['id'],
            'name'     => $m['name'],
            'ready'    => isset($ready[$m['id']]),
            'answered' => $done,
            'required' => $required,
            'complete' => $voting && $done >= $required,
        ];
    }
    return ['options' => $options, 'members' => $members];
}

/** Vue complète d'un vote pour un membre donné. */
function poll_view(string $pollId, array $me): array
{
    $poll = load_poll($pollId, $me);
    $names = array_column(q('SELECT id, name FROM profiles WHERE family_id = ?', [$me['family_id']])->fetchAll(), 'name', 'id');
    $phase = poll_phase($poll);
    $closed = $phase === 'closed';
    $state = poll_state($poll);
    $canManage = $poll['created_by'] === $me['profile_id'] || (bool) $me['is_admin'];

    $myAnswers = array_column(q('SELECT option_id, value FROM answers WHERE poll_id = ? AND profile_id = ?', [$poll['id'], $me['profile_id']])->fetchAll(), 'value', 'option_id');

    $reminded = array_column(q('SELECT profile_id, sent_at FROM poll_reminders WHERE poll_id = ?', [$poll['id']])->fetchAll(), 'sent_at', 'profile_id');
    $members = array_map(fn($m) => [
        'id'         => $m['id'],
        'name'       => $m['name'],
        'isMe'       => $m['id'] === $me['profile_id'],
        'ready'      => $m['ready'],
        'answered'   => $m['answered'],
        'required'   => $m['required'],
        'complete'   => $m['complete'],
        // 🔔 possible pour quelqu'un d'autre qui n'a pas encore proposé (ou voté).
        'remindable' => $m['id'] !== $me['profile_id']
            && (($phase === 'propose' && !$m['ready']) || ($phase === 'vote' && !$m['complete'])),
        'remindedAt' => $reminded[$m['id']] ?? null,
    ], $state['members']);
    $readyCount = count(array_filter($members, fn($m) => $m['ready']));
    $completeCount = count(array_filter($members, fn($m) => $m['complete']));

    $mySubmission = q('SELECT label, url, idea_id FROM poll_submissions WHERE poll_id = ? AND profile_id = ?', [$poll['id'], $me['profile_id']])->fetch();

    $view = [
        'id'            => $poll['id'],
        'question'      => $poll['question'],
        'themes'        => pg_array_text($poll['themes']),
        'phase'         => $phase,
        'createdBy'     => ['id' => $poll['created_by'], 'name' => $names[$poll['created_by']] ?? '?'],
        'createdAt'     => $poll['created_at'],
        'closed'        => $closed,
        'closedAt'      => $poll['closed_at'],
        'mySubmission'  => $mySubmission ? ['label' => $mySubmission['label'], 'url' => $mySubmission['url'], 'ideaId' => $mySubmission['idea_id']] : null,
        // Pendant la phase de propositions, aucune proposition n'est dévoilée.
        'options'       => $phase === 'propose' ? [] : array_map(fn($o) => [
            'id'         => $o['id'],
            'label'      => $o['label'],
            'url'        => $o['url'],
            'mine'       => in_array($me['profile_id'], $o['owners'], true),
            // Les auteurs ne sont révélés qu'une fois le vote terminé.
            'proposedBy' => $closed ? array_values(array_map(fn($id) => $names[$id] ?? '?', $o['owners'] ?: [$o['added_by']])) : null,
            'myAnswer'   => isset($myAnswers[$o['id']]) ? (int) $myAnswers[$o['id']] : null,
        ], $state['options']),
        'members'       => $members,
        'readyCount'    => $readyCount,
        'completeCount' => $completeCount,
        'memberCount'   => count($members),
        'canManage'     => $canManage,
        'canStart'      => $phase === 'propose' && $canManage && $readyCount >= 2,
        'canCancel'     => !$closed && $canManage,
        'canClose'      => $phase === 'vote' && $canManage && $completeCount >= 1,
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
    $counted = array_values(array_map(fn($m) => $m['id'], array_filter(poll_state($poll)['members'], fn($m) => $m['complete'])));
    if (!$counted) {
        fail(409, 'no_complete_ballot', 'Au moins une personne doit avoir évalué toutes les propositions.');
    }

    $placeholders = implode(',', array_fill(0, count($counted), '?'));
    $rows = q(
        "SELECT o.id, o.label,
                count(a.value) FILTER (WHERE a.value = 2) AS yes,
                count(a.value) FILTER (WHERE a.value = 1) AS ok,
                count(a.value) FILTER (WHERE a.value = 0) AS no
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

/** Clôture automatique quand tous les membres ont évalué toutes les propositions des autres. */
function maybe_auto_close(array $poll): void
{
    if ($poll['voting_started_at'] === null || $poll['closed_at'] !== null) {
        return;
    }
    $members = poll_state($poll)['members'];
    if (count(array_filter($members, fn($m) => $m['complete'])) === count($members)) {
        close_poll($poll, null);
    }
}

/**
 * Passe à la phase de vote : les propositions de chacun deviennent les options
 * du vote (deux propositions identiques n'en font qu'une, avec deux auteurs).
 * Appelée sous verrou.
 */
function start_voting(array $poll): array
{
    $groups = [];
    foreach (q('SELECT * FROM poll_submissions WHERE poll_id = ? ORDER BY created_at', [$poll['id']])->fetchAll() as $s) {
        $key = mb_strtolower($s['label']);
        $groups[$key] ??= ['label' => $s['label'], 'url' => $s['url'], 'idea_id' => $s['idea_id'], 'owners' => []];
        $groups[$key]['owners'][] = $s['profile_id'];
        $groups[$key]['url'] ??= $s['url'];
    }
    // Ordre aléatoire : l'ordre d'affichage ne trahit pas qui a proposé quoi.
    $groups = array_values($groups);
    shuffle($groups);
    foreach ($groups as $g) {
        q(
            'INSERT INTO poll_options (poll_id, label, url, idea_id, added_by, proposed_by) VALUES (?, ?, ?, ?, ?, ?::uuid[])',
            [$poll['id'], $g['label'], $g['url'], $g['idea_id'], $g['owners'][0], '{' . implode(',', $g['owners']) . '}']
        );
    }
    q('UPDATE polls SET voting_started_at = now() WHERE id = ?', [$poll['id']]);
    $poll = q('SELECT * FROM polls WHERE id = ?', [$poll['id']])->fetch();
    // Cas limite : tout le monde a proposé la même chose → personne n'a rien à évaluer.
    maybe_auto_close($poll);
    return $poll;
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
            'themes'        => $view['themes'],
            'phase'         => $view['phase'],
            'createdBy'     => $view['createdBy']['name'],
            'optionCount'   => count($view['options']),
            'members'       => $view['members'],
            'readyCount'    => $view['readyCount'],
            'completeCount' => $view['completeCount'],
            'myReady'       => $mine['ready'],
            'canCancel'     => $view['canCancel'],
            'myRemaining'   => max(0, $mine['required'] - $mine['answered']),
        ];
    }
    json_response(['current' => $current, 'history' => history_rows($me, 3)]);
}

function history_rows(array $me, int $limit): array
{
    $rows = q(
        'SELECT p.id, p.question, p.closed_at, p.results, p.winner_option_id, p.tied_option_ids, p.created_by,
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
        'counted'     => (int) ($r['counted'] ?? 0),
        'canDelete'   => $r['created_by'] === $me['profile_id'] || (bool) $me['is_admin'],
    ], $rows);
}

/** GET /history */
function api_history(): never
{
    $me = require_member();
    json_response(['polls' => history_rows($me, 200)]);
}

/** POST /polls — lance un vote : { question?, themes: ["Sortie", "Activité"] } */
function api_poll_create(): never
{
    $me = require_member();
    $themes = request_body()['themes'] ?? null;
    if (!is_array($themes)) {
        fail(422, 'themes', 'Choisis au moins un thème.');
    }
    $themes = array_values(array_unique(array_filter($themes, 'is_string')));
    if (!$themes || array_diff($themes, IDEA_CATEGORIES)) {
        fail(422, 'themes', 'Choisis au moins un thème parmi ceux proposés.');
    }
    // Ordre des thèmes identique à celui de la liste officielle.
    $themes = array_values(array_intersect(IDEA_CATEGORIES, $themes));
    $question = input_string('question', 120, false) ?? 'On choisit : ' . implode(', ', $themes);

    $pollId = transaction(function () use ($me, $question, $themes) {
        q('SELECT id FROM families WHERE id = ? FOR UPDATE', [$me['family_id']]);
        if (q('SELECT 1 FROM polls WHERE family_id = ? AND closed_at IS NULL', [$me['family_id']])->fetchColumn()) {
            fail(409, 'poll_open', 'Un vote est déjà en cours. Termine-le avant d\'en lancer un autre.');
        }
        $themesSql = '{' . implode(',', array_map(fn($t) => '"' . addcslashes($t, '"\\') . '"', $themes)) . '}';
        return q('INSERT INTO polls (family_id, question, created_by, themes) VALUES (?, ?, ?, ?::text[]) RETURNING id',
            [$me['family_id'], $question, $me['profile_id'], $themesSql])->fetchColumn();
    });
    json_response(poll_view($pollId, $me), 201, fn() => notify_poll_opened($pollId, $me));
}

/** GET /polls/{id} */
function api_poll_get(string $id): never
{
    $me = require_member();
    json_response(poll_view($id, $me));
}

/**
 * POST /polls/{id}/proposal — « Je suis prêt » avec ma proposition :
 * { ideaId } (idée de la réserve, dans les thèmes du vote) ou { label }.
 */
function api_poll_propose(string $id): never
{
    $me = require_member();
    $body = request_body();
    transaction(function () use ($id, $me, $body) {
        $poll = load_poll($id, $me, true);
        if (poll_phase($poll) !== 'propose') {
            fail(409, 'not_proposing', 'Les propositions sont terminées : le vote a commencé.');
        }
        $ideaId = $body['ideaId'] ?? null;
        if ($ideaId !== null) {
            if (!is_uuid($ideaId)) {
                fail(422, 'idea', 'Idée invalide.');
            }
            $idea = q('SELECT id, title, url, category FROM ideas WHERE id = ? AND family_id = ?', [$ideaId, $me['family_id']])->fetch();
            if (!$idea) {
                fail(404, 'idea', 'Cette idée n\'existe plus dans la réserve.');
            }
            if (!in_array($idea['category'], pg_array_text($poll['themes']), true)) {
                fail(422, 'idea_theme', 'Cette idée ne fait pas partie des thèmes du vote.');
            }
            $proposal = ['label' => $idea['title'], 'url' => $idea['url'], 'ideaId' => $idea['id']];
        } else {
            $label = is_string($body['label'] ?? null) ? trim(preg_replace('/\s+/u', ' ', $body['label'])) : '';
            if ($label === '' || mb_strlen($label) > 80) {
                fail(422, 'label', 'Ta proposition doit faire entre 1 et 80 caractères.');
            }
            $proposal = ['label' => $label, 'url' => null, 'ideaId' => null];
        }
        q(
            'INSERT INTO poll_submissions (poll_id, profile_id, label, url, idea_id) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (poll_id, profile_id) DO UPDATE SET label = EXCLUDED.label, url = EXCLUDED.url, idea_id = EXCLUDED.idea_id',
            [$id, $me['profile_id'], $proposal['label'], $proposal['url'], $proposal['ideaId']]
        );
        // Tout le monde est prêt : on passe au vote.
        $total = (int) q('SELECT count(*) FROM profiles WHERE family_id = ?', [$me['family_id']])->fetchColumn();
        $ready = (int) q('SELECT count(*) FROM poll_submissions WHERE poll_id = ?', [$id])->fetchColumn();
        if ($ready >= $total) {
            start_voting($poll);
        }
    });
    json_response(poll_view($id, $me));
}

/** POST /polls/{id}/proposal/withdraw — je ne suis plus prêt (pour changer de proposition). */
function api_poll_withdraw(string $id): never
{
    $me = require_member();
    transaction(function () use ($id, $me) {
        $poll = load_poll($id, $me, true);
        if (poll_phase($poll) !== 'propose') {
            fail(409, 'not_proposing', 'Trop tard : le vote a commencé.');
        }
        q('DELETE FROM poll_submissions WHERE poll_id = ? AND profile_id = ?', [$id, $me['profile_id']]);
    });
    json_response(poll_view($id, $me));
}

/** POST /polls/{id}/start — l'auteur ou l'admin lance le vote sans attendre tout le monde. */
function api_poll_start(string $id): never
{
    $me = require_member();
    transaction(function () use ($id, $me) {
        $poll = load_poll($id, $me, true);
        if ($poll['created_by'] !== $me['profile_id'] && !$me['is_admin']) {
            fail(403, 'not_allowed', 'Seul l\'auteur du vote ou l\'administrateur peut lancer le vote plus tôt.');
        }
        if (poll_phase($poll) !== 'propose') {
            fail(409, 'not_proposing', 'Le vote a déjà commencé.');
        }
        if ((int) q('SELECT count(*) FROM poll_submissions WHERE poll_id = ?', [$id])->fetchColumn() < 2) {
            fail(409, 'not_enough', 'Il faut au moins deux personnes prêtes pour lancer le vote.');
        }
        start_voting($poll);
    });
    json_response(poll_view($id, $me));
}

/** POST /polls/{id}/cancel — l'auteur ou l'admin annule un vote en cours (propositions ou vote) : il disparaît, sans résultat. */
function api_poll_cancel(string $id): never
{
    $me = require_member();
    transaction(function () use ($id, $me) {
        $poll = load_poll($id, $me, true);
        if ($poll['created_by'] !== $me['profile_id'] && !$me['is_admin']) {
            fail(403, 'not_allowed', 'Seul l\'auteur du vote ou l\'administrateur peut l\'annuler.');
        }
        if (poll_phase($poll) === 'closed') {
            fail(409, 'poll_closed', 'Ce vote est terminé : tu peux le supprimer de l\'historique.');
        }
        q('DELETE FROM polls WHERE id = ?', [$id]);
    });
    json_response(['cancelled' => true]);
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
        $phase = poll_phase($poll);
        if ($phase === 'closed') {
            fail(409, 'poll_closed', 'Ce vote est terminé, les réponses ne peuvent plus changer.');
        }
        if ($phase === 'propose') {
            fail(409, 'not_voting', 'Le vote n\'a pas encore commencé : on attend les propositions.');
        }
        $option = q('SELECT proposed_by FROM poll_options WHERE id = ? AND poll_id = ?', [$optionId, $id])->fetch();
        if (!$option) {
            fail(404, 'option', 'Cette proposition n\'existe pas.');
        }
        if (in_array($me['profile_id'], pg_array($option['proposed_by']), true)) {
            fail(403, 'own_option', 'Tu ne peux pas voter pour ta propre proposition.');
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
        $phase = poll_phase($poll);
        if ($phase === 'closed') {
            fail(409, 'poll_closed', 'Ce vote est déjà terminé.');
        }
        if ($phase === 'propose') {
            fail(409, 'not_voting', 'Le vote n\'a pas encore commencé.');
        }
        close_poll($poll, $me['profile_id']);
    });
    json_response(poll_view($id, $me));
}

/**
 * POST /polls/{id}/remind — { profileId } : envoie une notification 🔔 à un membre
 * qui n'a pas encore fait sa proposition (ou voté). Une relance par membre et
 * par vote toutes les REMIND_COOLDOWN_MINUTES minutes, quel que soit l'expéditeur.
 */
function api_poll_remind(string $id): never
{
    $me = require_member();
    $profileId = request_body()['profileId'] ?? null;
    if (!is_uuid($profileId)) {
        fail(422, 'profile', 'Membre invalide.');
    }
    $target = null;
    $subs = [];
    $poll = transaction(function () use ($id, $me, $profileId, &$target, &$subs) {
        $poll = load_poll($id, $me, true);
        $target = q('SELECT id, name FROM profiles WHERE id = ? AND family_id = ?', [$profileId, $me['family_id']])->fetch();
        if (!$target) {
            fail(404, 'profile', 'Membre introuvable.');
        }
        if ($target['id'] === $me['profile_id']) {
            fail(422, 'self', 'Tu ne peux pas te relancer toi-même.');
        }
        $member = array_values(array_filter(poll_state($poll)['members'], fn($m) => $m['id'] === $target['id']))[0];
        $phase = poll_phase($poll);
        $waiting = ($phase === 'propose' && !$member['ready']) || ($phase === 'vote' && !$member['complete']);
        if (!$waiting) {
            fail(409, 'not_waiting', $phase === 'closed' ? 'Ce vote est terminé.' : "{$target['name']} a déjà répondu.");
        }
        $recent = q(
            "SELECT 1 FROM poll_reminders WHERE poll_id = ? AND profile_id = ? AND sent_at > now() - make_interval(mins => ?)",
            [$id, $target['id'], REMIND_COOLDOWN_MINUTES]
        )->fetchColumn();
        if ($recent) {
            fail(429, 'too_soon', "{$target['name']} vient d'être relancé. Attends une minute avant de recommencer.");
        }
        $subs = q(
            'SELECT s.id, s.endpoint, s.p256dh, s.auth
               FROM push_subscriptions s JOIN devices d ON d.id = s.device_id
              WHERE d.profile_id = ? AND d.revoked_at IS NULL',
            [$target['id']]
        )->fetchAll();
        if (!$subs) {
            fail(409, 'no_notifications', "{$target['name']} n'a pas activé les notifications. Dis-le-lui de vive voix !");
        }
        q(
            'INSERT INTO poll_reminders (poll_id, profile_id, sent_by) VALUES (?, ?, ?)
             ON CONFLICT (poll_id, profile_id) DO UPDATE SET sent_at = now(), sent_by = EXCLUDED.sent_by',
            [$id, $target['id'], $me['profile_id']]
        );
        return $poll;
    });

    $waitingFor = $poll['voting_started_at'] === null ? 'ta proposition' : 'ton vote';
    $sent = push_to_subscriptions($subs, [
        'title' => "🔔 {$me['name']} t'attend !",
        'body'  => "On attend {$waitingFor} pour « {$poll['question']} ». Ne traîne pas trop !",
        'url'   => '#/vote/' . $poll['id'],
        'tag'   => 'remind-' . $poll['id'],
    ]);
    if (!$sent) {
        q('DELETE FROM poll_reminders WHERE poll_id = ? AND profile_id = ?', [$id, $target['id']]); // on pourra réessayer
        fail(502, 'push_failed', "La notification n'a pas pu être envoyée à {$target['name']}.");
    }
    json_response(poll_view($id, $me) + ['reminded' => $target['name']]);
}

/** POST /polls/{id}/delete — retire un vote terminé de l'historique (auteur ou admin). */
function api_poll_delete(string $id): never
{
    $me = require_member();
    transaction(function () use ($id, $me) {
        $poll = load_poll($id, $me, true);
        if ($poll['created_by'] !== $me['profile_id'] && !$me['is_admin']) {
            fail(403, 'not_allowed', 'Seul l\'auteur du vote ou l\'administrateur peut le supprimer.');
        }
        if ($poll['closed_at'] === null) {
            fail(409, 'poll_open', 'Ce vote est en cours : annule-le ou clôture-le d\'abord.');
        }
        q('DELETE FROM polls WHERE id = ?', [$id]);
    });
    json_response(['deleted' => true]);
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

/** Tableau PostgreSQL de textes ({Film,"Jeu de société"}) → tableau PHP. */
function pg_array_text(?string $value): array
{
    if ($value === null || $value === '{}') {
        return [];
    }
    preg_match_all('/"((?:[^"\\\\]|\\\\.)*)"|([^,{}]+)/u', $value, $matches, PREG_SET_ORDER);
    return array_map(fn($m) => isset($m[2]) && $m[2] !== '' ? $m[2] : stripcslashes($m[1]), $matches);
}
