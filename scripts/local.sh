#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
umask 077
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-knowledge-manager}"
env_file="${KM_ENV_FILE:-.env}"

# Local AI stays off until the operator releases an organization. The decision is
# in the database. This file only brings the list kept by earlier versions.
ai_dir="${KM_AI_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/knowledge-manager/$COMPOSE_PROJECT_NAME}"
ai_env="$ai_dir/ai.env"
ai_tenants='' ai_model=''
if [[ -f "$ai_env" ]]; then
  ai_tenants="$(sed -n 's/^KM_AI_LOCAL_TENANTS=//p' "$ai_env")"
  ai_model="$(sed -n 's/^KM_AI_ANSWER_MODEL=//p' "$ai_env")"
fi
ai_embedding=bge-m3
ai_dimension=1024
ai_default_model=qwen3.5:4b
# The screen offers these models when the machine has them. The bridge refuses others.
ai_models="${KM_AI_MODELS:-$(sed -n 's/^KM_AI_MODELS=//p' "$env_file" 2>/dev/null || true)}"
ai_models="${ai_models:-$ai_default_model,qwen2.5:7b}"
[[ -z "$ai_model" || ",$ai_models," == *",$ai_model,"* ]] || ai_models="$ai_model,$ai_models"

# The bridge is part of the installation. Tests bring their own model.
ai_included() {
  [[ -z "${KM_RAG_MODEL_SOCKET:-}${KM_INGEST_EMBED_SOCKET:-}${KM_INGEST_EMBED_URL:-}${COMPOSE_FILE:-}" && "${KM_AI_BRIDGE:-on}" != off ]] &&
    ! grep -qE '^KM_(RAG_MODEL_SOCKET|INGEST_EMBED_SOCKET|INGEST_EMBED_URL)=.' "$env_file" 2>/dev/null
}

# The scanner is part of the installation. Tests bring their own.
scanner_included() {
  [[ -z "${KM_CLAMD_SOCKET:-}${KM_SCAN_DIR:-}${COMPOSE_FILE:-}" && "${KM_SCANNER:-on}" != off ]]
}

# Other users stop at the private parent. Containers mount only the inner folder.
ai_folder() {
  mkdir -p "$ai_dir/run"
  chmod 700 "$ai_dir"
  chmod 711 "$ai_dir/run"
}

# The maintenance service is part of the installation. The folder of the backups
# is outside the Docker volumes. Other users stop at its private parent.
maintenance_dir="$ai_dir/maintenance"
backup_dir="${KM_BACKUP_DIR:-$ai_dir/backups}"
maintenance_included() { [[ -z "${COMPOSE_FILE:-}" ]]; }
maintenance_folder() {
  mkdir -p "$maintenance_dir/keys" "$backup_dir/files"
  chmod 700 "$maintenance_dir" "$backup_dir"
  chmod 755 "$maintenance_dir/keys"
  chmod 777 "$backup_dir/files"
  [[ -s "$maintenance_dir/password" ]] ||
    node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))' > "$maintenance_dir/password"
}
# Reads everything to copy it and writes only the state of its own work.
maintenance_role() {
  maintenance_folder
  { printf '\\set password %s\n' "$(cat "$maintenance_dir/password")"; cat <<'SQL'; } | db -q >/dev/null
SELECT NOT EXISTS(SELECT FROM pg_roles WHERE rolname='km_maintenance') AS absent \gset
\if :absent
  CREATE ROLE km_maintenance;
\endif
ALTER ROLE km_maintenance LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD :'password';
GRANT pg_read_all_data TO km_maintenance;
GRANT CONNECT ON DATABASE km TO km_maintenance;
SQL
}
# Opens the backups of this machine, so that they can be checked without asking
# for the recovery key. It never enters the database nor a backup.
maintenance_key() {
  local key="$maintenance_dir/keys/backup.key"
  [[ -s "$key" ]] && return 0
  docker run --rm --network none "$COMPOSE_PROJECT_NAME-maintenance:0.1.0" age-keygen > "$key.new" 2>/dev/null
  chmod 644 "$key.new"
  mv "$key.new" "$key"
}
application=(web worker api)
if maintenance_included; then application+=(maintenance); fi

compose() {
  if ai_included; then
    ai_folder
    local -x KM_AI_SOCKET_DIR="$ai_dir/run"
    local -x KM_RAG_MODEL_SOCKET=/km-ai/ollama.sock KM_INGEST_EMBED_SOCKET=/km-ai/ollama.sock
    local -x KM_INGEST_EMBED_MODEL="$ai_embedding" KM_INGEST_EMBED_DIMENSION="$ai_dimension"
  fi
  local files=()
  if [[ -z "${COMPOSE_FILE:-}" ]]; then
    files=(-f compose.yaml)
    if [[ -n "${KM_BUILD_CA:-}" ]]; then files+=(-f infra/compose.proxy.yaml); fi
    if scanner_included; then files+=(-f infra/compose.scanner.yaml); fi
    files+=(-f infra/compose.sources.yaml -f infra/compose.maintenance.yaml)
    if [[ -n "${KM_BUILD_CA:-}" ]]; then files+=(-f infra/compose.maintenance-proxy.yaml); fi
    maintenance_folder
    local -x KM_MAINTENANCE_PASSWORD KM_BACKUP_FILES="$backup_dir/files" KM_MAINTENANCE_KEYS="$maintenance_dir/keys"
    KM_MAINTENANCE_PASSWORD="$(cat "$maintenance_dir/password")"
  fi
  docker compose "${files[@]}" --env-file "$env_file" "$@"
}
db() { compose exec -T db psql -X -v ON_ERROR_STOP=1 -U km_bootstrap -d km "$@"; }
storage() { compose run --rm --no-deps -T api node /app/storage.mjs "$@"; }

