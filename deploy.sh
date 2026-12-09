#!/usr/bin/env bash
# Met le site en ligne depuis ton ordinateur :  ./deploy.sh
#
# Envoie la version enregistrée (dernier commit) au serveur par SSH,
# garde le .env du serveur, applique les migrations, puis remplace l'ancienne
# version d'un coup. Si quelque chose échoue, l'ancienne version reste en ligne.
#
# Rien à installer sur le serveur : il faut seulement l'accès SSH.
# La première fois, le script te demande l'adresse SSH et la retient (deploy.env).
set -euo pipefail
cd "$(dirname "$0")"

# --- Réglages (demandés une seule fois) --------------------------------------
if [ -f deploy.env ]; then
  # shellcheck disable=SC1091
  source deploy.env
fi
if [ -z "${DEPLOY_HOST:-}" ]; then
  echo "Première utilisation : il me faut l'adresse SSH du serveur."
  echo "Sur alwaysdata, elle est dans Accès distant → SSH, de la forme :"
  echo "  moncompte@ssh-moncompte.alwaysdata.net"
  read -r -p "Adresse SSH : " DEPLOY_HOST
  read -r -p "Dossier du site sur le serveur [onvote] : " DEPLOY_PATH
  DEPLOY_PATH="${DEPLOY_PATH:-onvote}"
  printf 'DEPLOY_HOST=%q\nDEPLOY_PATH=%q\nDEPLOY_PHP=php\n' "$DEPLOY_HOST" "$DEPLOY_PATH" > deploy.env
  echo "✓ Réglages enregistrés dans deploy.env (modifiable à la main)."
fi
DEPLOY_PATH="${DEPLOY_PATH:-onvote}"
DEPLOY_PHP="${DEPLOY_PHP:-php}"

# --- Vérifications locales ----------------------------------------------------
if [ -n "$(git status --porcelain)" ]; then
  echo "⚠ Tu as des modifications non enregistrées : seul le dernier commit sera envoyé."
  git status --short
  read -r -p "Continuer quand même ? [o/N] " ok
  case "$ok" in o|O|oui|y|Y) ;; *) echo "Annulé."; exit 1 ;; esac
fi
VERSION=$(git rev-parse --short HEAD)

# --- Script exécuté sur le serveur -------------------------------------------
REMOTE_SCRIPT='
set -euo pipefail
cd ~
DIR=$1; PHP=$2; VERSION=$3
NEW="$DIR.nouveau"; OLD="$DIR.ancien"
if [ ! -f "$DIR/.env" ]; then
  echo "✗ Le fichier $DIR/.env est absent sur le serveur : crée-le, puis relance." >&2
  cat > /dev/null; exit 1
fi
rm -rf "$NEW"; mkdir -p "$NEW"
tar -x -C "$NEW"
cp -p "$DIR/.env" "$NEW/.env"
echo "$VERSION" > "$NEW/VERSION"
echo "→ Migrations de la base"
(cd "$NEW" && "$PHP" bin/migrate.php)
rm -rf "$OLD"
mv "$DIR" "$OLD"
mv "$NEW" "$DIR"
rm -rf "$OLD"
echo "✓ Version $VERSION en ligne."
'
printf -v REMOTE_CMD 'bash -c %q deploy %q %q %q' "$REMOTE_SCRIPT" "$DEPLOY_PATH" "$DEPLOY_PHP" "$VERSION"

SSH_OPTS=(-o StrictHostKeyChecking=accept-new)
if [ -n "${DEPLOY_MOT_DE_PASSE:-}" ]; then
  # Mot de passe fourni dans deploy.env : SSH le lit via un petit programme
  # « askpass » qui le prend dans une variable d'environnement (jamais écrit
  # dans un fichier temporaire ni visible dans la liste des processus).
  chmod 600 deploy.env
  ASKPASS=$(mktemp)
  trap 'rm -f "$ASKPASS"' EXIT
  printf '#!/bin/sh\nprintf "%%s\\n" "$DEPLOY_MOT_DE_PASSE"\n' > "$ASKPASS"
  chmod 700 "$ASKPASS"
  export DEPLOY_MOT_DE_PASSE SSH_ASKPASS="$ASKPASS" SSH_ASKPASS_REQUIRE=force DISPLAY="${DISPLAY:-:0}"
  SSH_OPTS+=(-o PreferredAuthentications=password,keyboard-interactive -o NumberOfPasswordPrompts=1)
fi

echo "→ Envoi de la version $VERSION vers $DEPLOY_HOST:$DEPLOY_PATH"
git archive --format=tar HEAD | ssh "${SSH_OPTS[@]}" "$DEPLOY_HOST" "$REMOTE_CMD"
