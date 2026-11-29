#!/usr/bin/env bash
set -euo pipefail
umask 077
scratch="$(mktemp -d)"
suite="${1:-public}"
[[ "$suite" == public || "$suite" == private ]]
artifacts="$PWD/artifacts/pkg05-$suite"
mkdir -p "$artifacts"
export KM_SMOKE_MARKER="$scratch/admission"
printf '%s\n' 'knowledge-manager:disposable-smoke:v1' >"$KM_SMOKE_MARKER"
chmod 444 "$KM_SMOKE_MARKER"
cat >"$scratch/overlay.yaml" <<'YAML'
services:
  api:
    environment:
      KM_SYNTHETIC_CONNECTOR_FIXTURES: "1"
      KM_EXECUTION_CLASS: disposable-smoke
    volumes:
      - type: bind
        source: ${KM_SMOKE_MARKER:?}
        target: /run/km-smoke/connector-fixtures
        read_only: true
  worker:
    environment:
      KM_SYNTHETIC_CONNECTOR_FIXTURES: "1"
      KM_EXECUTION_CLASS: disposable-smoke
    volumes:
      - type: bind
        source: ${KM_SMOKE_MARKER:?}
        target: /run/km-smoke/connector-fixtures
        read_only: true
YAML
export COMPOSE_FILE="$PWD/compose.yaml:$scratch/overlay.yaml"
if [[ -n "${KM_BUILD_CA:-}" ]]; then
  export COMPOSE_FILE="$COMPOSE_FILE:$PWD/infra/compose.proxy.yaml"
fi
project() {
  export COMPOSE_PROJECT_NAME="kmpublic${GITHUB_RUN_ID:-local}-$1"
  export KM_ENV_FILE="$scratch/$1.env" KM_WEB_PORT="$2"
  export KM_BASE_URL="http://127.0.0.1:$2"
}
cleanup() {
  local status=$?
  trap - EXIT
  for entry in shared:3214 dedicated:3215; do
    project "${entry%:*}" "${entry#*:}"
    if [[ -f "$KM_ENV_FILE" ]]; then docker compose --env-file "$KM_ENV_FILE" down -v >/dev/null 2>&1 || true; fi
  done
  rm -rf -- "$scratch"
  exit "$status"
}
trap cleanup EXIT
if [[ "$suite" == private ]]; then
  if [[ "${KM_PRIVATE_ZERO_COST:-}" != confirmed || -z "${KM_PRIVATE_REPO:-}" ||
        -z "${KM_PRIVATE_CONTROL:-}" || -z "${KM_PRIVATE_ROTATED:-}" ||
        -z "${KM_PRIVATE_READER:-}" || -z "${KM_PRIVATE_DENIED:-}" ||
        -z "${KM_PRIVATE_HOOK_ID:-}" || -z "${KM_PRIVATE_WEBHOOK_SECRET:-}" ]]; then
    node scripts/homologation/private-github.mjs "$scratch/identity" "$artifacts/results.json"
    exit 1
  fi
  project shared 3214
  export KM_DEPLOYMENT_MODE=shared
  make setup
  node scripts/identity-integration.mjs primary "$scratch/identity"
  node scripts/homologation/private-github.mjs "$scratch/identity" "$artifacts/results.json"
  exit
fi
for url in \
  "https://api.github.com/repos/giovanimarin/knowledge-manager" \
  "https://raw.githubusercontent.com/giovanimarin/knowledge-manager/44386aca6a6f0e89ee1b1cfe503a4204343e3277/www/index.html" \
  "https://cdn.jsdelivr.net/gh/giovanimarin/knowledge-manager@44386aca6a6f0e89ee1b1cfe503a4204343e3277/rest/start.json"; do
  curl --proto '=https' --max-time 15 -sS -o /dev/null -w '%{http_code} %{url_effective}\n' "$url" || true
done >"$artifacts/https.txt"
cat "$artifacts/https.txt"
project shared 3214
export KM_DEPLOYMENT_MODE=shared KM_SHARED_URL="$KM_BASE_URL"
make setup
node scripts/identity-integration.mjs primary "$scratch/identity"
status=0
node scripts/homologation/public.mjs shared "$scratch/identity" "$artifacts/results.json" || status=$?
project dedicated 3215
export KM_DEPLOYMENT_MODE=dedicated
make setup
node scripts/identity-integration.mjs dedicated "$scratch/identity"
node scripts/homologation/public.mjs dedicated "$scratch/identity" "$artifacts/results.json"
exit "$status"
