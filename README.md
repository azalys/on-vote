# On vote ?

Webapp privée pour les familles : choisir ensemble un film, un jeu de société, une sortie…
Une même installation accueille plusieurs familles ; chacune ne voit que ses propres données.
Chaque membre donne son avis sur chaque proposition : **😍 Carrément**, **👍 Ça me va** ou **🌙 Pas ce soir**.

- **Technique** : PHP 8.1+ (sans framework), HTML, JavaScript (sans framework), PostgreSQL 13+.
- **Aucune dépendance PHP ou JS à installer** pour faire tourner l'application. La seule bibliothèque tierce, le générateur de QR code (MIT), est incluse dans `public/vendor/`.
- Node.js et Playwright ne servent qu'aux tests automatisés.

## Fonctionnalités

| | |
|---|---|
| **Accueil** | Vote en cours, qui a répondu (sans voir ses choix), bouton « Lancer un vote », derniers résultats |
| **Nouveau vote** | Une question et au moins deux propositions, saisies ou piochées dans la réserve |
| **Vote** | Trois gros boutons par proposition. Les réponses restent modifiables jusqu'à la clôture. Tout le monde peut ajouter une idée pendant le vote ; ceux qui avaient fini ne retrouvent que la nouveauté |
| **Résultat** | Clôture automatique quand tous les membres de la famille ont tout évalué. L'auteur du vote ou l'admin peut clôturer plus tôt (au moins un bulletin complet) : seuls les bulletins complets sont comptés, et leur nombre est affiché |
| **Classement** | Le moins de « Pas ce soir », puis le plus de « Carrément ». En cas d'égalité en tête, un tirage au sort est fait **par le serveur**, enregistré une fois pour toutes |
| **Réserve** | Idées partagées : titre, catégorie, lien facultatif |
| **Historique** | Tous les votes terminés |
| **Réglages** | Installation sur l'écran d'accueil, code de transfert vers l'app installée. Pour l'admin : appareils, QR codes, révocation, code de récupération |

Un seul vote peut être ouvert à la fois.

## Association des téléphones (sans compte ni e-mail)

1. **Création** : depuis l'accueil, un adulte crée l'espace de sa famille. Il choisit le nombre d'adultes (1 à 6) et d'enfants (0 à 10), soit 2 à 12 membres, saisit les prénoms et coche le sien. L'administrateur peut ajouter un membre plus tard dans les Réglages. Son téléphone devient administrateur. Un **code de récupération** s'affiche une seule fois : il faut le garder hors du téléphone.
2. **Invitations** : dans *Réglages → Appareils de la famille*, l'admin génère un QR code par profil. Un bouton « Copier le lien » (et « Partager ») permet de l'envoyer à distance.
3. **Rejoindre** : la personne scanne le QR avec l'appareil photo. La page affiche son prénom et un bouton « Rejoindre la famille ».
4. Ensuite, ce **navigateur** reste associé au profil grâce à un cookie. Effacer les données du navigateur, utiliser la navigation privée ou un autre navigateur oblige à refaire l'association.

Règles appliquées par le serveur :

- Invitation **confidentielle, à usage unique, valable 15 minutes et liée à un profil**. Le jeton (256 bits) est généré par le serveur, et seule son empreinte SHA-256 est stockée. Il est consommé dans une transaction (`SELECT … FOR UPDATE`) : deux appareils simultanés → un seul gagne. Régénérer une invitation invalide l'ancienne.
- **Au plus un appareil actif par profil**, donc autant d'appareils que de membres. C'est garanti par un index unique partiel en base. Pour changer un téléphone : l'admin révoque l'ancien puis génère une nouvelle invitation.
- **La révocation est immédiate** : chaque requête vérifie la session, donc un onglet resté ouvert est bloqué dès son rafraîchissement suivant.
- **Code de récupération** (100 bits) : il remplace le téléphone admin, déconnecte l'ancien et fonctionne une seule fois. Un nouveau code est alors affiché. Seule son empreinte est stockée.
- **Session** : cookie `HttpOnly`, `SameSite=Lax`, et `Secure` en production. Seule l'empreinte du jeton est en base.
- **Isolement des familles** : chaque route de l'API ne lit et n'écrit que dans la famille de la session. Une famille ne peut ni voir ni modifier les votes, idées, membres ou appareils d'une autre (vérifié par les tests).
- Chaque route de l'API vérifie la session, l'appartenance à la famille et les droits. Le profil qui vote vient **toujours** de la session : impossible de voter au nom d'un autre. Un lien de vote seul ne donne aucun accès.
- **Avant la clôture, le serveur ne renvoie à chacun que ses propres réponses**, et seulement le nombre de réponses des autres. Les totaux n'existent qu'après la clôture.
- Protection CSRF : en-tête `X-OnVote` obligatoire sur les écritures, et vérification de l'origine.

## Synchronisation

