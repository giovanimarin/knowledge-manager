#!/usr/bin/env bash
set -euo pipefail
scratch="$(mktemp -d)"
prefix="kmtest$(node -e 'process.stdout.write(require("node:crypto").randomBytes(6).toString("hex"))')"
export KM_WEB_PORT="${KM_WEB_PORT:-3108}"
export KM_BASE_URL="http://127.0.0.1:$KM_WEB_PORT"
shared_key="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
export KM_IDENTITY_KEY="$shared_key"
export KM_DEPLOYMENT_MODE=shared
artifacts="${KM_ARTIFACTS_DIR:-artifacts}"
mkdir -p "$artifacts"
export KM_SCAN_DIR="$scratch/scanner"
export KM_CLAMD_SOCKET=/km-scan/clamd.sock

use_project() {
  export COMPOSE_PROJECT_NAME="$prefix-$1"
  export KM_ENV_FILE="$scratch/$1.env"
}
printf '%s\n' 'knowledge-manager:disposable-smoke:v1' > "$scratch/connector-fixtures"
chmod 444 "$scratch/connector-fixtures"
export KM_SMOKE_MARKER="$scratch/connector-fixtures"
cat > "$scratch/connector-fixtures.yaml" <<'YAML'
services:
  api:
    environment:
      KM_SYNTHETIC_CONNECTOR_FIXTURES: "1"
      KM_EXECUTION_CLASS: disposable-smoke
      KM_MODEL_EVIDENCE: ${KM_MODEL_EVIDENCE:-stub}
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
compose() { docker compose --env-file "$KM_ENV_FILE" "$@"; }
db() { compose exec -T db psql -X -v ON_ERROR_STOP=1 -U km_bootstrap -d km "$@"; }
cleanup() {
  local status=$? project
  if [[ -n "${fr_model_pid:-}" ]]; then kill "$fr_model_pid" 2>/dev/null || true; fi
  if [[ -n "${knowledge_stub_pid:-}" ]]; then kill "$knowledge_stub_pid" 2>/dev/null || true; fi
  trap - EXIT
  set +e
  for project in source restored rejected dedicated; do
    use_project "$project"
    if [[ -f "$KM_ENV_FILE" ]]; then
      compose logs --no-color > "$artifacts/$project.log" 2>&1
      compose down -v --remove-orphans >/dev/null 2>&1
    fi
  done
  if [[ -n "${proof_pid:-}" ]]; then kill "$proof_pid" 2>/dev/null || true; fi
  if [[ -n "${embed_pid:-}" ]]; then kill "$embed_pid" 2>/dev/null || true; fi
  if [[ -n "${embed_container:-}" ]]; then docker rm -f -v "$embed_container" >/dev/null 2>&1 || true; fi
  if [[ -n "${ocr_pid:-}" ]]; then kill "$ocr_pid" 2>/dev/null || true; fi
  bash scripts/wiki-clamd.sh stop "$KM_SCAN_DIR"
  if [[ -f "$KM_SCAN_DIR/clamd.log" ]]; then cp "$KM_SCAN_DIR/clamd.log" "$artifacts/clamd.log"; fi
  rm -rf -- "$scratch"
  exit "$status"
}
trap cleanup EXIT
bash scripts/wiki-clamd.sh start "$KM_SCAN_DIR"
export KM_PRIVATE_PROOF_DIR="$scratch/private-proof"
export KM_PRIVATE_PROOF_SOCKET=/km-proof/verifier.sock
export KM_PRIVATE_PROOF_FIXTURE="$scratch/private-proof-fixture.json"
export KM_PRIVATE_PROOF_GID="$(id -g)"
mkdir -m 750 "$KM_PRIVATE_PROOF_DIR"
node scripts/ingestion/private-proof-fixture.mjs "$KM_PRIVATE_PROOF_DIR/verifier.sock" "$KM_PRIVATE_PROOF_FIXTURE" &
proof_pid=$!
for _ in {1..40}; do
  [[ -S "$KM_PRIVATE_PROOF_DIR/verifier.sock" && "$(stat -c %a "$KM_PRIVATE_PROOF_DIR/verifier.sock")" == 660 ]] && break
  sleep .1
