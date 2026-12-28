import { connectorEnabled } from "@km/foundation";
import { verifyPrivate, type PrivateScope } from "./private-proof.js";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "@km/foundation";
import { EditorStore } from "../editor/store.js";
import { IdentityError, id, input, string } from "../identity/security.js";
import { audit } from "../identity/sessions.js";
import {
  manageConnection,
  quarantineConnection,
  runnerCredential,
  type Connection,
} from "./connection.js";
import { Lifecycle } from "../editor/lifecycle.js";
import { Wiki } from "../wiki/wiki.js";

const missing = () => new IdentityError(404);
const invalid = () => new IdentityError(400);

export async function sources(
  store: EditorStore,
  method: string,
  path: string,
  body: Record<string, unknown>,
  query: URLSearchParams,
) {
  const prefix = "/v1/ingestion/sources";
  if (path === prefix && method === "GET") {
    const { rows } = await sql<{
      id: string;
      title: string;
      space_id: string;
      provider: string | null;
    }>`select s.id,s.title,s.space_id,s.provider from km.ingest_sources s
       join km.wiki_spaces w on (w.tenant_id,w.id)=(s.tenant_id,s.space_id)
       where s.revoked_at is null and not s.direct and w.deleted_batch is null
       order by s.title,s.id limit 100`.execute(store.tx);
    const allowed = [];
    for (const row of rows) {
      if (
        (await store.can("knowledge.govern", row.space_id)) &&
        (await store.can("content.acl.manage", row.space_id))
      )
        allowed.push({ id: row.id, title: row.title, provider: row.provider });
    }
    return allowed;
  }
  if (path === prefix && method === "POST") {
    const space = id(body.spaceId),
      source = randomUUID();
    await store.require("knowledge.govern", space);
    await store.require("content.acl.manage", space);
    await sql`insert into km.ingest_sources(tenant_id,id,space_id,title)
      values(${store.tenant},${source},${space},${string(body.title)})`.execute(
      store.tx,
    );
    await audit(
      store.tx,
      store.tenant,
      store.member,
      "ingestion.source.create",
      "success",
      space,
    );
    return { id: source };
  }
  const request =
    /^\/v1\/ingestion\/sources\/([^/]+)(?:\/(sync|objects|connection|signals|credential|quarantine))?$/.exec(
      path,
    );
  if (!request) throw missing();
  const source = id(request[1]);
  if (method !== "GET") await store.lock();
  const connection = (
    await sql<Connection>`select s.space_id,s.cursor,s.native_cursor,s.provider,s.credential_version,s.revoked_at,s.runner_id,s.principal_mapping,s.target from km.ingest_sources s
    join km.wiki_spaces w on (w.tenant_id,w.id)=(s.tenant_id,s.space_id)
    where s.id=${source} and not s.direct and w.deleted_batch is null`.execute(
      store.tx,
    )
  ).rows[0];
  if (!connection) throw missing();
  await store.require("knowledge.govern", connection.space_id);
  if (request[2] === "connection")
    return manageConnection(store, source, connection, method, body);
  if (connection.revoked_at) throw missing();
  if (method === "POST" && request[2] === "quarantine")
    return quarantineConnection(store, source, connection, body);
  if (!connectorEnabled(connection.provider)) throw missing();
  if (request[2] === "credential" && method === "POST")
    return runnerCredential(store, source, connection);
  if (
    method === "POST" &&
    connection.runner_id &&
    (store.actor.kind !== "service" ||
      store.actor.service.id !== connection.runner_id)
  )
    throw missing();
  if (method === "GET" && request[2] === "signals") {
    await store.require("content.acl.manage", connection.space_id);
    return (
      await sql`select delivery,received_at from km.ingest_signals
      where source_id=${source} and credential_version=${connection.credential_version} and processed_at is null
      order by received_at,delivery limit 100`.execute(store.tx)
    ).rows;
  }
  if (method === "GET" && request[2] === "objects") {
    const next = query.get("after");
    if (next !== null) string(next, 400);
    const found = (
      await sql<{
        page_id: string | null;
        remote_key: string;
        version: string;
        state: string;
      }>`
      select remote_key,version,state,page_id from km.ingest_objects where source_id=${source} and (${next}::text is null or remote_key>${next}::text)
      order by remote_key limit 101`.execute(store.tx)
    ).rows;
    const safe = [];
    for (const row of found.slice(0, 100)) {
      if (
        row.page_id &&
        !(
          store.actor.kind === "service" &&
          store.actor.service.id === connection.runner_id
        ) &&
        !(await store.can("content.read", row.page_id))
      )
        throw missing();
      safe.push(row);
    }
    return {
      cursor: connection.cursor,
      ...(connection.provider
        ? {
            nativeCursor: connection.native_cursor,
            credentialVersion: connection.credential_version,
          }
        : {}),
      objects: safe,
      after: found.length > 100 ? found[99]?.remote_key : null,
    };
  }
  if (method !== "POST" || request[2] !== "sync") throw missing();
  await store.require("content.acl.manage", connection.space_id);
  const batch = id(body.id),
    cursor = string(body.nextCursor, 512);
  const expected = body.cursor == null ? null : string(body.cursor, 512);
  if (expected === cursor) throw invalid();
  if (
    connection.provider &&
    body.credentialVersion !== connection.credential_version
  )
    throw new IdentityError(409);
  const checkpoint =
    body.nativeCheckpoint == null ? null : input(body.nativeCheckpoint);
  if (checkpoint && !connection.provider) throw invalid();
  const nativeBefore =
    checkpoint?.before == null ? null : string(checkpoint.before, 4096);
  const nativeAfter = checkpoint ? string(checkpoint.after, 4096) : null;
  const signals = body.signals == null ? [] : body.signals;
  if (
    !Array.isArray(signals) ||
    signals.length > 100 ||
    (signals.length && !connection.provider)
  )
    throw invalid();
  const deliveries = [...new Set(signals.map(id))];
  const entries = body.entries;
  if (!Array.isArray(entries) || entries.length > 50) throw invalid();
  if (
    entries.length > 1 &&
    entries.some((entry) => input(entry).aclEvidence === "native-private")
  )
    throw invalid();
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        expected,
        cursor,
        entries,
        nativeBefore,
        nativeAfter,
        deliveries,
      }),
    )
    .digest("hex");
  const earlier = (
    await sql<{
      digest: string;
      count: number;
    }>`select digest,count from km.ingest_sync_receipts where source_id=${source} and id=${batch}`.execute(
      store.tx,
    )
  ).rows[0];
  if (earlier) {
    if (earlier.digest !== digest) throw new IdentityError(409);
    return { id: batch, count: earlier.count, replayed: true };
  }
  if (
    connection.cursor !== expected ||
    (checkpoint && connection.native_cursor !== nativeBefore)
  )
    throw new IdentityError(409);
  const wiki = new Wiki(store.tx, store.tenant, store.actor);
  const seen = new Set<string>();
  for (const raw of entries) {
    const entry = input(raw);
    const remote = string(entry.remoteKey, 400);
    const version = string(entry.version, 200);
    if (seen.has(remote)) throw invalid();
    seen.add(remote);
    if (entry.operation !== "upsert" && entry.operation !== "delete")
      throw invalid();
    const prior = (
      await sql<{
        page_id: string | null;
        version: string;
        state: string;
        proof_mode: string | null;
        proof_required: boolean;
      }>`select i.page_id,i.version,i.state,i.proof_required,a.proof_mode from km.ingest_objects i
       left join km.ingest_origin_acl a on (a.tenant_id,a.page_id)=(i.tenant_id,i.page_id)
       where i.source_id=${source} and i.remote_key=${remote}`.execute(store.tx)
    ).rows[0];
    const native = entry.nativePrincipals;
    const mapped = connection.principal_mapping;
    const verified =
      !connection.runner_id ||
      (mapped.length > 0 &&
        Array.isArray(native) &&
        native.length === mapped.length &&
        new Set(native).size === native.length &&
        native.every((principal) =>
          mapped.some(({ remote }) => remote === principal),
        ));
    // These adapters currently have no trusted private entitlement verifier.
    // A mapped local member only identifies the ACL intersection.
    const proofRequired =
      prior?.proof_required || entry.aclEvidence === "native-private";
    const supportedEvidence =
      !proofRequired &&
      connection.provider !== "notion" &&
      (!["s3", "gcs"].includes(connection.provider ?? "") ||
        (!!connection.runner_id &&
          entry.aclEvidence === "public-object-version" &&
          (connection.provider === "s3"
            ? /^"[^"\r\n]{1,100}"$/.test(version)
            : /^[0-9]{1,24}$/.test(version))));
    const privateProvider =
      connection.provider === "notion" ||
      connection.provider === "s3" ||
      connection.provider === "gcs"
        ? connection.provider
        : null;
    let privateAllowed = false;
    if (
      entry.operation === "upsert" &&
      entry.acl === "mapped-space" &&
      entry.aclEvidence === "native-private" &&
      verified &&
      privateProvider &&
      connection.runner_id &&
      connection.target &&
      mapped.length <= 8
    ) {
      const policy = async () =>
        (
          await sql<{
            epoch: string;
          }>`select policy_epoch::text as epoch from km.organizations
        where tenant_id=${store.tenant} and state='active'`.execute(store.tx)
        ).rows[0]?.epoch;
      const epoch = await policy();
      if (epoch) {
        const base: Omit<PrivateScope, "member" | "principal"> = {
          tenant: store.tenant,
          source,
          provider: privateProvider,
          target: connection.target,
          object: remote,
          version,
          policy: epoch,
          credentialVersion: connection.credential_version,
        };
        const decisions = await Promise.all(
          mapped.map(({ remote: principal, member }) =>
            verifyPrivate({
              ...base,
              principal,
              member,
            } satisfies PrivateScope),
          ),
        );
        privateAllowed = decisions.every(Boolean) && epoch === (await policy());
      }
    }
    const state =
      entry.operation === "delete"
        ? "deleted"
        : entry.acl === "mapped-space" &&
            verified &&
            (supportedEvidence || privateAllowed)
          ? "draft"
          : "quarantine";
    let page = prior?.page_id ?? null;
    if (
      page &&
      prior?.proof_mode === "native-private" &&
      (!privateAllowed || state !== "draft" || prior.version !== version)
    ) {
      await new Lifecycle(store).withdraw(page);
      await sql`insert into km.ingest_origin_denials(tenant_id,page_id) values(${store.tenant},${page}) on conflict do nothing`.execute(
        store.tx,
      );
      page = null;
    }
    if (page && privateAllowed && prior?.proof_mode !== "native-private") {
      await new Lifecycle(store).withdraw(page);
      await sql`insert into km.ingest_origin_denials(tenant_id,page_id) values(${store.tenant},${page}) on conflict do nothing`.execute(
        store.tx,
      );
      page = null;
    }
    if (state !== "draft" && page) {
      const live = (
        await sql`select 1 from km.wiki_pages where id=${page} and deleted_batch is null`.execute(
          store.tx,
        )
      ).rows.length;
      if (live)
        await wiki.dispatch(
          "DELETE",
          "/v1/wiki/pages/" + page,
          {},
          new URLSearchParams(),
        );
      await sql`insert into km.ingest_origin_denials(tenant_id,page_id) values(${store.tenant},${page}) on conflict do nothing`.execute(
        store.tx,
      );

      page = null;
    }
    if (state === "draft" && (!page || prior?.version !== version)) {
      const title = string(entry.title),
        content = entry.content === "" ? "" : string(entry.content, 50000);
      const live = page
        ? (
            await sql<{
              revision: number;
            }>`select revision from km.wiki_pages where id=${page} and deleted_batch is null`.execute(
              store.tx,
            )
          ).rows[0]
        : undefined;
      if (live && page) {
        await new Lifecycle(store).withdraw(page);
        await wiki.dispatch(
          "PATCH",
          "/v1/wiki/pages/" + page,
          { title, content, revision: live.revision },
          new URLSearchParams(),
        );
      } else {
        const created = (await wiki.dispatch(
          "POST",
          "/v1/wiki/pages",
          { spaceId: connection.space_id, title, content },
          new URLSearchParams(),
        )) as { id: string };
        page = created.id;
      }
    }
    if (page && state === "draft" && connection.runner_id)
      await sql`insert into km.ingest_origin_acl(tenant_id,page_id,source_id,member_ids,proof_mode)
        values(${store.tenant},${page},${source},${[...new Set(mapped.map(({ member }) => member))]}::uuid[],${privateAllowed ? "native-private" : "existing"})
        on conflict(tenant_id,page_id) do update set member_ids=excluded.member_ids,proof_mode=excluded.proof_mode`.execute(
        store.tx,
      );
    await sql`insert into km.ingest_objects(tenant_id,source_id,remote_key,version,page_id,state,proof_required)
      values(${store.tenant},${source},${remote},${version},${page},${state},${proofRequired})
      on conflict(tenant_id,source_id,remote_key) do update set version=excluded.version,page_id=excluded.page_id,state=excluded.state,proof_required=excluded.proof_required`.execute(
      store.tx,
    );
  }
  if (deliveries.length)
    await sql`update km.ingest_signals set processed_at=now() where source_id=${source}
      and credential_version=${connection.credential_version} and delivery=any(${deliveries}::text[])
      and processed_at is null`.execute(store.tx);
  await sql`update km.ingest_sources set cursor=${cursor},native_cursor=coalesce(${nativeAfter},native_cursor) where id=${source}`.execute(
    store.tx,
  );
  await sql`insert into km.ingest_sync_receipts(tenant_id,source_id,id,digest,count)
    values(${store.tenant},${source},${batch},${digest},${entries.length})`.execute(
    store.tx,
  );
  await audit(
    store.tx,
    store.tenant,
    store.member,
    "ingestion.source.sync",
    "success",
    connection.space_id,
  );
  return { id: batch, count: entries.length, replayed: false };
}
