\set ON_ERROR_STOP on
BEGIN;
SELECT pg_advisory_xact_lock(71189001);
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
CREATE SCHEMA IF NOT EXISTS km AUTHORIZATION km_migrate;
SET LOCAL ROLE km_migrate;
CREATE TABLE IF NOT EXISTS km.migrations (version integer PRIMARY KEY, checksum text NOT NULL);
SELECT EXISTS (SELECT 1 FROM km.migrations WHERE version = 1) AS applied, EXISTS (
  SELECT 1 FROM km.migrations WHERE version NOT IN (1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59) OR (version = 1 AND checksum <> :'checksum') OR (version = 2 AND checksum <> :'identity_checksum') OR (version = 3 AND checksum <> :'worker_checksum') OR (version = 4 AND checksum <> :'wiki_checksum') OR (version = 5 AND checksum <> :'wiki_objects_checksum') OR (version = 6 AND checksum <> :'wiki_uploads_checksum') OR (version = 7 AND checksum <> :'editor_checksum') OR (version = 8 AND checksum <> :'ingest_checksum') OR (version = 9 AND checksum <> :'ingest_profiles_checksum') OR (version = 10 AND checksum <> :'ingest_sources_checksum') OR (version = 11 AND checksum <> :'ingest_credentials_checksum') OR (version = 12 AND checksum <> :'ingest_acl_checksum') OR (version = 13 AND checksum <> :'private_proof_checksum') OR (version = 14 AND checksum <> :'knowledge_config_checksum') OR (version = 15 AND checksum <> :'knowledge_usage_checksum') OR (version = 16 AND checksum <> :'knowledge_evidence_checksum') OR (version = 17 AND checksum <> :'knowledge_provider_checksum') OR (version = 18 AND checksum <> :'knowledge_budget_checksum') OR (version = 19 AND checksum <> :'conversation_checksum') OR (version = 20 AND checksum <> :'chat_export_checksum') OR (version = 21 AND checksum <> :'sso_checksum') OR (version = 22 AND checksum <> :'sso_emergency_checksum') OR (version = 23 AND checksum <> :'channels_checksum') OR (version = 24 AND checksum <> :'channel_delivery_checksum') OR (version = 25 AND checksum <> :'channel_threads_checksum') OR (version = 26 AND checksum <> :'notification_schedule_checksum') OR (version = 27 AND checksum <> :'channel_approval_checksum') OR (version = 28 AND checksum <> :'channel_turn_link_checksum') OR (version = 29 AND checksum <> :'channel_targets_checksum') OR (version = 30 AND checksum <> :'channel_media_checksum') OR (version = 31 AND checksum <> :'channel_fence_checksum') OR (version = 32 AND checksum <> :'channel_ops_checksum') OR (version = 33 AND checksum <> :'channel_units_checksum') OR (version = 34 AND checksum <> :'whatsapp_window_checksum') OR (version = 35 AND checksum <> :'whatsapp_retention_checksum') OR (version = 36 AND checksum <> :'teams_route_checksum') OR (version = 37 AND checksum <> :'teams_receipt_checksum') OR (version = 38 AND checksum <> :'control_console_checksum') OR (version = 39 AND checksum <> :'control_provision_checksum') OR (version = 40 AND checksum <> :'control_quota_checksum') OR (version = 41 AND checksum <> :'deployment_requests_checksum') OR (version = 42 AND checksum <> :'public_trial_checksum') OR (version = 43 AND checksum <> :'trial_model_credit_checksum') OR (version = 44 AND checksum <> :'browser_session_checksum') OR (version = 45 AND checksum <> :'direct_sources_checksum') OR (version = 46 AND checksum <> :'restricted_files_checksum') OR (version = 47 AND checksum <> :'knowledge_history_checksum') OR (version = 48 AND checksum <> :'knowledge_gaps_checksum') OR (version = 49 AND checksum <> :'gap_authors_checksum') OR (version = 50 AND checksum <> :'large_files_checksum') OR (version = 51 AND checksum <> :'short_vectors_checksum') OR (version = 52 AND checksum <> :'local_ai_checksum') OR (version = 53 AND checksum <> :'source_releases_checksum') OR (version = 54 AND checksum <> :'backups_checksum') OR (version = 55 AND checksum <> :'backup_schedule_checksum') OR (version = 56 AND checksum <> :'recovery_checksum') OR (version = 57 AND checksum <> :'restore_checksum') OR (version = 58 AND checksum <> :'billing_checksum') OR (version = 59 AND checksum <> :'late_payment_checksum')
) AS incompatible \gset
\if :incompatible
  DO $$ BEGIN RAISE EXCEPTION 'Unsupported migration version or checksum'; END $$;