Chaque écran se rafraîchit toutes les 5 secondes, et immédiatement quand on revient dans l'onglet. Une réponse en cours d'envoi et une saisie en cours (ajout d'idée…) ne sont jamais écrasées.

## Installation sur l'écran d'accueil

L'application est installable (manifeste et service worker) **en HTTPS uniquement**.

- **iPhone** : dans Safari, *Partager → Sur l'écran d'accueil*.
- **Android** : dans Chrome, *menu ⋮ → Installer l'application*. Un bouton « Installer » apparaît aussi dans Réglages quand Chrome le propose.

Sur iPhone, l'app ajoutée à l'écran d'accueil peut avoir des cookies séparés de Safari (cela dépend des versions d'iOS). Si l'app installée redemande de rejoindre la famille, **sans nouvelle invitation** :

1. Dans Safari (déjà associé) : *Réglages → Générer un code de transfert*. Le code est valable 10 minutes, une seule fois.
2. Dans l'app installée : *J'ai installé l'app : code de transfert*.

La session passe à l'app et Safari est déconnecté. Le profil a donc toujours un seul appareil actif.

---

## Démarrage en local (Mac)

### 1. Prérequis

```bash
brew install php postgresql@16
```

```bash
brew services start postgresql@16
```

```bash
export PATH="$(brew --prefix postgresql@16)/bin:$PATH"
```

Vérifie que PHP a le pilote PostgreSQL : `php -m | grep pdo_pgsql` doit afficher `pdo_pgsql`.

### 2. Base de données

```bash
psql postgres -c "CREATE ROLE onvote LOGIN PASSWORD 'onvote' CREATEDB;"
```

```bash
createdb -O onvote onvote && createdb -O onvote onvote_test
```

### 3. Configuration et migrations

```bash
cp .env.example .env
```

Dans `.env`, règle `DATABASE_URL=postgres://onvote:onvote@localhost:5432/onvote`, puis :

```bash
php bin/migrate.php
```

### 4. Lancer

```bash
php -S localhost:8000 -t public
```

Ouvre http://localhost:8000 sur l'ordinateur.

## Tester l'association avec de vrais téléphones (même Wi-Fi)

Les QR codes doivent pointer vers une adresse **joignable depuis les téléphones**, donc pas `localhost`.

1. Trouve l'adresse IP du Mac sur le Wi-Fi :

   ```bash
   ipconfig getifaddr en0
   ```

2. Dans `.env`, mets `APP_ENV=development` et `APP_URL=http://<IP>:8000` (par exemple `http://192.168.1.42:8000`).
3. Lance le serveur sur toutes les interfaces, avec plusieurs processus pour servir plusieurs téléphones en parallèle :

   ```bash
   PHP_CLI_SERVER_WORKERS=4 php -S 0.0.0.0:8000 -t public
   ```

4. Sur le premier téléphone, ouvre `http://<IP>:8000` et crée la famille. Ensuite *Réglages → Générer le QR code* et scanne-le avec l'appareil photo des autres téléphones.

macOS peut demander d'autoriser PHP à accepter les connexions entrantes : accepte. En `development`, le cookie n'est pas `Secure` pour fonctionner en HTTP. L'installation sur l'écran d'accueil demande HTTPS, donc elle n'est pas disponible dans ce mode.

**Pour tester aussi l'installation (HTTPS)** : passe par un tunnel HTTPS, par exemple [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) (`brew install cloudflared`, puis `cloudflared tunnel --url http://localhost:8000`). Mets l'adresse `https://…` affichée dans `APP_URL` et redémarre le serveur PHP.

## Tests automatisés

Le test de bout en bout ouvre plusieurs navigateurs indépendants : un contexte Playwright équivaut à un téléphone avec ses propres cookies.

```bash
npm install && npx playwright install chromium
```

```bash
npm run test:e2e
```

Il **vide la base de test** (`TEST_DATABASE_URL`, par défaut `postgres://onvote:onvote@127.0.0.1:5432/onvote_test`, dont le nom doit contenir « test ») et vérifie 36 points :

- création de la famille ;
- association de 3 profils par QR code ;
- refus d'un 5ᵉ appareil ;
- réutilisation, remplacement et expiration des invitations ;
- utilisation simultanée d'un même jeton ;
- révocation d'un onglet ouvert puis remplacement ;
- réserve, vote, ajout d'idée en cours de vote ;
- confidentialité des réponses (interface et API) ;
- clôture automatique, classement, tirage au sort commun ;
- clôture anticipée ;
- code de transfert, code de récupération ;
- deux familles sur la même installation : isolement complet des données ;
- ajout d'un membre ;
- CSRF ;
- absence d'erreur JavaScript.

## Déploiement en production (HTTPS)

### Option A — Serveur (VPS) avec Docker : HTTPS automatique

Il faut un nom de domaine dont l'enregistrement DNS pointe vers le serveur, avec les ports 80 et 443 ouverts.

```bash
git clone https://github.com/azalys/on-vote.git && cd on-vote
```

Crée un fichier `.env` à côté de `compose.yaml` :

```
DOMAIN=onvote.mondomaine.fr
POSTGRES_PASSWORD=un-long-mot-de-passe-aléatoire
FAMILY_SETUP_CODE=un-code-que-toi-seul-connais
```

