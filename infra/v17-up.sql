ALTER TABLE km.knowledge_model_profiles
 ADD COLUMN provider text NOT NULL DEFAULT 'ollama'
   CHECK(provider IN ('ollama','openai','anthropic','gemini','azure-openai','bedrock','openai-compatible')),
 ADD COLUMN endpoint_alias text,
 ADD COLUMN credential_ciphertext text,
 ADD COLUMN credential_fingerprint text,
 ADD COLUMN settings jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN scope text NOT NULL DEFAULT 'tenant' CHECK(scope IN ('tenant','space','channel')),
 ADD COLUMN scope_key text NOT NULL DEFAULT '',
 ADD COLUMN restored_from uuid,
 ADD FOREIGN KEY(tenant_id,restored_from) REFERENCES km.knowledge_model_profiles(tenant_id,id),
 ADD CHECK ((credential_ciphertext IS NULL) = (credential_fingerprint IS NULL)),
 ADD CHECK ((scope='tenant' AND scope_key='') OR (scope='channel' AND scope_key='web') OR
   (scope='space' AND scope_key ~ '^[0-9a-f-]{36}$'));

DROP INDEX km.knowledge_one_active_model;
CREATE UNIQUE INDEX knowledge_one_active_model ON km.knowledge_model_profiles (tenant_id,scope,scope_key)
 WHERE state='active';