prerequisites() {
  command -v node >/dev/null
  command -v curl >/dev/null
  node -e 'if (process.versions.node.split(".")[0] !== "24") process.exit(1)'
  docker info --format '{{.ServerVersion}}'
  docker compose version
}

initialize_env() {
  if [[ ! -e "$env_file" ]]; then
    if [[ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")" ]]; then
      echo 'Volumes existentes: recupere o arquivo de ambiente original antes de continuar' >&2
      return 1
    fi
    node - "$env_file" <<'JS'
const { randomBytes } = require("node:crypto");
const { writeFileSync } = require("node:fs");
const password = () => randomBytes(32).toString("hex");
writeFileSync(process.argv[2], `KM_APP_PASSWORD=${password()}\nKM_DB_PASSWORD=${password()}\nKM_IDENTITY_KEY=${password()}\n`, { flag: "wx", mode: 0o600 });
JS
  fi
}

migrate() {
  local late_payment_checksum billing_checksum restore_checksum recovery_checksum backup_schedule_checksum backups_checksum source_releases_checksum local_ai_checksum short_vectors_checksum large_files_checksum gap_authors_checksum knowledge_gaps_checksum knowledge_history_checksum restricted_files_checksum direct_sources_checksum browser_session_checksum trial_model_credit_checksum public_trial_checksum deployment_requests_checksum control_quota_checksum control_provision_checksum control_console_checksum teams_receipt_checksum teams_route_checksum whatsapp_retention_checksum whatsapp_window_checksum channel_units_checksum channel_ops_checksum channel_fence_checksum channel_media_checksum channel_targets_checksum channel_turn_link_checksum channel_approval_checksum notification_schedule_checksum channel_threads_checksum channel_delivery_checksum channels_checksum sso_emergency_checksum sso_checksum chat_export_checksum conversation_checksum knowledge_budget_checksum knowledge_provider_checksum knowledge_evidence_checksum knowledge_usage_checksum knowledge_config_checksum checksum identity_checksum worker_checksum wiki_checksum wiki_objects_checksum wiki_uploads_checksum editor_checksum ingest_checksum ingest_profiles_checksum ingest_sources_checksum ingest_credentials_checksum ingest_acl_checksum private_proof_checksum
  checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v1-up.sql")).digest("hex"))')"
  identity_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v2-up.sql")).digest("hex"))')"
  worker_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v3-up.sql")).digest("hex"))')"
  wiki_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v4-up.sql")).digest("hex"))')"
  wiki_objects_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v5-up.sql")).digest("hex"))')"
  wiki_uploads_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v6-up.sql")).digest("hex"))')"
  editor_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v7-up.sql")).digest("hex"))')"
  ingest_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v8-up.sql")).digest("hex"))')"
  ingest_profiles_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v9-up.sql")).digest("hex"))')"
  ingest_sources_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v10-up.sql")).digest("hex"))')"
  ingest_credentials_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v11-up.sql")).digest("hex"))')"
  ingest_acl_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v12-up.sql")).digest("hex"))')"
  private_proof_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v13-up.sql")).digest("hex"))')"
  knowledge_config_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v14-up.sql")).digest("hex"))')"
  knowledge_usage_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v15-up.sql")).digest("hex"))')"
  knowledge_evidence_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v16-up.sql")).digest("hex"))')"
  knowledge_provider_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v17-up.sql")).digest("hex"))')"
  knowledge_budget_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v18-up.sql")).digest("hex"))')"
  conversation_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v19-up.sql")).digest("hex"))')"
  chat_export_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v20-up.sql")).digest("hex"))')"
  sso_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v21-up.sql")).digest("hex"))')"
  sso_emergency_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v22-up.sql")).digest("hex"))')"
  channels_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v23-up.sql")).digest("hex"))')"
  channel_delivery_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v24-up.sql")).digest("hex"))')"
  channel_threads_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v25-up.sql")).digest("hex"))')"
  notification_schedule_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v26-up.sql")).digest("hex"))')"
  channel_approval_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v27-up.sql")).digest("hex"))')"
  channel_turn_link_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v28-up.sql")).digest("hex"))')"
  channel_targets_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v29-up.sql")).digest("hex"))')"
  channel_media_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v30-up.sql")).digest("hex"))')"
  channel_fence_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v31-up.sql")).digest("hex"))')"
  channel_ops_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v32-up.sql")).digest("hex"))')"
  channel_units_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v33-up.sql")).digest("hex"))')"
  whatsapp_window_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v34-up.sql")).digest("hex"))')"
  whatsapp_retention_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v35-up.sql")).digest("hex"))')"
  teams_route_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v36-up.sql")).digest("hex"))')"
  teams_receipt_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v37-up.sql")).digest("hex"))')"
  control_console_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v38-up.sql")).digest("hex"))')"
  control_provision_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v39-up.sql")).digest("hex"))')"
  control_quota_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v40-up.sql")).digest("hex"))')"
  deployment_requests_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v41-up.sql")).digest("hex"))')"
  public_trial_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v42-up.sql")).digest("hex"))')"
  trial_model_credit_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v43-up.sql")).digest("hex"))')"
  browser_session_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v44-up.sql")).digest("hex"))')"
  direct_sources_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v45-up.sql")).digest("hex"))')"
  restricted_files_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v46-up.sql")).digest("hex"))')"
  knowledge_history_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v47-up.sql")).digest("hex"))')"
  knowledge_gaps_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v48-up.sql")).digest("hex"))')"
  gap_authors_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v49-up.sql")).digest("hex"))')"
  large_files_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v50-up.sql")).digest("hex"))')"
  short_vectors_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v51-up.sql")).digest("hex"))')"
  local_ai_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v52-up.sql")).digest("hex"))')"
  source_releases_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v53-up.sql")).digest("hex"))')"
  backups_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v54-up.sql")).digest("hex"))')"
  backup_schedule_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v55-up.sql")).digest("hex"))')"
  recovery_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v56-up.sql")).digest("hex"))')"
  restore_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v57-up.sql")).digest("hex"))')"
  billing_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v58-up.sql")).digest("hex"))')"
  late_payment_checksum="$(node -e 'const fs=require("node:fs"); process.stdout.write(require("node:crypto").createHash("sha256").update(fs.readFileSync("infra/v59-up.sql")).digest("hex"))')"
  db -v "late_payment_checksum=$late_payment_checksum" -v "billing_checksum=$billing_checksum" -v "restore_checksum=$restore_checksum" -v "recovery_checksum=$recovery_checksum" -v "backup_schedule_checksum=$backup_schedule_checksum" -v "backups_checksum=$backups_checksum" -v "source_releases_checksum=$source_releases_checksum" -v "local_ai_checksum=$local_ai_checksum" -v "short_vectors_checksum=$short_vectors_checksum" -v "large_files_checksum=$large_files_checksum" -v "gap_authors_checksum=$gap_authors_checksum" -v "knowledge_gaps_checksum=$knowledge_gaps_checksum" -v "knowledge_history_checksum=$knowledge_history_checksum" -v "restricted_files_checksum=$restricted_files_checksum" -v "direct_sources_checksum=$direct_sources_checksum" -v "browser_session_checksum=$browser_session_checksum" -v "trial_model_credit_checksum=$trial_model_credit_checksum" -v "public_trial_checksum=$public_trial_checksum" -v "deployment_requests_checksum=$deployment_requests_checksum" -v "control_quota_checksum=$control_quota_checksum" -v "control_provision_checksum=$control_provision_checksum" -v "control_console_checksum=$control_console_checksum" -v "teams_receipt_checksum=$teams_receipt_checksum" -v "teams_route_checksum=$teams_route_checksum" -v "whatsapp_retention_checksum=$whatsapp_retention_checksum" -v "whatsapp_window_checksum=$whatsapp_window_checksum" -v "channel_units_checksum=$channel_units_checksum" -v "channel_ops_checksum=$channel_ops_checksum" -v "channel_fence_checksum=$channel_fence_checksum" -v "channel_media_checksum=$channel_media_checksum" -v "channel_targets_checksum=$channel_targets_checksum" -v "channel_turn_link_checksum=$channel_turn_link_checksum" -v "channel_approval_checksum=$channel_approval_checksum" -v "notification_schedule_checksum=$notification_schedule_checksum" -v "channel_threads_checksum=$channel_threads_checksum" -v "channel_delivery_checksum=$channel_delivery_checksum" -v "channels_checksum=$channels_checksum" -v "sso_emergency_checksum=$sso_emergency_checksum" -v "sso_checksum=$sso_checksum" -v "chat_export_checksum=$chat_export_checksum" -v "conversation_checksum=$conversation_checksum" -v "knowledge_budget_checksum=$knowledge_budget_checksum" -v "knowledge_provider_checksum=$knowledge_provider_checksum" -v "knowledge_evidence_checksum=$knowledge_evidence_checksum" -v "knowledge_usage_checksum=$knowledge_usage_checksum" -v "knowledge_config_checksum=$knowledge_config_checksum" -v "private_proof_checksum=$private_proof_checksum" -v "ingest_acl_checksum=$ingest_acl_checksum" -v "ingest_credentials_checksum=$ingest_credentials_checksum" -v "ingest_sources_checksum=$ingest_sources_checksum" -v "ingest_profiles_checksum=$ingest_profiles_checksum" -v "ingest_checksum=$ingest_checksum" -v "editor_checksum=$editor_checksum" -v "wiki_uploads_checksum=$wiki_uploads_checksum" -v "wiki_objects_checksum=$wiki_objects_checksum" -v "wiki_checksum=$wiki_checksum" -v "worker_checksum=$worker_checksum" -v "checksum=$checksum" -v "identity_checksum=$identity_checksum" -f /km-infra/migrate.sql
}

