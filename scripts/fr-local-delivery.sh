#!/usr/bin/env bash
set -euo pipefail
umask 077
scratch="$(mktemp -d)"
source_project="kmfr$(node -e 'console.log(require("node:crypto").randomBytes(6).toString("hex"))')"
export COMPOSE_PROJECT_NAME="$source_project"
export KM_ENV_FILE="$scratch/original.env"
export KM_WEB_PORT=3198
export KM_BASE_URL="http://127.0.0.1:$KM_WEB_PORT"
export KM_SCAN_DIR="$scratch/scanner"
export KM_CLAMD_SOCKET=/km-scan/clamd.sock
export KM_BUILD_CA="$PWD/.$source_project-ca.pem"
cp /etc/ssl/certs/ca-certificates.crt "$KM_BUILD_CA"
old=1261b0829b6b5222291ab6a829da03fecf1f14d0

compose() { docker compose --env-file "$KM_ENV_FILE" "$@"; }
db() { compose exec -T db psql -X -v ON_ERROR_STOP=1 -U km_bootstrap -d km -Atq "$@"; }
cleanup() {
  local status=$? project
  set +e
  for project in "$source_project" "$source_project-restore"; do
    if (( status != 0 )); then COMPOSE_PROJECT_NAME="$project" compose ps --all; fi
    COMPOSE_PROJECT_NAME="$project" compose down -v --remove-orphans >/dev/null 2>&1
  done
  bash scripts/wiki-clamd.sh stop "$KM_SCAN_DIR"
  rm -f "$scratch/old/.km-build-ca.pem" "$KM_BUILD_CA"
  git worktree remove "$scratch/old"
  rm -rf -- "$scratch"
  exit "$status"
}
trap cleanup EXIT
git worktree add --detach "$scratch/old" "$old"
bash scripts/wiki-clamd.sh start "$KM_SCAN_DIR"
cp "$KM_BUILD_CA" "$scratch/old/.km-build-ca.pem"
( cd "$scratch/old"; KM_BUILD_CA="$PWD/.km-build-ca.pem" make setup )
if ! node scripts/fr-local-delivery.mjs seed "$scratch"; then
  db -c "SELECT r.name, r.actions, EXISTS(SELECT 1 FROM km.identity_grants g
    WHERE (g.tenant_id,g.role_id)=(r.tenant_id,r.id)) FROM km.identity_roles r ORDER BY r.name"
  exit 1
fi
node scripts/fr-local-delivery.mjs legacy "$scratch"
[[ "$(db -c "SELECT count(*) FROM km.identity_grants g JOIN km.memberships m
  ON (g.tenant_id,g.member_id)=(m.tenant_id,m.id) WHERE m.email='legacy@example.invalid'")" == 0 ]]
old_schema="$(db -c 'SELECT max(version) FROM km.migrations')"
( cd "$scratch/old"; KM_BUILD_CA="$PWD/.km-build-ca.pem" make backup DIR="$scratch/before" )
sha256sum "$KM_ENV_FILE" > "$scratch/env.sha"
compose config --volumes | sort > "$scratch/volume-names"
docker volume ls -q --filter "label=com.docker.compose.project=$source_project" | sort > "$scratch/volumes"
[[ "$(wc -l < "$scratch/volumes")" -eq 3 ]]

if KM_IDENTITY_KEY="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')" make upgrade DIR="$scratch/before"; then
  echo 'Upgrade aceitou troca de chave' >&2
  exit 1
fi
make upgrade DIR="$scratch/before"
make start
make start
if command -v flock >/dev/null; then
  release_lock="${TMPDIR:-/tmp}/km-compose-$source_project.lock.flock"
  (
    flock -x 8
    touch "$scratch/start-lock-held"
    exec sleep 30
  ) 8>"$release_lock" &
  holder=$!
  for _ in {1..50}; do
    [[ -e "$scratch/start-lock-held" ]] && break
    sleep .1
  done
  [[ -e "$scratch/start-lock-held" ]]
  if make start; then
    kill "$holder"
    echo 'Start ignorou uma inicialização concorrente' >&2
    exit 1
  fi
  kill -KILL "$holder"
  wait "$holder" 2>/dev/null || true
  make start