\endif
\if :applied
\else
  \ir v1-up.sql
  INSERT INTO km.migrations VALUES (1, :'checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 2) AS identity_applied \gset
\if :identity_applied
\else
  \ir v2-up.sql
  INSERT INTO km.migrations VALUES (2, :'identity_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 3) AS worker_applied \gset
\if :worker_applied
\else
  \ir v3-up.sql
  INSERT INTO km.migrations VALUES (3, :'worker_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 4) AS wiki_applied \gset
\if :wiki_applied
\else
  \ir v4-up.sql
  INSERT INTO km.migrations VALUES (4, :'wiki_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 5) AS wiki_objects_applied \gset
\if :wiki_objects_applied
\else
  \ir v5-up.sql
  INSERT INTO km.migrations VALUES (5, :'wiki_objects_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 6) AS wiki_uploads_applied \gset
\if :wiki_uploads_applied
\else
  \ir v6-up.sql
  INSERT INTO km.migrations VALUES (6, :'wiki_uploads_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 7) AS editor_applied \gset
\if :editor_applied
\else
  \ir v7-up.sql
  INSERT INTO km.migrations VALUES (7, :'editor_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 8) AS ingest_applied \gset
\if :ingest_applied
\else
  \ir v8-up.sql
  INSERT INTO km.migrations VALUES (8, :'ingest_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 9) AS ingest_profiles_applied \gset
\if :ingest_profiles_applied
\else
  \ir v9-up.sql
  INSERT INTO km.migrations VALUES (9, :'ingest_profiles_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 10) AS ingest_sources_applied \gset
\if :ingest_sources_applied
\else
  \ir v10-up.sql
  INSERT INTO km.migrations VALUES (10, :'ingest_sources_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 11) AS ingest_credentials_applied \gset
\if :ingest_credentials_applied
\else
  \ir v11-up.sql
  INSERT INTO km.migrations VALUES (11, :'ingest_credentials_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 12) AS ingest_acl_applied \gset
\if :ingest_acl_applied
\else
  \ir v12-up.sql
  INSERT INTO km.migrations VALUES (12, :'ingest_acl_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 13) AS private_proof_applied \gset
\if :private_proof_applied
\else
  \ir v13-up.sql
  INSERT INTO km.migrations VALUES (13, :'private_proof_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 14) AS knowledge_config_applied \gset
\if :knowledge_config_applied
\else
  \ir v14-up.sql
  INSERT INTO km.migrations VALUES (14, :'knowledge_config_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 15) AS knowledge_usage_applied \gset
\if :knowledge_usage_applied
\else
  \ir v15-up.sql
  INSERT INTO km.migrations VALUES (15, :'knowledge_usage_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 16) AS knowledge_evidence_applied \gset
\if :knowledge_evidence_applied
\else
  \ir v16-up.sql
  INSERT INTO km.migrations VALUES (16, :'knowledge_evidence_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 17) AS knowledge_provider_applied \gset
\if :knowledge_provider_applied
\else
  \ir v17-up.sql
  INSERT INTO km.migrations VALUES (17, :'knowledge_provider_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 18) AS knowledge_budget_applied \gset
\if :knowledge_budget_applied
\else
  \ir v18-up.sql
  INSERT INTO km.migrations VALUES (18, :'knowledge_budget_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 19) AS conversation_applied \gset
\if :conversation_applied
\else
  \ir v19-up.sql
  INSERT INTO km.migrations VALUES (19, :'conversation_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 20) AS chat_export_applied \gset
\if :chat_export_applied
\else
  \ir v20-up.sql
  INSERT INTO km.migrations VALUES (20, :'chat_export_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 21) AS sso_applied \gset
\if :sso_applied
\else
  \ir v21-up.sql
  INSERT INTO km.migrations VALUES (21, :'sso_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 22) AS sso_emergency_applied \gset
\if :sso_emergency_applied
\else
  \ir v22-up.sql
  INSERT INTO km.migrations VALUES (22, :'sso_emergency_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 23) AS channels_applied \gset
\if :channels_applied
\else
  \ir v23-up.sql
  INSERT INTO km.migrations VALUES (23, :'channels_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 24) AS channel_delivery_applied \gset
\if :channel_delivery_applied
\else
  \ir v24-up.sql
  INSERT INTO km.migrations VALUES (24, :'channel_delivery_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 25) AS channel_threads_applied \gset
\if :channel_threads_applied
\else
  \ir v25-up.sql
  INSERT INTO km.migrations VALUES (25, :'channel_threads_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 26) AS notification_schedule_applied \gset
\if :notification_schedule_applied
\else
  \ir v26-up.sql
  INSERT INTO km.migrations VALUES (26, :'notification_schedule_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 27) AS channel_approval_applied \gset
\if :channel_approval_applied
\else
  \ir v27-up.sql
  INSERT INTO km.migrations VALUES (27, :'channel_approval_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 28) AS channel_turn_link_applied \gset
\if :channel_turn_link_applied
\else
  \ir v28-up.sql
  INSERT INTO km.migrations VALUES (28, :'channel_turn_link_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 29) AS channel_targets_applied \gset
\if :channel_targets_applied
\else
  \ir v29-up.sql
  INSERT INTO km.migrations VALUES (29, :'channel_targets_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 30) AS channel_media_applied \gset
\if :channel_media_applied
\else
  \ir v30-up.sql
  INSERT INTO km.migrations VALUES (30, :'channel_media_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 31) AS channel_fence_applied \gset
\if :channel_fence_applied
\else
  \ir v31-up.sql
  INSERT INTO km.migrations VALUES (31, :'channel_fence_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 32) AS channel_ops_applied \gset
\if :channel_ops_applied
\else
  \ir v32-up.sql
  INSERT INTO km.migrations VALUES (32, :'channel_ops_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 33) AS channel_units_applied \gset
\if :channel_units_applied
\else
  \ir v33-up.sql
  INSERT INTO km.migrations VALUES (33, :'channel_units_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 34) AS whatsapp_window_applied \gset
\if :whatsapp_window_applied
\else
  \ir v34-up.sql
  INSERT INTO km.migrations VALUES (34, :'whatsapp_window_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 35) AS whatsapp_retention_applied \gset
\if :whatsapp_retention_applied
\else
  \ir v35-up.sql
  INSERT INTO km.migrations VALUES (35, :'whatsapp_retention_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 36) AS teams_route_applied \gset
\if :teams_route_applied
\else
  \ir v36-up.sql
  INSERT INTO km.migrations VALUES (36, :'teams_route_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version = 37) AS teams_receipt_applied \gset
\if :teams_receipt_applied
\else
  \ir v37-up.sql
  INSERT INTO km.migrations VALUES (37, :'teams_receipt_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=38) AS control_console_applied \gset
\if :control_console_applied
\else
  \ir v38-up.sql
  INSERT INTO km.migrations VALUES (38, :'control_console_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=39) AS control_provision_applied \gset
\if :control_provision_applied
\else
  \ir v39-up.sql
  INSERT INTO km.migrations VALUES (39, :'control_provision_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=40) AS control_quota_applied \gset
\if :control_quota_applied
\else
  \ir v40-up.sql
  INSERT INTO km.migrations VALUES (40, :'control_quota_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=41) AS deployment_requests_applied \gset
\if :deployment_requests_applied
\else
  \ir v41-up.sql
  INSERT INTO km.migrations VALUES (41, :'deployment_requests_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=42) AS public_trial_applied \gset
\if :public_trial_applied
\else
  \ir v42-up.sql
  INSERT INTO km.migrations VALUES (42, :'public_trial_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=43) AS trial_model_credit_applied \gset
\if :trial_model_credit_applied
\else
  \ir v43-up.sql
  INSERT INTO km.migrations VALUES (43, :'trial_model_credit_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=44) AS browser_session_applied \gset
\if :browser_session_applied
\else
  \ir v44-up.sql
  INSERT INTO km.migrations VALUES (44, :'browser_session_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=45) AS direct_sources_applied \gset
\if :direct_sources_applied
\else
  \ir v45-up.sql
  INSERT INTO km.migrations VALUES (45, :'direct_sources_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=46) AS restricted_files_applied \gset
\if :restricted_files_applied
\else
  \ir v46-up.sql
  INSERT INTO km.migrations VALUES (46, :'restricted_files_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=47) AS knowledge_history_applied \gset
\if :knowledge_history_applied
\else
  \ir v47-up.sql
  INSERT INTO km.migrations VALUES (47, :'knowledge_history_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=48) AS knowledge_gaps_applied \gset
\if :knowledge_gaps_applied
\else
  \ir v48-up.sql
  INSERT INTO km.migrations VALUES (48, :'knowledge_gaps_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=49) AS gap_authors_applied \gset
\if :gap_authors_applied
\else
  \ir v49-up.sql
  INSERT INTO km.migrations VALUES (49, :'gap_authors_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=50) AS large_files_applied \gset
\if :large_files_applied
\else
  \ir v50-up.sql
  INSERT INTO km.migrations VALUES (50, :'large_files_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=51) AS short_vectors_applied \gset
\if :short_vectors_applied
\else
  \ir v51-up.sql
  INSERT INTO km.migrations VALUES (51, :'short_vectors_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=52) AS local_ai_applied \gset
\if :local_ai_applied
\else
  \ir v52-up.sql
  INSERT INTO km.migrations VALUES (52, :'local_ai_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=53) AS source_releases_applied \gset
\if :source_releases_applied
\else
  \ir v53-up.sql
  INSERT INTO km.migrations VALUES (53, :'source_releases_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=54) AS backups_applied \gset
\if :backups_applied
\else
  \ir v54-up.sql
  INSERT INTO km.migrations VALUES (54, :'backups_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=55) AS backup_schedule_applied \gset
\if :backup_schedule_applied
\else
  \ir v55-up.sql
  INSERT INTO km.migrations VALUES (55, :'backup_schedule_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=56) AS recovery_applied \gset
\if :recovery_applied
\else
  \ir v56-up.sql
  INSERT INTO km.migrations VALUES (56, :'recovery_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=57) AS restore_applied \gset
\if :restore_applied
\else
  \ir v57-up.sql
  INSERT INTO km.migrations VALUES (57, :'restore_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=58) AS billing_applied \gset
\if :billing_applied
\else
  \ir v58-up.sql
  INSERT INTO km.migrations VALUES (58, :'billing_checksum');
\endif
SELECT EXISTS (SELECT FROM km.migrations WHERE version=59) AS late_payment_applied \gset
\if :late_payment_applied
\else
  \ir v59-up.sql
  INSERT INTO km.migrations VALUES (59, :'late_payment_checksum');
\endif
COMMIT;
