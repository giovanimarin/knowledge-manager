#!/usr/bin/env bash
# Proves what the operator does on the screen. It creates an installation and
# leaves it there, so it runs only in CI, where the whole machine is discarded.
#   bash scripts/interface-smoke.sh TEST "SCREEN TEST"
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ "${CI:-}" == true ]] || { echo 'Este ensaio roda somente no CI.' >&2; exit 1; }

scratch="$(mktemp -d)"
export COMPOSE_PROJECT_NAME=km-interface KM_DEPLOYMENT_MODE=shared
export KM_ENV_FILE="$scratch/environment" KM_AI_DIR="$scratch/state"
export KM_SCANNER=off KM_SCAN_DIR="$scratch/scan" KM_CLAMD_SOCKET=/km-scan/clamd.sock
export KM_ACCESS_DEFAULT_ORG=''
export KM_WEB_PORT=3114 KM_BASE_URL=http://127.0.0.1:3114
export KM_OLLAMA_URL=http://127.0.0.1:3115
export KM_AI_MODELS=primeiro:1b,segundo:1b,reprovado:1b,ausente:1b
export KM_FIXTURE="$scratch/fixture.json"
trap 'bash scripts/local.sh logs --tail 40 api worker' ERR

node scripts/fake-ollama.mjs 3115 >/dev/null 2>&1 &
mkdir "$KM_SCAN_DIR"
node scripts/fake-scanner.mjs "$KM_SCAN_DIR/clamd.sock" >/dev/null 2>&1 &
make setup
password="$(node -p 'require("node:crypto").randomBytes(18).toString("hex")')"
people=()
for name in Operadora Primeira Segunda; do
  email="${name,,}@example.invalid"
  created="$(printf '%s\n' "$password" |
    bash scripts/local.sh bootstrap "$name" "$email" "$name" --workspace)"
  people+=("$(node -p 'JSON.stringify({ ...JSON.parse(process.argv[1]), email: process.argv[2], password: process.argv[3] })' \
    "$created" "$email" "$password")")
done
KM_PLATFORM_OPERATORS="$(node -p 'const p = JSON.parse(process.argv[1]); p.tenant + "/" + p.member' "${people[0]}")"
export KM_PLATFORM_OPERATORS
make start >/dev/null
node scripts/interface-fixture.mjs "${people[@]}"
node "scripts/$1-integration.mjs"
pnpm exec playwright test tests/interface.spec.ts -g "$2"