verify_fixture() {
  [[ "$(db -Atc "SELECT relrowsecurity AND relforcerowsecurity
    AND NOT pg_has_role('km_app', 'km_migrate', 'MEMBER')
    AND NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = 'km_app')
    AND EXISTS (SELECT FROM pg_policies WHERE schemaname='km' AND tablename='fixture_objects' AND policyname='fixture_isolation')
    FROM pg_class WHERE oid='km.fixture_objects'::regclass")" == t ]]
  db -Atc "SELECT id::text, checksum FROM km.fixture_objects UNION ALL SELECT tenant_id::text||'/'||id::text,sha256 FROM km.wiki_attachments WHERE object_size IS NOT NULL AND sha256<>repeat('0',64)" | storage check
}

resolve_access_context() {
  if [[ -z "${KM_ACCESS_DEFAULT_ORG+x}" ]]; then
    KM_ACCESS_DEFAULT_ORG="$(db -Atc "SELECT CASE WHEN count(*)=1 THEN min(tenant_id::text) ELSE '' END FROM km.organizations WHERE state='active'")"
  fi
  export KM_ACCESS_DEFAULT_ORG
}

verify_identity_key() {
  local container current_key next_key
  container="$(compose ps --all -q api)"
  [[ -n "$container" ]] || return 0
  current_key="$(docker inspect "$container" | node -e '
    const { Config } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))[0];
    const key = Config.Env.find(entry => entry.startsWith("KM_IDENTITY_KEY="))?.slice(16) ?? "";
    process.stdout.write(require("node:crypto").createHash("sha256").update(key).digest("hex"));
  ')"
  next_key="$(compose config --format json | node -e '
    const key = JSON.parse(require("node:fs").readFileSync(0, "utf8")).services.api.environment.KM_IDENTITY_KEY ?? "";
    process.stdout.write(require("node:crypto").createHash("sha256").update(key).digest("hex"));
  ')"
  [[ "$current_key" == "$next_key" ]] || {
    echo 'A configuração precisa usar a mesma chave de identidade da instalação existente' >&2
    return 1
  }
}

