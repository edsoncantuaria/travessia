#!/bin/sh
set -e

# Demo: o banco e montado a partir da fixture que o repositorio ja tem
# (fixtures/mercearia-horizonte.accdb), pelo mesmo caminho do CLI: extract + load.
DB_FILE="${TRAVESSIA_DB_FILE:-/data/travessia.sqlite}"
export DATABASE_URL="file:$DB_FILE"
export PORT="${PORT:-3000}"
FIXTURE="${TRAVESSIA_FIXTURE:-fixtures/mercearia-horizonte.accdb}"
mkdir -p "$(dirname "$DB_FILE")"

# Segredo de sessao aleatorio na primeira subida, persistido no volume; nunca vai para o git
if [ -z "${SESSION_SECRET:-}" ]; then
    SECRET_FILE="${DEMO_KEY_FILE:-/data/session_secret.txt}"
    if [ ! -f "$SECRET_FILE" ]; then
        umask 077
        head -c 32 /dev/urandom | base64 > "$SECRET_FILE"
    fi
    SESSION_SECRET="$(cat "$SECRET_FILE")"
    export SESSION_SECRET
fi

build_demo_db() {
    echo "[demo] montando o banco da demo a partir de $FIXTURE"
    rm -f "$DB_FILE" "$DB_FILE-journal" "$DB_FILE-wal" "$DB_FILE-shm"
    rm -rf /data/extract
    node docker/apply-schema.mjs "$DB_FILE" docker/schema.sql
    node dist/cli.js extract "$FIXTURE" --out /data/extract
    node dist/cli.js load /data/extract --actor demo
}

if [ ! -s "$DB_FILE" ] || [ "${TRAVESSIA_RESET_DB:-0}" = "1" ]; then
    build_demo_db
fi

rm -f /tmp/demo-reset /tmp/node.pid

shutdown() {
    if [ -n "${NODE_PID:-}" ]; then
        kill -TERM "$NODE_PID" 2>/dev/null || true
    fi
    exit 0
}
trap shutdown TERM INT

# Reset periodico da demo: para o servidor, recria o banco com a fixture e sobe de novo.
# O container continua de pe. DEMO_RESET_HOURS controla o intervalo (padrao 6h, aceita
# fracao p/ teste); 0 desliga o laco.
HOURS="${DEMO_RESET_HOURS:-6}"
case "$HOURS" in ''|*[!0-9.]*) HOURS=6 ;; esac
if awk -v h="$HOURS" 'BEGIN{exit !(h+0 > 0)}'; then
    (
        while true; do
            sleep "$(awk -v h="$HOURS" 'BEGIN{s=h*3600; printf "%d", (s<10 ? 10 : s)}')"
            echo "[demo-reset] $(date -u '+%Y-%m-%dT%H:%M:%SZ') recriando o banco de demonstracao"
            touch /tmp/demo-reset
            PID="$(cat /tmp/node.pid 2>/dev/null || true)"
            kill -TERM "$PID" 2>/dev/null || true
        done
    ) &
fi

# Supervisor: o node e reiniciado aqui dentro, o container segue de pe
while true; do
    if [ -f /tmp/demo-reset ]; then
        rm -f /tmp/demo-reset
        build_demo_db || echo "[demo-reset] falhou; subindo com o banco atual"
    fi
    node dist/main.js &
    NODE_PID=$!
    echo "$NODE_PID" > /tmp/node.pid
    set +e
    wait "$NODE_PID"
    set -e
    echo "[demo] servidor saiu; subindo novamente em 1s"
    sleep 1
done
