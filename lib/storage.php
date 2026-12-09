<?php
declare(strict_types=1);

/*
 * Stockage des sondages : un fichier JSON par sondage dans data/polls/.
 * Les écritures sont protégées par un verrou (flock) pour éviter
 * de perdre des votes quand plusieurs personnes votent en même temps.
 */

const DATA_DIR = __DIR__ . '/../data/polls';
const MAX_OPTIONS = 10;
const MIN_OPTIONS = 2;

function poll_path(string $id): string
{
    if (!preg_match('/^[a-f0-9]{10}$/', $id)) {
        throw new InvalidArgumentException('Identifiant de sondage invalide.');
    }
    return DATA_DIR . '/' . $id . '.json';
}

function poll_load(string $id): ?array
{
    $path = poll_path($id);
    if (!is_file($path)) {
        return null;
    }
    $fh = fopen($path, 'rb');
    flock($fh, LOCK_SH);
    $json = stream_get_contents($fh);
    flock($fh, LOCK_UN);
    fclose($fh);
    $poll = json_decode((string) $json, true);
    return is_array($poll) ? $poll : null;
}

/**
 * Lit, modifie (via $fn) et réécrit un sondage sous verrou exclusif.
 * $fn reçoit le sondage et doit renvoyer le sondage modifié.
 */
function poll_update(string $id, callable $fn): array
{
    $path = poll_path($id);
    if (!is_file($path)) {
        throw new RuntimeException('Sondage introuvable.');
    }
    $fh = fopen($path, 'r+b');
    flock($fh, LOCK_EX);
    try {
        $poll = json_decode((string) stream_get_contents($fh), true);
        $poll = $fn($poll);
        ftruncate($fh, 0);
        rewind($fh);
        fwrite($fh, json_encode($poll, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
        fflush($fh);
    } finally {
        flock($fh, LOCK_UN);
        fclose($fh);
    }
    return $poll;
}

function poll_create(string $question, array $options): array
{
    if (!is_dir(DATA_DIR)) {
        mkdir(DATA_DIR, 0775, true);
    }
    do {
        $id = bin2hex(random_bytes(5));
    } while (is_file(poll_path($id)));

    $poll = [
        'id'         => $id,
        'question'   => $question,
        'options'    => array_map(fn($label) => ['label' => $label, 'votes' => 0], array_values($options)),
        'closed'     => false,
        'created_at' => date('c'),
        'admin_hash' => '',
        'voters'     => [],
    ];
    $adminKey = bin2hex(random_bytes(16));
    $poll['admin_hash'] = hash('sha256', $adminKey);

    file_put_contents(poll_path($id), json_encode($poll, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX);

    return ['poll' => $poll, 'admin_key' => $adminKey];
}

/** Tous les sondages, du plus récent au plus ancien. */
function poll_list(): array
{
    $polls = [];
    foreach (glob(DATA_DIR . '/*.json') ?: [] as $file) {
        $poll = json_decode((string) file_get_contents($file), true);
        if (is_array($poll)) {
            $polls[] = $poll;
        }
    }
    usort($polls, fn($a, $b) => strcmp($b['created_at'], $a['created_at']));
    return $polls;
}

function poll_total(array $poll): int
{
    return array_sum(array_column($poll['options'], 'votes'));
}

/** Version du sondage sans les données privées (votants, clé admin). */
function poll_public(array $poll): array
{
    return [
        'id'         => $poll['id'],
        'question'   => $poll['question'],
        'options'    => $poll['options'],
        'closed'     => $poll['closed'],
        'created_at' => $poll['created_at'],
        'total'      => poll_total($poll),
    ];
}

function is_admin(array $poll, string $key): bool
{
    return $key !== '' && hash_equals($poll['admin_hash'], hash('sha256', $key));
}

/**
 * Identifiant anonyme du navigateur (cookie), utilisé pour n'autoriser
 * qu'un vote par navigateur. Seule son empreinte est enregistrée.
 */
function voter_hash(): string
{
    $id = $_COOKIE['voter_id'] ?? '';
    if (!preg_match('/^[a-f0-9]{32}$/', $id)) {
        $id = bin2hex(random_bytes(16));
        setcookie('voter_id', $id, [
            'expires'  => time() + 365 * 24 * 3600,
            'path'     => '/',
            'httponly' => true,
            'samesite' => 'Lax',
            'secure'   => !empty($_SERVER['HTTPS']),
        ]);
        $_COOKIE['voter_id'] = $id;
    }
    return hash('sha256', $id);
}

function e(string $text): string
{
    return htmlspecialchars($text, ENT_QUOTES, 'UTF-8');
}