build_images() {
  compose build api web db
  if maintenance_included; then compose build maintenance; fi
}

initialize() {
  local mode="$1" checkpoint expected
  echo 'Verificando dependências e configuração'
  prerequisites
  initialize_env
  compose config --quiet
  verify_identity_key

  if [[ "$mode" != start ]] ||
    ! docker image inspect "$COMPOSE_PROJECT_NAME-runtime:0.1.0" "$COMPOSE_PROJECT_NAME-db:0.1.0" "$COMPOSE_PROJECT_NAME-web:0.1.0" >/dev/null 2>&1 ||
    { maintenance_included && ! docker image inspect "$COMPOSE_PROJECT_NAME-maintenance:0.1.0" >/dev/null 2>&1; }; then
    echo 'Preparando imagens locais'
    build_images
    compose stop "${application[@]}"
  fi

  echo 'Iniciando PostgreSQL e Redis'
  compose up -d --wait --no-build db redis
  expected="$(find infra -maxdepth 1 -name 'v[0-9]*-up.sql' | wc -l | tr -d '[:space:]')"
  checkpoint="$(db -Atq -c "SELECT to_regclass('km.migrations') IS NOT NULL")"
  if [[ "$checkpoint" == t ]]; then
    checkpoint="$(db -Atq -c 'SELECT count(*) FROM km.migrations')"
  fi
  if [[ "$checkpoint" != "$expected" ]]; then
    compose stop "${application[@]}"
  fi
  maintenance_role
  echo 'Verificando compatibilidade e migrações'
  if ! migrate >/dev/null; then
    echo 'Migração interrompida. Confira a mensagem do PostgreSQL e a versão instalada antes de repetir make start.' >&2
    return 1
  fi
  storage verify-start
  resolve_access_context

  import_ai_release
  if ai_included; then
    echo 'Iniciando a ponte com o Ollama desta máquina'
    ai_bridge_start || echo 'As respostas escritas ficam indisponíveis até corrigir o item acima.' >&2
  fi
  if scanner_included; then
    echo 'Iniciando o antivírus dos arquivos enviados'
    compose up -d --no-build scanner scanner-update ||
      echo 'O antivírus não iniciou. Arquivos enviados aguardam até ele voltar. Repita make start.' >&2
  fi
  import_source_releases
  if [[ -z "${COMPOSE_FILE:-}" ]]; then
    # Always ready. Without a released organization, nothing passes through it.
    compose up -d --no-build sources ||
      echo 'A leitura das fontes conectadas não iniciou. Repita make start.' >&2
  fi
  if maintenance_included; then
    maintenance_key
    compose up -d --no-build maintenance ||
      echo 'O serviço de backup não iniciou. Repita make start.' >&2
  fi
  echo 'Iniciando API, workers e interface'
  compose up -d --wait --no-build api worker web
  diagnose
}

setup() { initialize setup; }

ollama_url="${KM_OLLAMA_URL:-http://127.0.0.1:11434}"

