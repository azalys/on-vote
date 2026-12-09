# On vote

Petite application de sondages en PHP, HTML et JavaScript, sans framework ni base de données.

## Fonctionnalités

- Créer un sondage (une question, 2 à 10 choix)
- Partager le lien et voter (un vote par navigateur, anonyme)
- Résultats mis à jour en direct (toutes les 3 secondes)
- Lien d'administration pour clore un sondage

## Lancer en local

Il faut PHP 8.1 ou plus récent (`php -v`). Sur Mac : `brew install php`.

```bash
php -S localhost:8000
```

Puis ouvrir http://localhost:8000

## Structure

```
index.php         Liste des sondages
create.php        Formulaire de création
poll.php          Page d'un sondage (vote + résultats)
api.php           API JSON (lecture, vote, clôture)
lib/storage.php   Lecture/écriture des sondages (fichiers JSON verrouillés)
lib/layout.php    En-tête et pied de page HTML
assets/           CSS et JavaScript
data/polls/       Un fichier JSON par sondage (non versionné)
```

## Limites connues

- « Un vote par navigateur » repose sur un cookie : vider ses cookies ou changer de navigateur permet de revoter. Pour un vrai contrôle, il faudrait des comptes utilisateurs.
- Le stockage en fichiers JSON convient à un usage modeste. Pour beaucoup de sondages ou de votants, passer à SQLite ou MySQL.
- Avec Apache, `data/.htaccess` bloque l'accès direct aux données. Avec Nginx, ajouter une règle équivalente (`location /data { deny all; }`).
