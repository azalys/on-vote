<?php
declare(strict_types=1);

/*
 * Applique les migrations SQL de migrations/ qui ne l'ont pas encore été.
 * Usage : php bin/migrate.php
 */

require dirname(__DIR__) . '/src/bootstrap.php';

$pdo = db();
$pdo->exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
$done = $pdo->query('SELECT name FROM schema_migrations')->fetchAll(PDO::FETCH_COLUMN);

$files = glob(dirname(__DIR__) . '/migrations/*.sql');
sort($files);
$applied = 0;
foreach ($files as $file) {
    $name = basename($file);
    if (in_array($name, $done, true)) {
        continue;
    }
    echo "→ $name\n";
    $pdo->beginTransaction();
    try {
        $pdo->exec((string) file_get_contents($file));
        $pdo->prepare('INSERT INTO schema_migrations (name) VALUES (?)')->execute([$name]);
        $pdo->commit();
        $applied++;
    } catch (Throwable $e) {
        $pdo->rollBack();
        fwrite(STDERR, "Échec de $name : " . $e->getMessage() . "\n");
        exit(1);
    }
}
echo $applied ? "$applied migration(s) appliquée(s).\n" : "Base déjà à jour.\n";