done
[[ -S "$KM_PRIVATE_PROOF_DIR/verifier.sock" ]]
[[ "$(stat -c %a "$KM_PRIVATE_PROOF_DIR/verifier.sock")" == 660 ]]
export KM_OCR_DIR="$scratch/ocr"
mkdir -m 755 "$KM_OCR_DIR"
if [[ "${KM_FR_REAL_MODEL:-0}" != 1 ]]; then
  export KM_INGEST_OCR_SOCKET=/km-ocr/ocr.sock
  tesseract --version
  node scripts/ingest-ocr.mjs "$KM_OCR_DIR/ocr.sock" --fixture > "$artifacts/ocr.log" 2>&1 &
  ocr_pid=$!
  for _ in {1..40}; do
    [[ -S "$KM_OCR_DIR/ocr.sock" && "$(stat -c %a "$KM_OCR_DIR/ocr.sock")" == 666 ]] && break
    sleep .1
  done
  [[ -S "$KM_OCR_DIR/ocr.sock" ]]
  [[ "$(stat -c %a "$KM_OCR_DIR/ocr.sock")" == 666 ]]
  export KM_INGEST_NATIVE_FIXTURES="$scratch/legacy"
  mkdir "$KM_INGEST_NATIVE_FIXTURES"
  for pair in doc:odt xls:ods ppt:odp; do
    legacy="${pair%:*}"
    open_format="${pair#*:}"
    libreoffice "-env:UserInstallation=file://$scratch/office-fixtures" --headless \
      --convert-to "$legacy" --outdir "$KM_INGEST_NATIVE_FIXTURES" \
      "contracts/fixtures/ingestion/legacy.$open_format"
    [[ -s "$KM_INGEST_NATIVE_FIXTURES/legacy.$legacy" ]]
    code="$(printf 'invalid legacy Office' | curl --unix-socket "$KM_OCR_DIR/ocr.sock" \
      -sS -o /dev/null -w '%{http_code}' --data-binary @- "http://localhost/$legacy")"
    [[ "$code" == 503 ]]
  done
  code="$(printf '%%PDF-invalid' | curl --unix-socket "$KM_OCR_DIR/ocr.sock" \
    -sS -o /dev/null -w '%{http_code}' -H 'X-KM-OCR-Pages: 1' --data-binary @- http://localhost/pdf)"
  [[ "$code" == 503 ]]
fi

export KM_INGEST_EMBED_SOCKET=/km-ocr/embedding.sock
export KM_INGEST_EMBED_MODEL=bge-m3
export KM_INGEST_EMBED_DIMENSION=1024
embed_container="$prefix-embedding"
docker run -d --name "$embed_container" -p 127.0.0.1::11434 -e OLLAMA_NUM_PARALLEL=1 \
  ollama/ollama:0.11.10@sha256:a5409cb903d30f9cd67e9f430dd336ddc9274e16fd78f75b675c42065991b4fd
embed_port="$(docker port "$embed_container" 11434/tcp | cut -d: -f2)"
for _ in {1..40}; do
  curl --noproxy '*' -fsS "http://127.0.0.1:$embed_port/api/tags" >/dev/null && break
  sleep .5
done
if ! docker exec "$embed_container" ollama pull "$KM_INGEST_EMBED_MODEL" > "$artifacts/embedding-model.log" 2>&1; then
  tail -n 4 "$artifacts/embedding-model.log"
  exit 1
