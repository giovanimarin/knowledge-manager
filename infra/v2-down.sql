\set ON_ERROR_STOP on
BEGIN;
SELECT pg_advisory_xact_lock(71189001);
-- The isolated lab runs rollback with the bootstrap operator; the runtime role lacks DDL.
ALTER TABLE IF EXISTS km.conversation_turns DROP COLUMN IF EXISTS channel_link_id;
DROP TRIGGER IF EXISTS channel_publication_notice ON km.editor_outbox;
DROP FUNCTION IF EXISTS km.channel_publication_notice();
DROP TRIGGER IF EXISTS channel_ingest_notice ON km.ingest_jobs;
DROP FUNCTION IF EXISTS km.channel_ingest_notice();
DROP FUNCTION IF EXISTS km.record_channel_notice(uuid,uuid,text,text,boolean,uuid);
DROP FUNCTION IF EXISTS km.channel_due_tenants();
DROP FUNCTION IF EXISTS km.channel_notice_due(timestamptz,text,text,smallint,smallint);
DROP POLICY IF EXISTS control_migration_owner ON km.organizations;
DROP POLICY IF EXISTS control_migration_owner ON km.memberships;
DROP POLICY IF EXISTS control_migration_owner ON km.identity_roles;
DROP POLICY IF EXISTS control_migration_owner ON km.session_families;
DROP POLICY IF EXISTS control_migration_owner ON km.channel_links;
DROP POLICY IF EXISTS control_migration_owner ON km.identity_audit;
DROP POLICY IF EXISTS control_migration_owner ON km.proofs;
DROP POLICY IF EXISTS control_migration_owner ON km.wiki_attachments;
DROP FUNCTION IF EXISTS km.control_convert_trial(uuid);
DROP FUNCTION IF EXISTS km.control_tenants(uuid);
DROP FUNCTION IF EXISTS km.control_quota(uuid,integer,bigint);
DROP TRIGGER IF EXISTS control_membership_quota ON km.memberships;
DROP FUNCTION IF EXISTS km.control_membership_quota();
DROP FUNCTION IF EXISTS km.control_provision(text,uuid,text,uuid,text,text,text,text,text,text,text);
DROP FUNCTION IF EXISTS km.seed_identity_roles(uuid);
DROP TABLE IF EXISTS km.control_provision_requests,km.tenant_entitlements;
DROP FUNCTION IF EXISTS km.control_lifecycle(uuid,text,uuid);
DROP TABLE IF EXISTS km.organization_branding;
DROP TABLE IF EXISTS km.teams_routes;
DROP TABLE IF EXISTS km.channel_delivery_attempts,km.channel_contribution_proofs,km.notification_follows,km.channel_media_usage,km.channel_notification_targets,km.channel_confirmations,km.channel_threads,km.channel_outbox,km.channel_notifications,km.notification_preferences,km.channel_inbox,
  km.channel_links,km.channel_installations;
DELETE FROM km.migrations WHERE version IN (23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40);
DROP TABLE IF EXISTS km.conversation_exports,km.conversation_shares,km.conversation_attachments,km.conversation_turns,km.conversations;
DROP TABLE IF EXISTS km.knowledge_model_budget, km.knowledge_usage_daily, km.knowledge_evaluation_runs, km.knowledge_instruction_revisions, km.knowledge_model_profiles;
DROP INDEX IF EXISTS km.ingest_objects_by_page;
DROP TABLE IF EXISTS km.ingest_profiles, km.ingest_signals, km.ingest_origin_acl;
DROP FUNCTION IF EXISTS km.ingest_register_profile();
DROP VIEW IF EXISTS km.ingest_eligible;
DROP VIEW IF EXISTS km.ingest_clean_files;
DROP TRIGGER IF EXISTS ingest_freeze_files ON km.editor_publications;
DROP FUNCTION IF EXISTS km.ingest_freeze_files();
DROP TABLE IF EXISTS km.ingest_publication_files;
DROP TRIGGER IF EXISTS ingest_capture ON km.editor_outbox;
DROP FUNCTION IF EXISTS km.ingest_capture();
DROP TABLE IF EXISTS km.ingest_sync_receipts, km.ingest_objects, km.ingest_sources;
DROP TABLE IF EXISTS km.ingest_chunks, km.ingest_generations, km.ingest_vectors, km.ingest_jobs, km.ingest_origin_denials, km.ingest_tenants;
DROP TABLE IF EXISTS km.editor_outbox, km.editor_publications, km.editor_reviews, km.editor_space_policy, km.editor_versions, km.editor_receipts, km.editor_states;
DROP TABLE IF EXISTS km.wiki_uploads, km.wiki_settings, km.wiki_tombstones, km.wiki_transfer_jobs, km.wiki_attachments, km.wiki_templates, km.wiki_comments, km.wiki_relations, km.wiki_pages, km.wiki_spaces;
DELETE FROM km.migrations WHERE version IN (4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20);
DROP FUNCTION IF EXISTS km.worker_reserve(uuid,timestamptz), km.worker_change(uuid,timestamptz,boolean);
DROP TABLE IF EXISTS km.worker_slots, km.worker_attempts, km.worker_jobs, km.worker_policy;
DELETE FROM km.migrations WHERE version = 3;
DROP TRIGGER IF EXISTS identity_keep_emergency ON km.memberships;
DROP FUNCTION IF EXISTS km.protect_sso_emergency();
DROP FUNCTION km.member_requires_mfa(uuid,uuid);
ALTER TABLE km.session_families DROP COLUMN IF EXISTS external_identity_id;
ALTER TABLE km.proofs DROP COLUMN IF EXISTS external_identity_id;
DROP VIEW IF EXISTS km.effective_group_members;
DROP TABLE IF EXISTS km.sso_attempts,km.sso_replays,km.federated_group_members,km.external_identities,km.idp_connections;
DELETE FROM km.migrations WHERE version IN (21,22);
DROP TABLE km.deployment_identity, km.privacy_requests, km.identity_audit, km.identity_grants, km.service_tokens,
  km.service_clients, km.identity_resources, km.identity_roles, km.identity_group_members,
  km.identity_group_edges, km.identity_groups, km.identity_limits, km.proofs,
  km.spent_refresh, km.session_families, km.memberships, km.organizations;
DELETE FROM km.migrations WHERE version = 2;
COMMIT;
