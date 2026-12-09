#!/usr/bin/env bash
# Déploie la dernière version de GitHub sur le serveur, depuis ton ordinateur :
#   1. vérifie que ton travail local est bien poussé sur GitHub ;
#   2. se connecte en SSH au serveur ;
#   3. y fait un « git pull » puis applique les migrations de la base.
#
# Usage : bash bin/deploy.sh
# Réglages : fichier deploy.env à la racine (voir deploy.env.example).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -f deploy.env ]; then
  # shellcheck disable=SC1091
  source deploy.env
fi

: "${DEPLOY_HOST:?Renseigne DEPLOY_HOST dans deploy.env (ex. moncompte@ssh-moncompte.alwaysdata.net)}"
DEPLOY_PATH="${DEPLOY_PATH:-onvote}"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
DEPLOY_PHP="${DEPLOY_PHP:-php}"

echo "→ Vérification du dépôt local"
if [ -n "$(git status --porcelain)" ]; then
  echo "  ⚠ Tu as des modifications non enregistrées (commit). Elles ne seront PAS déployées."
fi
git fetch --quiet origin "$DEPLOY_BRANCH"
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse "origin/$DEPLOY_BRANCH")
if [ "$LOCAL" != "$REMOTE" ]; then
  echo "  ⚠ Ta version locale ($(git rev-parse --short HEAD)) diffère de GitHub ($(git rev-parse --short "origin/$DEPLOY_BRANCH"))."
  echo "    Le serveur recevra la version de GitHub. Pense à « git push » si besoin."
fi

echo "→ Déploiement de $DEPLOY_BRANCH sur $DEPLOY_HOST:$DEPLOY_PATH"
# Le script distant s'arrête à la première erreur. « --ff-only » refuse de
# fusionner si des fichiers ont été modifiés à la main sur le serveur.
ssh "$DEPLOY_HOST" bash -s -- "$DEPLOY_PATH" "$DEPLOY_BRANCH" "$DEPLOY_PHP" <<'REMOTE'
set -euo pipefail
cd "$1"
if [ ! -d .git ]; then
  echo "  ✗ $1 n'est pas un dépôt git : fais d'abord l'installation initiale (README, section Déploiement)." >&2
  exit 1
fi
if [ ! -f .env ]; then
  echo "  ✗ Fichier .env absent dans $1 : crée-le avant de déployer." >&2
  exit 1
fi
BEFORE=$(git rev-parse --short HEAD)
git pull --ff-only origin "$2"
AFTER=$(git rev-parse --short HEAD)
"$3" bin/migrate.php
if [ "$BEFORE" = "$AFTER" ]; then
  echo "  ✓ Déjà à jour ($AFTER)."
else
  echo "  ✓ Mis à jour : $BEFORE → $AFTER"
  git log --oneline "$BEFORE..$AFTER"
fi
REMOTE

echo "✓ Déploiement terminé."