fi
docker exec "$embed_container" ollama list >> "$artifacts/embedding-model.log"
curl --noproxy '*' -fsS "http://127.0.0.1:$embed_port/api/tags" | node -e '
let body = "";
process.stdin.setEncoding("utf8").on("data", value => body += value).on("end", () => {
  const model = JSON.parse(body).models.find(entry => entry.name === "bge-m3:latest");
  if (model?.digest !== "7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab") process.exit(1);
  console.log("Modelo bge-m3 " + model.digest);
});
' | tee "$artifacts/embedding-digest.log"
node scripts/ingest-embedding.mjs "$KM_OCR_DIR/embedding.sock" "$embed_port" "$KM_INGEST_EMBED_MODEL" --fixture &
embed_pid=$!
for _ in {1..40}; do
  [[ -S "$KM_OCR_DIR/embedding.sock" && "$(stat -c %a "$KM_OCR_DIR/embedding.sock")" == 666 ]] && break
  sleep .1
done
[[ -S "$KM_OCR_DIR/embedding.sock" ]]
[[ "$(stat -c %a "$KM_OCR_DIR/embedding.sock")" == 666 ]]
node scripts/ingestion/semantic-fixture.mjs "$KM_OCR_DIR/embedding.sock" \
  "$KM_INGEST_EMBED_MODEL" "$KM_INGEST_EMBED_DIMENSION" "$artifacts/embedding-g3.json"

http_status() {
  curl --noproxy '*' -sS --max-time 8 -o "$scratch/response.json" -w '%{http_code}' "$KM_BASE_URL/$1"
}

export KM_SSO_PUBLIC_ORIGIN=https://km.example.test
export KM_SSO_PROVIDER_ORIGINS=https://idp.example.test
use_project source
make setup
[[ "$(docker network inspect "${COMPOSE_PROJECT_NAME}_default" --format '{{.Internal}}')" == true ]]
[[ "$(docker network inspect "${COMPOSE_PROJECT_NAME}_ingress" --format '{{index .Options "com.docker.network.bridge.enable_ip_masquerade"}}')" == false ]]
echo "Isolamento Compose confirmado: rede interna e bridge web sem NAT"
make smoke
node scripts/identity-integration.mjs primary "$scratch/identity"
if [[ "${KM_FR_REAL_MODEL:-0}" == 1 ]]; then
  export KM_FR_MODEL_TAG=qwen2.5:1.5b
  export KM_FR_MODEL_DIGEST=65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b
  docker exec "$embed_container" ollama pull "$KM_FR_MODEL_TAG" > "$artifacts/generation-model.log" 2>&1
  curl --noproxy '*' -fsS "http://127.0.0.1:$embed_port/api/tags" | node -e '
  let data="";
  process.stdin.setEncoding("utf8").on("data", part=>data+=part).on("end", () => {
    const model=JSON.parse(data).models.find(item=>item.name===process.env.KM_FR_MODEL_TAG);
    if(model?.digest!==process.env.KM_FR_MODEL_DIGEST) process.exit(1);
    console.log(model.name+" "+model.digest);
  });' | tee "$artifacts/generation-digest.log"
  node scripts/fr-real-ollama.mjs "$KM_OCR_DIR/generation-real.sock" "$embed_port" "$artifacts/generation-rpc.jsonl" &
  fr_model_pid=$!
  for _ in {1..40}; do
    [[ -S "$KM_OCR_DIR/generation-real.sock" ]] && break
    sleep .1
  done
  [[ -S "$KM_OCR_DIR/generation-real.sock" ]]
  curl --fail --silent --show-error --max-time 90 --unix-socket "$KM_OCR_DIR/generation-real.sock" \
    -H 'Content-Type: application/json' -d '{"model":"qwen2.5:1.5b","prompt":"Ready","stream":false,"options":{"num_predict":1}}' \
    http://localhost/api/generate >/dev/null
  export COMPOSE_FILE="$PWD/compose.yaml:$scratch/connector-fixtures.yaml"
  if [[ -n "${KM_BUILD_CA:-}" ]]; then
    export COMPOSE_FILE="$COMPOSE_FILE:$PWD/infra/compose.proxy.yaml"
  fi
  export KM_MODEL_EVIDENCE=real-provider
  export KM_RAG_MODEL_SOCKET=/km-ocr/generation-real.sock
  compose up -d --force-recreate --wait --no-build api worker
  admin_tenant="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).tenant' "$scratch/identity")"
  bash scripts/local.sh workspace-grant "$admin_tenant" admin-a@example.invalid
  node scripts/fr-real-journey.mjs "$scratch/identity" "$artifacts/fr-01c-model.json"
  compose stop web worker api db redis
  compose up -d --wait --no-build
  node scripts/fr-real-journey.mjs "$scratch/identity" "$artifacts/fr-01c-model.json" --after-restart
  exit 0