fi
export KM_FR_LEGACY_FIXTURE="$scratch/legacy.json"
export KM_FR_SCREENSHOTS="$PWD/artifacts/fr-01e"
pnpm exec playwright test tests/fr-01e-legacy.spec.ts
legacy_tenant="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).tenant' "$KM_FR_LEGACY_FIXTURE")"
bash scripts/local.sh workspace-grant "$legacy_tenant" legacy@example.invalid
KM_FR_LEGACY_GRANTED=1 pnpm exec playwright test tests/fr-01e-legacy.spec.ts
make diagnose
new_schema="$(db -c 'SELECT max(version) FROM km.migrations')"
[[ "$new_schema" -gt "$old_schema" ]]
sha256sum --status -c "$scratch/env.sha"
diff -u "$scratch/volume-names" <(compose config --volumes | sort)
diff -u "$scratch/volumes" <(docker volume ls -q --filter "label=com.docker.compose.project=$source_project" | sort)
node scripts/fr-local-delivery.mjs verify "$scratch"
printf '%s\n' "$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("base64url"))')" |
  bash scripts/local.sh bootstrap "FR-01D Clean bootstrap" new@example.invalid "FR-01D" --workspace >/dev/null
[[ "$(db -c "SELECT count(*) FROM km.identity_grants g JOIN km.identity_roles r
  ON (g.tenant_id,g.role_id)=(r.tenant_id,r.id) JOIN km.memberships m
  ON (g.tenant_id,g.member_id)=(m.tenant_id,m.id)
  WHERE m.email='new@example.invalid' AND 'content.edit'=ANY(r.actions)")" == 1 ]]
echo "Upgrade de $old: migrações $old_schema → $new_schema e três volumes preservados"

snapshot() {
  db -c "SELECT md5(row_to_json(t)::text) FROM (
    SELECT tenant_id,id,email,password_hash,totp_secret FROM km.memberships ORDER BY tenant_id,id
  ) t; SELECT md5(row_to_json(t)::text) FROM km.wiki_pages t ORDER BY tenant_id,id;
  SELECT md5(row_to_json(t)::text) FROM km.wiki_attachments t ORDER BY tenant_id,id;
  SELECT md5(row_to_json(t)::text) FROM km.conversations t ORDER BY tenant_id,id;"
}
snapshot > "$scratch/expected"
make backup DIR="$scratch/after"
make stop
export COMPOSE_PROJECT_NAME="$source_project-restore"
make restore DIR="$scratch/after"
snapshot > "$scratch/actual"
diff -u "$scratch/expected" "$scratch/actual"
[[ "$(db -c "SELECT count(*) FROM km.organizations WHERE state='suspended'")" == 3 ]]
[[ "$(db -c "SELECT count(*) FROM km.session_families WHERE revoked_at IS NULL")" == 0 ]]
make diagnose
echo 'Restore: dados e objetos íntegros; sessões revogadas e empresa suspensa conforme a política de segurança'

make stop
export COMPOSE_PROJECT_NAME="$source_project"
export KM_AUTH_LOCAL_DEVELOPMENT=true KM_AUTH_MFA_REQUIRED=false
export KM_AUTH_SESSION_DAYS=7
make start
password="$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("base64url"))')"
account="$(printf '%s\n' "$password" | bash scripts/local.sh bootstrap \
  "FR Local Auth" auth-local@example.invalid "Operador local")"
export KM_AUTH_BROWSER_FIXTURE="$scratch/auth-browser.json"
printf '%s\n%s\n' "$account" "$password" | node -e '
  const fs = require("node:fs");
  const [account, password] = fs.readFileSync(0, "utf8").split("\n");
  fs.writeFileSync(process.env.KM_AUTH_BROWSER_FIXTURE, JSON.stringify({
    ...JSON.parse(account), email: "auth-local@example.invalid", password
  }), { mode: 0o600 });
'
unset password account
pnpm exec playwright test tests/fr-local-auth.spec.ts
NODE_ENV=production make start
KM_AUTH_BROWSER_PRODUCTION=1 pnpm exec playwright test tests/fr-local-auth.spec.ts
