#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

scratch="$(mktemp -d)"
export COMPOSE_PROJECT_NAME="km-control-$(basename "$scratch" | tr -cd 'a-z0-9')"
export KM_ENV_FILE="$scratch/environment"
export KM_DEPLOYMENT_MODE=shared
export KM_WEB_PORT="${KM_CONTROL_SMOKE_PORT:-3112}"
compose() { docker compose --env-file "$KM_ENV_FILE" "$@"; }
cleanup() {
  if [[ -f "$KM_ENV_FILE" ]]; then
    bash scripts/local.sh stop >/dev/null 2>&1 || true
    compose down -v --remove-orphans >/dev/null || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT

make setup
bootstrap() {
  printf '%s\n' 'disposable-control-fixture-2026' |
    bash scripts/local.sh bootstrap "$1" "$2" "$1" "${3:-}"
}
operator="$(bootstrap 'Platform fixture' 'platform@example.invalid' --workspace)"
foreign="$(bootstrap 'Other fixture' 'other@example.invalid')"
mapfile -t fixture < <(node -e '
  const operator=JSON.parse(process.argv[1]);
  const foreign=JSON.parse(process.argv[2]);
  console.log(operator.tenant);
  console.log(operator.member);
  console.log(foreign.tenant);
' "$operator" "$foreign")
bash scripts/local.sh workspace-grant "${fixture[0]}" platform@example.invalid
bash scripts/local.sh workspace-grant "${fixture[0]}" platform@example.invalid
grants="$(compose exec -T db psql -XAtq -v ON_ERROR_STOP=1 -U km_bootstrap -d km \
  -v "tenant=${fixture[0]}" -v "member=${fixture[1]}" <<'SQL'
SELECT count(*) FROM km.identity_grants
WHERE tenant_id=:'tenant' AND member_id=:'member' AND effect='allow';
SQL
)"
[[ "$grants" == 3 ]]
compose exec -T -e KM_EXECUTION_CLASS=disposable-smoke api node - "${fixture[@]}" < scripts/control-integration.mjs
