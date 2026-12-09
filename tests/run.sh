#!/usr/bin/env bash
# Lance le test de bout en bout sur une base de test VIDÉE à chaque fois.
# Usage : TEST_DATABASE_URL=postgres://… bash tests/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."

: "${TEST_DATABASE_URL:=postgres://onvote:onvote@127.0.0.1:5432/onvote_test}"
PORT="${PORT:-8101}"
LOG="${TMPDIR:-/tmp}/onvote-test-server.log"

case "$TEST_DATABASE_URL" in
  *test*) ;;
  *) echo "Par sécurité, le nom de la base de test doit contenir « test »." >&2; exit 1 ;;
esac

echo "→ Remise à zéro de la base de test"
PGOPTIONS='-c client_min_messages=warning' psql "$TEST_DATABASE_URL" -q -v ON_ERROR_STOP=1 -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
DATABASE_URL="$TEST_DATABASE_URL" php bin/migrate.php

echo "→ Démarrage du serveur sur le port $PORT (journal : $LOG)"
DATABASE_URL="$TEST_DATABASE_URL" APP_URL="http://127.0.0.1:$PORT" APP_ENV=development \
  php -S "127.0.0.1:$PORT" -t public >"$LOG" 2>&1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true' EXIT
sleep 1

BASE_URL="http://127.0.0.1:$PORT" DATABASE_URL="$TEST_DATABASE_URL" node tests/e2e.mjs