fi

node scripts/federation-integration.mjs "$scratch/identity" "$artifacts/federation.json"
node scripts/knowledge-integration.mjs "$scratch/identity" "$artifacts/knowledge-baseline.json"
node scripts/knowledge-revocation-integration.mjs fixture "$KM_OCR_DIR" &
knowledge_stub_pid=$!
for _ in {1..40}; do
  [[ -S "$KM_OCR_DIR/generation-fixture.sock" ]] && break
  sleep .1
done
[[ -S "$KM_OCR_DIR/generation-fixture.sock" ]]
export KM_MODEL_EVIDENCE=stub
export KM_RAG_MODEL_SOCKET=/km-ocr/generation-fixture.sock
export COMPOSE_FILE="$PWD/compose.yaml:$scratch/connector-fixtures.yaml"
if [[ -n "${KM_BUILD_CA:-}" ]]; then
  export COMPOSE_FILE="$COMPOSE_FILE:$PWD/infra/compose.proxy.yaml"
fi
compose up -d --force-recreate --wait --no-build api worker
KM_WIKI_G3_REPORT="$artifacts/wiki-g3.json" node scripts/wiki-integration.mjs "$scratch/identity" "$scratch/wiki-browser"
KM_EDITOR_G3_REPORT="$artifacts/editor-g3.json" KM_INGEST_G3_REPORT="$artifacts/ingestion-g3.json" node scripts/editor-integration.mjs "$scratch/identity" "$scratch/wiki-browser"
node scripts/wiki-actions-integration.mjs "$scratch/identity" "$scratch/wiki-browser" docker compose --env-file "$KM_ENV_FILE" \
  exec -T db psql -X -v ON_ERROR_STOP=1 -U km_bootstrap -d km -Atq
sources_tenant="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).tenant' "$scratch/identity")"
sources_member="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).adminMemberA' "$scratch/identity")"
db -q -v "tenant=$sources_tenant" -v "member=$sources_member" <<'SQL'
WITH role AS (
  INSERT INTO km.identity_roles(tenant_id,id,name,actions) VALUES (:'tenant',gen_random_uuid(),'Sources fixture',
    ARRAY['content.read','content.edit','content.approve','content.publish','content.acl.manage','knowledge.govern','knowledge.query']) RETURNING id
) INSERT INTO km.identity_grants(tenant_id,id,role_id,member_id,effect) SELECT :'tenant',gen_random_uuid(),id,:'member','allow' FROM role;
UPDATE km.session_families SET step_until=now()+interval '5 minutes' WHERE tenant_id=:'tenant' AND member_id=:'member' AND revoked_at IS NULL;
SQL
node -e '
  const { readFileSync, writeFileSync } = require("node:fs");
  const f = JSON.parse(readFileSync(process.argv[1], "utf8"));
  writeFileSync(process.argv[2], JSON.stringify({ base: process.env.KM_BASE_URL, a: { token: f.adminA, member: f.adminMemberA }, b: { token: f.adminB }, marker: "KM-WIKI-LOCAL-SIGNATURE" }), { mode: 0o600 });