ai_bridge_stop() {
  local pid
  pid="$(cat "$ai_dir/bridge.pid" 2>/dev/null || true)"
  if [[ -n "$pid" ]] && ps -p "$pid" -o args= 2>/dev/null | grep -qF "ollama-bridge.mjs $ai_dir/run/ollama.sock"; then
    kill "$pid"
    for _ in {1..30}; do kill -0 "$pid" 2>/dev/null || break; sleep .1; done
  fi
  rm -f -- "$ai_dir/bridge.pid"
}

ai_bridge_start() {
  ai_bridge_stop
  ai_folder
  # The lock belongs to this command, not to the bridge that outlives it.
  KM_OLLAMA_URL="$ollama_url" setsid nohup node scripts/ollama-bridge.mjs \
    "$ai_dir/run/ollama.sock" "$ai_models" "$ai_embedding" \
    >>"$ai_dir/bridge.log" 2>&1 </dev/null 9>&- &
  echo $! > "$ai_dir/bridge.pid"
  for _ in {1..50}; do [[ -S "$ai_dir/run/ollama.sock" ]] && return 0; sleep .1; done
  echo "A ponte com o Ollama não iniciou. Veja $ai_dir/bridge.log" >&2
  return 1
}

# Runs once. From then on the database decides, whatever the old file says.
import_ai_release() {
  local entry list=''
  for entry in ${ai_tenants//,/ }; do
    [[ "$entry" =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]] || {
      # Such a list released nobody before either. It is not recorded as read.
      echo 'A lista antiga da IA local tem um ID inválido e não foi importada. Ligue a IA de cada empresa na tela Plataforma.' >&2
      return 0
    }
    list="${list:+$list,}$entry"
  done
  db -q -v "list=$list" -v "model=${ai_model:-$ai_default_model}" <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(71189001) AS locked \gset
WITH first AS (
  INSERT INTO km.installation_imports(name) VALUES ('local-ai') ON CONFLICT DO NOTHING RETURNING name
)
INSERT INTO km.local_ai(tenant_id,enabled,model,state)
-- Each organization keeps the model that already answers for it.
SELECT o.tenant_id,true,coalesce((SELECT p.model FROM km.knowledge_model_profiles p
  WHERE p.tenant_id=o.tenant_id AND p.provider='ollama' AND p.state='active' AND p.scope='tenant' LIMIT 1),:'model'),'on' FROM km.organizations o, first
WHERE o.tenant_id::text = ANY(string_to_array(:'list',',')) AND o.state<>'closed'
ON CONFLICT DO NOTHING;
COMMIT;
SQL
}

ai_organization() {
  local organization="${1:-}" known
  if [[ -z "$organization" ]]; then
    organization="$(db -Atc "SELECT CASE WHEN count(*)=1 THEN min(tenant_id::text) END FROM km.organizations WHERE state='active'")"
    [[ -n "$organization" ]] || { echo 'Informe ORG=<ID da organização>' >&2; return 1; }
  fi
  [[ "$organization" =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]] || { echo 'ID de organização inválido' >&2; return 1; }
  known="$(db -Atc "SELECT count(*) FROM km.organizations WHERE tenant_id='$organization' AND (state='active' OR (state='suspended' AND '${2:-}'='suspended'))")"
  [[ "$known" == 1 ]] || { echo 'Organização ativa não encontrada' >&2; return 1; }
  printf '%s' "$organization"
}

ai_enable() {
  local organization model="${2:-$ai_default_model}"
  organization="$(ai_organization "${1:-}")"
  [[ ",$ai_models," == *",$model,"* ]] || {
    echo "Modelo não autorizado. Inclua-o em KM_AI_MODELS e execute make start." >&2
    return 1
  }
  compose exec -T api node /app/api/dist/knowledge/provision.js enable "$organization" "$model"
}

ai_disable() {
  local organization
  organization="$(ai_organization "${1:-}" suspended)"
  compose exec -T api node /app/api/dist/knowledge/provision.js disable "$organization"
}

ai_status() {
  compose exec -T api node /app/api/dist/knowledge/provision.js status
}

# Runs once, as import_ai_release. Content already read stays available.
import_source_releases() {
  local entry list='' file="$ai_dir/sources.env"
  if [[ -f "$file" ]]; then list="$(sed -n 's/^KM_SOURCE_TENANTS=//p' "$file")"; fi
  for entry in ${list//,/ }; do
    [[ "$entry" =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]] || {
      echo 'A lista antiga das fontes conectadas tem um ID inválido e não foi importada. Ligue os conectores de cada empresa na tela Plataforma.' >&2
      return 0
    }
  done
  db -q -v "list=$list" <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(71189001) AS locked \gset
WITH first AS (
  INSERT INTO km.installation_imports(name) VALUES ('sources') ON CONFLICT DO NOTHING RETURNING name
)
INSERT INTO km.source_releases(tenant_id,provider,enabled)
SELECT o.tenant_id,p.provider,true FROM km.organizations o, first,
  (VALUES ('github'),('gcs'),('drive')) p(provider)
WHERE o.tenant_id::text = ANY(string_to_array(:'list',',')) AND o.state<>'closed'
ON CONFLICT DO NOTHING;
COMMIT;
SQL
}

# Emergency use. The screen and these commands change the same state.
sources_change() {
  local organization connector changed
  # A suspended organization can only have its connectors turned off.
  organization="$(ai_organization "${2:-}" "$([[ "$1" == true ]] || echo suspended)")"
  for connector in ${3:-github gcs drive}; do
    [[ "$connector" =~ ^(github|gcs|drive)$ ]] || { echo 'Conector inválido. Use github, gcs ou drive.' >&2; return 1; }
    changed="$(db -Atc "SELECT km.control_source_release('$organization','$connector',$1)")"
    [[ -n "$changed" ]] || { echo 'Não foi possível mudar este conector' >&2; return 1; }
    if [[ "$1" == true ]]; then echo "$connector: ligado para $organization"; else
      echo "$connector: desligado para $organization. O que veio dele deixa de aparecer nas respostas."
    fi
  done
}

sources_status() {
  db -Atc "SELECT tenant_id||': '||provider||CASE WHEN enabled THEN ' ligado' ELSE ' desligado' END||', '||connections||' conexões' FROM km.control_source_overview()"
  compose ps --all sources
  if scanner_included; then compose ps --all scanner scanner-update; fi
}

upgrade() {
  local snapshot
  prerequisites
  [[ -s "$env_file" ]] || { echo 'Use o arquivo de ambiente original' >&2; return 1; }
  [[ -n "$(compose ps --all -q api)" ]] || {
    echo 'Identifique o projeto Compose original antes de atualizar' >&2
    return 1
  }
  snapshot="$(snapshot_dir "${1:-}")"
  node scripts/manifest.mjs verify "$snapshot"
  setup
}

diagnose() {
  compose ps --all
  compose exec -T api node -e '
    fetch("http://127.0.0.1:3000/readyz").then(r => { if (!r.ok) process.exit(1) });
  '
  compose exec -T worker node -e '
    fetch("http://127.0.0.1:3001/readyz").then(r => { if (!r.ok) process.exit(1) });
  '
  compose exec -T web node -e '
    fetch("http://127.0.0.1:8080/").then(r => { if (!r.ok) process.exit(1) });
  '
  compose exec -T api node -e '
    const { statSync } = require("node:fs");
    for (const name of ["KM_RAG_MODEL_SOCKET", "KM_INGEST_EMBED_SOCKET", "KM_CLAMD_SOCKET", "KM_PRIVATE_PROOF_SOCKET"]) {
      const socket = process.env[name];
      if (!socket) continue;
      try {
        if (!statSync(socket).isSocket()) throw new Error();
        console.log(name + ": socket disponível");
      } catch {
        console.warn(name + ": socket indisponível; confira a configuração da integração");
      }
    }
  '
  db -Atc "SELECT 'Migração aplicada: ' || max(version) FROM km.migrations"
  echo 'Serviços prontos. Para validar identidade, Wiki, Chat e IA, siga o diagnóstico no README.'
}

bootstrap() {
  local name="${1:-}" email="${2:-}" display="${3:-}" plain encoded organization member
  local deployment="${KM_DEPLOYMENT_MODE:-shared}" workspace="${4:-}"
  [[ -z "$workspace" || "$workspace" == "--workspace" ]]
  [[ "$deployment" == shared || "$deployment" == dedicated ]]
  [[ -n "$name" && "$email" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ && -n "$display" ]]
  if [[ -t 0 ]]; then
    read -r -s -p "Senha inicial (mínimo 12 caracteres): " plain
    echo >&2
  else
    read -r plain
  fi
  encoded="$(printf '%s' "$plain" | compose exec -T api node /app/api/dist/identity/hash-password.js)"
  unset plain
  organization="$(node -e 'console.log(require("node:crypto").randomUUID())')"
  member="$(node -e 'console.log(require("node:crypto").randomUUID())')"
  db -q -v "organization=$organization" -v "member=$member" -v "name=$name" -v "email=$email" -v "display=$display" -v "encoded=$encoded" -v "deployment=$deployment" -v "workspace=$workspace" <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(71189002) AS acquired \gset
INSERT INTO km.deployment_identity (singleton,mode) VALUES (true,:'deployment') ON CONFLICT DO NOTHING;
SELECT mode=:'deployment' AND dedicated_tenant IS NULL AS permitted FROM km.deployment_identity WHERE singleton \gset
\if :permitted
\else
  DO $$ BEGIN RAISE EXCEPTION 'Deployment mode mismatch or dedicated tenant already provisioned'; END $$;
\endif
INSERT INTO km.organizations (tenant_id,name) VALUES (:'organization',:'name');
UPDATE km.deployment_identity SET dedicated_tenant=:'organization' WHERE mode='dedicated';
INSERT INTO km.memberships (tenant_id,id,email,name,password_hash,admin)
VALUES (:'organization',:'member',lower(:'email'),:'display',:'encoded',true);
SELECT km.seed_identity_roles(:'organization'::uuid) AS seeded \gset
SELECT :'workspace'='--workspace' AS with_workspace \gset
\if :with_workspace
  \ir /km-infra/workspace-grant.sql
\endif
INSERT INTO km.identity_audit (tenant_id,actor_id,action,resource_id,outcome)
VALUES (:'organization',:'member','identity.organization-provisioned',:'organization','success');
COMMIT;
SQL
  printf '{"tenant":"%s","member":"%s"}\n' "$organization" "$member"
}

workspace_grant() {
  local organization="${1:-}" email="${2:-}"
  [[ -n "$organization" && -n "$email" ]]
  db -q -v "organization=$organization" -v "email=$email" <<'SQL'
BEGIN;
SELECT id AS member FROM km.memberships
WHERE tenant_id=:'organization' AND email=lower(:'email') AND admin AND state='active' \gset
\ir /km-infra/workspace-grant.sql
COMMIT;
SQL
}

snapshot_dir() {
  [[ -n "${1:-}" ]] || { echo 'Informe DIR=<diretório>' >&2; return 1; }
  node -e 'console.log(require("node:path").resolve(process.argv[1]))' "$1"
}

wiki_retention() {
  local expired
  expired="$(db -Atq -f /km-infra/wiki-retention.sql)"
  printf '%s\n' "$expired" | storage prune
}
# Without DIR, the same backup as the screen, with the system in use.
backup_now() {
  local job row state='' stage last='' alive absent=0
  job="$(db -Atc "SELECT km.control_backup_request('command')")"
  [[ -n "$job" ]] || { echo 'Crie antes a chave de recuperação em Plataforma > Backups' >&2; return 1; }
  while true; do
    row="$(db -Atc "SELECT state||'|'||coalesce(stage,'')||'|'||coalesce(problem,'')||'|'||(SELECT coalesce(seen_at>now()-interval '60 seconds',false) FROM km.maintenance_settings) FROM km.maintenance_jobs WHERE id='$job'")"
    IFS='|' read -r state stage problem alive <<< "$row"
    [[ "$stage" == "$last" || -z "$stage" ]] || { echo "Etapa: $stage"; last="$stage"; }
    case "$state" in
      done) echo "Backup pronto e conferido: $backup_dir/files/$job.kmbackup"; return 0 ;;
      failed) echo "O backup falhou: $problem" >&2; return 1 ;;
    esac
    # It may be starting. After that, waiting would only block make start.
    if [[ "$alive" == true ]]; then absent=0; else absent=$((absent + 1)); fi
    if ((absent > 30)); then
      echo 'O serviço de backup não está respondendo. Execute make start: o pedido continua na fila.' >&2
      return 1
    fi
    sleep 1
  done
}
backup() (
  if [[ -z "${1:-}" ]]; then backup_now; return; fi
  local dir scratch started
  dir="$(snapshot_dir "${1:-}")"
  [[ ! -e "$dir" && ! -L "$dir" ]] || { echo 'O destino do backup deve ser novo' >&2; return 1; }
  local api_id
  api_id="$(compose ps -q api)"
  [[ -n "$api_id" ]] || { echo 'Inicie o ambiente antes do backup' >&2; return 1; }
  compose exec -T api node -e 'fetch("http://127.0.0.1:3000/readyz").then(r => { if (!r.ok) process.exit(1) })'
  scratch="$(mktemp -d "${dir}.partial.XXXXXX")"
  started="$(date +%s)"
  trap 'rm -rf -- "$scratch"; compose up -d --no-build "${application[@]}" >/dev/null' EXIT
  resolve_access_context
  compose stop "${application[@]}"
  verify_fixture
  compose exec -T db pg_dump -Fc -U km_bootstrap -d km > "$scratch/database.dump"
  db -Atc "SELECT tenant_id::text||'/'||id::text FROM km.wiki_attachments WHERE object_size IS NOT NULL UNION ALL SELECT tenant_id::text||'/'||id::text FROM km.knowledge_uploads" | storage reconcile
  storage snapshot > "$scratch/storage.json"
  node scripts/manifest.mjs create "$scratch"
  node scripts/manifest.mjs verify "$scratch"
  mv "$scratch" "$dir"
  trap - EXIT
  compose up -d --wait --no-build "${application[@]}"
  echo "Backup concluído em $(( $(date +%s) - started )) s"
)