```bash
docker compose up -d --build
```

Caddy obtient le certificat HTTPS tout seul. Les migrations s'appliquent à chaque démarrage. Les données sont dans le volume Docker `pgdata`.

**Mise à jour** : `git pull && docker compose up -d --build`.

**Sauvegarde** : `docker compose exec db pg_dump -U onvote onvote > sauvegarde.sql`.

### Option B — Hébergement PHP classique

Il faut PHP 8.1+ avec `pdo_pgsql`, une base PostgreSQL 13+ et le HTTPS.

1. Envoie le projet et fais pointer la **racine web sur `public/`**. Les dossiers `src/`, `migrations/` et `bin/` ne doivent pas être accessibles depuis le web.
2. Définis les variables d'environnement, ou crée un `.env` à la racine du projet (hors de `public/`) : `APP_ENV=production`, `APP_URL=https://…`, `DATABASE_URL=postgres://…` (ajoute `?sslmode=require` si l'hébergeur l'exige), `FAMILY_SETUP_CODE=…`.
3. Lance `php bin/migrate.php` une fois, puis après chaque mise à jour.

### Points importants en production

- `APP_URL` doit être l'adresse **https** publique : c'est elle qui est encodée dans les QR codes.
- Sans `FAMILY_SETUP_CODE`, **n'importe qui** connaissant l'adresse peut créer l'espace de sa famille. Si tu veux réserver le site à des familles choisies, définis ce code et donne-le-leur : il sera demandé à chaque création.

## Déployer une mise à jour (`bin/deploy.sh`)

Le script fait, depuis ton ordinateur : vérification que ton travail est poussé sur GitHub → connexion SSH au serveur → `git pull` → migrations de la base.

### Installation initiale sur le serveur (une seule fois)

Le dossier du serveur doit être un clone git du dépôt (et non des fichiers copiés à la main). Exemple pour alwaysdata, à adapter :

1. Active l'accès SSH dans le panneau (*Accès distant → SSH*) et note l'hôte, de la forme `ssh-moncompte.alwaysdata.net`.
2. Connecte-toi au serveur, puis crée une clé réservée au déploiement :

   ```bash
   ssh moncompte@ssh-moncompte.alwaysdata.net
   ```

   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/onvote_deploy -N "" -C onvote-deploy
   ```

   ```bash
   cat ~/.ssh/onvote_deploy.pub
   ```

3. Sur GitHub : dépôt → *Settings → Deploy keys → Add deploy key*. Colle la clé affichée et laisse « Allow write access » **décoché**.
4. Toujours sur le serveur, indique à SSH d'utiliser cette clé pour GitHub :

   ```bash
   printf 'Host github.com\n  IdentityFile ~/.ssh/onvote_deploy\n  IdentitiesOnly yes\n' >> ~/.ssh/config
   ```

5. Remplace le dossier copié à la main par un clone, en gardant ton `.env` :

   ```bash
   mv ~/onvote ~/onvote-ancien && git clone git@github.com:azalys/on-vote.git ~/onvote && cp ~/onvote-ancien/.env ~/onvote/.env
   ```

   ```bash
   cd ~/onvote && php bin/migrate.php
   ```

   La racine du site reste `onvote/public/`. Quand tout fonctionne, supprime `~/onvote-ancien`.

### Sur ton ordinateur (une seule fois)

```bash
cp deploy.env.example deploy.env
```

Dans `deploy.env`, renseigne `DEPLOY_HOST` (ex. `moncompte@ssh-moncompte.alwaysdata.net`) et `DEPLOY_PATH` (ex. `onvote`). Pour ne pas retaper le mot de passe SSH à chaque déploiement, ajoute ta clé publique sur le serveur : `ssh-copy-id moncompte@ssh-moncompte.alwaysdata.net`.

### Ensuite, à chaque mise à jour

```bash
git push && bash bin/deploy.sh
```

Le script refuse de continuer si le serveur n'est pas un clone git, s'il manque le `.env`, ou si des fichiers ont été modifiés à la main sur le serveur (`git pull --ff-only`).

## Structure

```
public/            racine web
  index.php        page unique (en-têtes de sécurité, CSP)
  api.php          API JSON : /api.php/<route>
  assets/          app.js (interface), app.css
  vendor/qrcode.js générateur de QR code (MIT, Kazuhiko Arase)
  manifest.json, sw.js, icons/   installation sur l'écran d'accueil
src/
  bootstrap.php    configuration, connexion PostgreSQL, jetons
  http.php         réponses, CSRF, cookie de session, contrôle d'accès
  family.php       création, invitations, récupération, transfert, appareils
  polls.php        votes, réponses, clôture, classement, tirage
  ideas.php        réserve d'idées
migrations/        schéma SQL versionné
bin/migrate.php    applique les migrations
bin/deploy.sh      déploiement : git pull + migrations sur le serveur (SSH)
tests/             test de bout en bout multi-navigateurs
Dockerfile, compose.yaml   déploiement
```