' "$scratch/identity" "$scratch/sources"
node scripts/sources-integration.mjs "$scratch/sources"
node scripts/large-files-integration.mjs "$scratch/sources"
node scripts/history-integration.mjs "$scratch/sources"
node scripts/gaps-integration.mjs "$scratch/sources" docker compose --env-file "$KM_ENV_FILE" \
  exec -T db psql -X -v ON_ERROR_STOP=1 -U km_bootstrap -d km -Atq
node scripts/session-reading-integration.mjs "$scratch/sources" docker compose --env-file "$KM_ENV_FILE" \
  exec -T db psql -X -v ON_ERROR_STOP=1 -U km_bootstrap -d km -Atq
db -q -v "tenant=$sources_tenant" <<< "SELECT km.control_source_release(:'tenant','drive',true)"
compose exec -T worker node --input-type=module - "$sources_tenant" "$sources_member" < scripts/sources-worker-integration.mjs
# The next checks revoke access, so nothing granted here may remain.
db -q -v "tenant=$sources_tenant" <<'SQL'
DELETE FROM km.identity_grants WHERE tenant_id=:'tenant' AND role_id IN
  (SELECT id FROM km.identity_roles WHERE tenant_id=:'tenant' AND name='Sources fixture');
DELETE FROM km.identity_roles WHERE tenant_id=:'tenant' AND name='Sources fixture';
UPDATE km.organizations SET policy_epoch=policy_epoch+1 WHERE tenant_id=:'tenant';
SQL
compose up -d --wait --no-build --scale api=2 --scale worker=2
for index in 1 2; do
  compose exec -T --index "$index" api node -e 'fetch("http://127.0.0.1:3000/readyz").then(r=>{if(!r.ok) process.exit(1)})'
  compose exec -T --index "$index" worker node -e 'fetch("http://127.0.0.1:3001/readyz").then(r=>{if(!r.ok) process.exit(1)})'
done
make smoke
node scripts/identity-integration.mjs quota "$scratch/identity"
node scripts/worker-integration.mjs "$scratch/identity" "$artifacts/worker-metrics.json"
echo "Escala local: duas réplicas API e worker saudáveis com fila e PostgreSQL compartilhados"
compose up -d --wait --no-build --scale api=1 --scale worker=1
KM_WIKI_BROWSER_FIXTURE="$scratch/wiki-browser" pnpm test:e2e
node scripts/benchmark.mjs
node scripts/knowledge-revocation-integration.mjs verify "$KM_OCR_DIR" "$scratch/identity" "$artifacts/knowledge-stub.json"
mapfile -t channel_fixture < <(node -e 'const f=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); console.log(f.tenant); console.log(f.adminMemberA); console.log(f.workerTenantB); console.log(f.adminA); console.log(f.adminB)' "$scratch/identity")
compose exec -T api node - "${channel_fixture[@]}" < scripts/channel-integration.mjs
compose exec -T api node - "${channel_fixture[@]:0:3}" < scripts/control-integration.mjs



compose stop db
[[ "$(http_status healthz)" == 200 ]]
[[ "$(http_status readyz)" == 503 ]]
node -e 'require("node:assert/strict").deepEqual(require(process.argv[1]), {type:"about:blank",title:"Service Unavailable",status:503})' "$scratch/response.json"
compose up -d --wait db
compose up -d --wait --no-build api worker web
[[ "$(http_status readyz)" == 200 ]]
echo "Readiness passou 200 → 503 → 200 com PostgreSQL indisponível"

compose stop redis
[[ "$(http_status readyz)" == 503 ]]
compose up -d --wait redis
compose exec -T redis redis-cli FLUSHALL
compose up -d --wait --no-build api worker web
make smoke
echo "Readiness e fila recuperadas com perda sintética de Redis"

db -Atc 'TABLE km.migrations; SELECT * FROM km.fixture_objects ORDER BY tenant_id, id; SELECT id FROM km.probe_receipts ORDER BY id' > "$scratch/expected"
make backup DIR="$scratch/backup"
make stop