# A backup made by the screen: one encrypted file with everything.
restore_file() {
  local identity
  local unpack=(compose run --rm --no-deps -T)
  identity="$("${unpack[@]}" -v "$1:/backup.kmbackup:ro" maintenance node worker/dist/maintenance/unpack.js /backup.kmbackup < "$2")" || return 1
  [[ "$identity" =~ ^[^[:space:]\"\'\$#]+$ ]] || { echo 'O backup não trouxe a chave das credenciais guardadas' >&2; return 1; }
  # The place is empty, so nothing depends on the key it had.
  IDENTITY="$identity" node -e '
    const { readFileSync, writeFileSync } = require("node:fs");
    const [path] = process.argv.slice(1);
    const rest = readFileSync(path, "utf8").split("\n").filter((line) => line && !line.startsWith("KM_IDENTITY_KEY="));
    writeFileSync(path, [...rest, "KM_IDENTITY_KEY=" + process.env.IDENTITY, ""].join("\n"));
  ' "$env_file" || return 1
  "${unpack[@]}" maintenance cat /var/lib/km-maintenance/restore.dump |
    compose exec -T db pg_restore --exit-on-error --single-transaction -U km_bootstrap -d km || return 1
  "${unpack[@]}" maintenance rm /var/lib/km-maintenance/restore.dump /var/lib/km-maintenance/restoring
}

restore() {
  local dir started
  dir="$(snapshot_dir "${1:-}")"
  started="$(date +%s)"
  local key=''
  if [[ -f "$dir" ]]; then
    key="$(snapshot_dir "${2:-}")" || { echo 'Informe KEY=<arquivo com a chave de recuperação>' >&2; return 1; }
    [[ -s "$key" ]] || { echo 'O arquivo da chave de recuperação está vazio' >&2; return 1; }
    maintenance_included || { echo 'Retire COMPOSE_FILE antes de recuperar este backup' >&2; return 1; }
  fi
  prerequisites
  [[ "$COMPOSE_PROJECT_NAME" != knowledge-manager ]] || { echo 'Use um projeto Compose descartável e distinto' >&2; return 1; }
  initialize_env
  # Refuse an existing installation before modifying any state.
  local existing
  existing="$(compose ps --all -q)"
  if [[ -n "$existing" ]]; then
    echo 'A restauração requer um projeto descartável sem containers existentes' >&2
    return 1
  fi
  build_images
  compose up -d --wait --no-build db redis
  [[ "$(db -Atc "SELECT to_regnamespace('km') IS NULL")" == t ]] || {
    echo 'O banco de destino precisa estar vazio' >&2; return 1;
  }
  storage maintenance
  maintenance_role
  if [[ -n "$key" ]]; then
    restore_file "$dir" "$key" || {
      # This place was empty. Nothing stays open, and another attempt can follow.
      compose run --rm --no-deps -T maintenance node worker/dist/maintenance/unpack.js --clear ||
        echo 'Não foi possível limpar a tentativa. Remova os volumes deste projeto de recuperação.' >&2
      compose rm -sf >/dev/null
      echo 'Nada foi restaurado. Corrija o problema e repita o comando.' >&2
      return 1
    }
  else
    node scripts/manifest.mjs verify "$dir"
    storage restore < "$dir/storage.json"
    compose exec -T db pg_restore --exit-on-error --single-transaction -U km_bootstrap -d km < "$dir/database.dump"
  fi
  migrate
  # That list is of the files of the other place.
  db -q -c 'DELETE FROM km.backups; DELETE FROM km.maintenance_jobs'
  db -f /km-infra/restore-identity.sql
  verify_fixture
  storage complete-restore
  resolve_access_context
  if maintenance_included; then
    maintenance_key
    compose up -d --no-build maintenance
  fi
  compose up -d --wait --no-build api worker web
  echo "Restauração concluída em $(( $(date +%s) - started )) s"
}

# After a whole restore, every company is suspended, the operator's own too.
# This opens the first one, and the operator reactivates the others on the screen.
reactivate() {
  local org="${1:-}" changed
  [[ "$org" =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]] || { echo 'Informe ORG=<id da empresa>' >&2; return 1; }
  changed="$(db -At -c "SELECT km.control_lifecycle('$org','active',NULL)")"
  # Late payment, only in test companies, is another reason and stays.
  [[ "$changed" == t && "$(db -At -c "SELECT state FROM km.organizations WHERE tenant_id='$org'")" == active ]] || {
    echo 'A empresa não foi reativada: ela não existe, já está ativa ou segue suspensa por falta de pagamento' >&2; return 1;
  }
  echo 'Empresa reativada. As pessoas entram de novo. Confira pessoas e acessos: valem os da data do backup.'
}

command="${1:-}"
shift || true
case "$command" in
  setup|upgrade|start|stop|smoke|backup|restore|bootstrap|workspace-grant|wiki-retention|editor-maintenance|ai-enable|ai-disable|sources-enable|sources-disable|reactivate)
    [[ "$COMPOSE_PROJECT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo 'Projeto Compose inválido' >&2; exit 1; }
    lock="${TMPDIR:-/tmp}/km-compose-$COMPOSE_PROJECT_NAME.lock"
    if command -v flock >/dev/null; then
      exec 9>"$lock.flock"
      flock -n 9 || { echo 'Outra operação está ativa para este projeto' >&2; exit 1; }
    else
      mkdir "$lock" || { echo 'Outra operação está ativa para este projeto' >&2; exit 1; }
      trap 'rmdir "$lock"' EXIT
      trap 'exit 130' INT
      trap 'exit 143' TERM
    fi
    ;;
esac
case "$command" in
  setup) setup ;;
  upgrade) upgrade "$@" ;;
  diagnose) diagnose ;;
  bootstrap) bootstrap "$@" ;;
  workspace-grant) workspace_grant "$@" ;;
  start) initialize start ;;
  stop) compose stop; ai_bridge_stop ;;
  ai-enable) ai_enable "$@" ;;
  ai-disable) ai_disable "$@" ;;
  ai-status) ai_status ;;
  sources-enable) sources_change true "$@" ;;
  sources-disable) sources_change false "$@" ;;
  sources-status) sources_status ;;
  status) compose ps --all ;;
  logs) compose logs --no-color "$@" ;;
  doctor) prerequisites ;;
  smoke) bash scripts/smoke.sh ;;
  backup) backup "$@" ;;
  wiki-retention) wiki_retention ;;
  editor-maintenance) db -f /km-infra/editor-maintenance.sql ;;
  restore) restore "$@" ;;
  reactivate) reactivate "$@" ;;
  *) echo 'Operação desconhecida' >&2; exit 1 ;;
esac
