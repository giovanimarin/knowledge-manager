SELECT pg_advisory_xact_lock(71189044,hashtext(:'organization')) AS locked \gset
WITH added AS (
  INSERT INTO km.identity_grants(tenant_id,id,role_id,member_id,effect)
  SELECT r.tenant_id,gen_random_uuid(),r.id,:'member','allow'
  FROM km.identity_roles r
  WHERE r.tenant_id=:'organization'
    AND r.name IN ('Editor','Administrador de espaço','Gestor de conhecimento')
    AND r.actions <@ ARRAY['content.read','content.comment','content.edit',
      'content.publish','content.acl.manage','knowledge.query','knowledge.govern']
    AND NOT EXISTS (
      SELECT 1 FROM km.identity_grants g
      WHERE g.tenant_id=r.tenant_id AND g.member_id=:'member'
        AND g.role_id=r.id AND g.effect='allow' AND g.resource_id IS NULL
        AND g.valid_until IS NULL AND g.purpose IS NULL AND g.channel IS NULL
    )
  RETURNING id
)
INSERT INTO km.identity_audit(tenant_id,actor_id,action,outcome,resource_id)
SELECT :'organization',NULL,'identity.workspace-roles-granted','success',:'member'
WHERE EXISTS(SELECT 1 FROM added);