use_project restored
make restore DIR="$scratch/backup"
node scripts/identity-integration.mjs restored "$scratch/identity"
db -Atc 'TABLE km.migrations; SELECT * FROM km.fixture_objects ORDER BY tenant_id, id; SELECT id FROM km.probe_receipts ORDER BY id' > "$scratch/actual"
diff -u "$scratch/expected" "$scratch/actual"
echo "Checksum de migração, vínculos, objetos e recibos conferidos após restore"
[[ "$(db -Atc "SELECT count(*) FROM km.organizations WHERE state='active'")" == 0 ]]
back="$(db -Atc "SELECT tenant_id FROM km.organizations WHERE state='suspended' ORDER BY tenant_id LIMIT 1")"
make reactivate ORG="$back"
[[ "$(db -Atc "SELECT string_agg(tenant_id::text,',') FROM km.organizations WHERE state='active'")" == "$back" ]]
[[ "$(db -Atc "SELECT count(*) FROM km.session_families WHERE revoked_at IS NULL")" == 0 ]]
[[ "$(db -Atc "SELECT count(*) FROM km.channel_links WHERE revoked_at IS NULL")" == 0 ]]
if make reactivate ORG="$back"; then echo 'Reativou uma empresa que já estava ativa' >&2; exit 1; fi
echo "Só a empresa escolhida volta depois da recuperação inteira, sem sessões antigas"
make smoke
compose stop web worker api
db -f /km-infra/v2-down.sql
[[ "$(db -Atc "SELECT count(*) FROM km.migrations WHERE version=1")" == 1 ]]
[[ "$(db -Atc "SELECT count(*) FROM km.fixture_objects")" -gt 0 ]]
make setup
[[ "$(db -Atc "SELECT count(*) FROM km.migrations WHERE version=2")" == 1 ]]
[[ "$(db -Atc "SELECT count(*) FROM km.migrations WHERE version=3")" == 1 ]]
[[ "$(db -Atc "SELECT count(*) FROM km.migrations WHERE version=4")" == 1 ]]
echo "Upgrade e rollback v2 verificados preservando os fixtures do PKG-01"
compose stop web worker api
db -f /km-infra/rollback.sql
[[ "$(db -Atc "SELECT to_regnamespace('km') IS NULL")" == t ]]
make setup
[[ "$(http_status readyz)" == 200 ]]
echo "Migração v1 revertida e reaplicada em banco descartável"
make stop

use_project rejected
mkdir "$scratch/incomplete"
cp "$scratch/backup/manifest.json" "$scratch/incomplete/"
if make restore DIR="$scratch/incomplete"; then
  echo "Backup incompleto aceito" >&2
  exit 1
fi
[[ -z "$(compose ps -q api worker web)" ]]
if make setup; then
  echo "Setup liberou uma restauração incompleta" >&2
  exit 1
fi
[[ -z "$(compose ps -q api worker web)" ]]
echo "Backup incompleto recusado; aplicação permaneceu indisponível"


use_project dedicated
export KM_DEPLOYMENT_MODE=dedicated
unset KM_IDENTITY_KEY
make setup
node scripts/identity-integration.mjs dedicated "$scratch/identity"
node scripts/wiki-integration.mjs "$scratch/identity" "$scratch/wiki-browser" dedicated
node scripts/editor-integration.mjs "$scratch/identity" "$scratch/wiki-browser" dedicated
node scripts/worker-integration.mjs "$scratch/identity" "$artifacts/worker-metrics.json" cross
make stop

use_project source
export KM_IDENTITY_KEY="$shared_key"
export KM_DEPLOYMENT_MODE=shared
make start
node scripts/identity-integration.mjs cross "$scratch/identity"
make stop
echo "Isolamento bidirecional shared/dedicated confirmado"
