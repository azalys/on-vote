<?php
declare(strict_types=1);

/*
 * Réserve d'idées partagée par la famille.
 */

/** GET /ideas */
function api_ideas_list(): never
{
    $me = require_member();
    $rows = q(
        'SELECT i.id, i.title, i.category, i.url, i.created_at, i.created_by, p.name AS author
           FROM ideas i JOIN profiles p ON p.id = i.created_by
          WHERE i.family_id = ?
       ORDER BY i.created_at DESC',
        [$me['family_id']]
    )->fetchAll();
    json_response(['ideas' => array_map(fn($r) => [
        'id'        => $r['id'],
        'title'     => $r['title'],
        'category'  => $r['category'],
        'url'       => $r['url'],
        'author'    => $r['author'],
        'createdAt' => $r['created_at'],
        'canDelete' => $r['created_by'] === $me['profile_id'] || (bool) $me['is_admin'],
    ], $rows)]);
}

/** POST /ideas */
function api_ideas_create(): never
{
    $me = require_member();
    $title = input_string('title', 80);
    $category = input_string('category', 40);
    if (!in_array($category, IDEA_CATEGORIES, true)) {
        fail(422, 'category', 'Catégorie inconnue.');
    }
    $url = input_url('url');
    $id = q(
        'INSERT INTO ideas (family_id, title, category, url, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id',
        [$me['family_id'], $title, $category, $url, $me['profile_id']]
    )->fetchColumn();
    json_response(['id' => $id], 201);
}

/** POST /ideas/{id}/delete — par son auteur ou l'administrateur. */
function api_ideas_delete(string $id): never
{
    $me = require_member();
    if (!is_uuid($id)) {
        fail(404, 'idea', 'Idée introuvable.');
    }
    $idea = q('SELECT created_by FROM ideas WHERE id = ? AND family_id = ?', [$id, $me['family_id']])->fetch();
    if (!$idea) {
        fail(404, 'idea', 'Idée introuvable.');
    }
    if ($idea['created_by'] !== $me['profile_id'] && !$me['is_admin']) {
        fail(403, 'not_allowed', 'Seul l\'auteur de l\'idée ou l\'administrateur peut la supprimer.');
    }
    q('DELETE FROM ideas WHERE id = ?', [$id]);
    json_response(['deleted' => true]);
}
