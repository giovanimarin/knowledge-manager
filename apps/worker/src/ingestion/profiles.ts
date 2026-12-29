import {
  sql,
  unhomologatedLineage,
  type TenantTransaction,
} from "@km/foundation";
import { selectEmbedding, type Profile } from "@km/foundation";
export { currentEmbedding } from "@km/foundation";

export async function backfill(
  tx: TenantTransaction,
  tenant: string,
  profile: Profile,
) {
  const embedding = await selectEmbedding(tx, profile, tenant);
  const pending =
    // The origin is checked once for each document, not for each excerpt.
    (
      await sql<{ digest: string; content: string }>`
    with g as materialized (
      select e.tenant_id,e.page_id,e.publication_id from km.ingest_eligible e
      where not ${unhomologatedLineage(tenant, sql`e.page_id`)}
    ) select distinct on (c.digest) c.digest,c.content
    from km.ingest_chunks c join g using (tenant_id,page_id)
    where (c.attachment_id is null or exists (
      select from km.ingest_clean_files f where (f.tenant_id,f.page_id,f.publication_id,f.id)
      =(c.tenant_id,c.page_id,g.publication_id,c.attachment_id)))
    and not exists(select from km.ingest_vectors v
      where (v.tenant_id,v.profile,v.digest)=(c.tenant_id,${embedding.profile},c.digest))
    order by c.digest limit 64
  `.execute(tx)
    ).rows;
  const vectors = [];
  const until = Date.now() + 10000;
  for (const entry of pending) {
    if (vectors.length >= 4 && Date.now() > until) break;
    const vector =
      "[" + (await embedding.vector(entry.content)).join(",") + "]";
    vectors.push({ digest: entry.digest, vector });
  }
  // Source mutations are serialized only during verification and persistence.
  await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
    tx,
  );
  for (const { digest, vector } of vectors)
    await sql`insert into km.ingest_vectors
      select ${tenant},${embedding.profile},${digest},${vector}::public.vector
      where exists(select from km.ingest_chunks c join km.ingest_eligible g using(tenant_id,page_id)
        where c.digest=${digest} and (c.attachment_id is null or exists(
          select from km.ingest_clean_files f where (f.tenant_id,f.page_id,f.publication_id,f.id)
          =(c.tenant_id,c.page_id,g.publication_id,c.attachment_id))))
      on conflict do nothing`.execute(tx);
  if (pending.length) return;
  // Reconciliation removes retired or revoked data before the foreign-key checked swap.
  await sql`delete from km.ingest_generations g where not exists(
    select from km.ingest_eligible e where (e.tenant_id,e.page_id)=(g.tenant_id,g.page_id))`.execute(
    tx,
  );
  await sql`delete from km.ingest_chunks c using km.ingest_generations g
    where (c.tenant_id,c.page_id)=(g.tenant_id,g.page_id) and c.attachment_id is not null
    and not exists(select from km.ingest_clean_files f where (f.tenant_id,f.page_id,f.publication_id,f.id)
      =(c.tenant_id,c.page_id,g.publication_id,c.attachment_id))`.execute(tx);
  await sql`update km.ingest_chunks set profile=${embedding.profile}`.execute(
    tx,
  );
  await sql`update km.ingest_generations set profile=${embedding.profile},indexed_at=now()`.execute(
    tx,
  );
  await sql`update km.ingest_profiles set state='retired' where state='active'`.execute(
    tx,
  );
  await sql`update km.ingest_profiles set state='active',activated_at=now() where version=${profile.version} and state='building'`.execute(
    tx,
  );
}

export async function advanceProfile(tx: TenantTransaction, tenant: string) {
  const building = (
    await sql<Profile>`
    select p.version,p.model,p.dimension from km.ingest_profiles p
    join km.organizations o on o.tenant_id=p.tenant_id and o.state='active' and o.billing_stage<>'read_only'
    where p.state='building' and p.next_at<=now()
  `.execute(tx)
  ).rows[0];
  if (!building) return;
  await sql`savepoint profile_batch`.execute(tx);
  try {
    await backfill(tx, tenant, building);
    await sql`update km.ingest_profiles set attempts=0 where version=${building.version}`.execute(
      tx,
    );
  } catch {
    await sql`rollback to savepoint profile_batch`.execute(tx);
    await sql`update km.ingest_profiles set attempts=attempts+1,
      state=case when attempts>=4 then 'failed' else 'building' end,
      next_at=now()+make_interval(secs=>power(2,attempts)::int)
      where version=${building.version}`.execute(tx);
  }
  await sql`release savepoint profile_batch`.execute(tx);
}
