import { sql, type TenantTransaction } from "@km/foundation";
import { extract, type Attachment } from "./extract.js";
import { storedSlices } from "./readings.js";
import type { Block } from "./segments.js";

type Part = {
  section: string[];
  content: string;
  attachment_id: string | null;
};

// JSON refuses a null character and half of a character pair, which a damaged
// file may contain.
const clean = (text: string) => text.toWellFormed().replaceAll("\0", "");

// Whole passages, without the overlap that search needs.
export function parts(blocks: Block[], attachments: Set<string>): Part[] {
  let heading: string[] = [];
  return blocks.flatMap((block) => {
    if (block.kind === "heading") heading = [block.text.trim()];
    const attachment_id = attachments.has(block.id) ? block.id : null;
    const symbols = Array.from(block.text);
    const marks = block.marks ?? [];
    const starts = [
      ...(marks[0]?.at === 0 ? [] : [{ at: 0, label: [] as string[] }]),
      ...marks,
    ];
    return starts.flatMap(({ at, label }, index) => {
      const content = symbols.slice(at, starts[index + 1]?.at).join("");
      return content.trim()
        ? [
            {
              section: (marks.length ? label : heading).map(clean),
              content: clean(content),
              attachment_id,
            },
          ]
        : [];
    });
  });
}

export async function recordVersion(
  tx: TenantTransaction,
  tenant: string,
  page: string,
  publication: string,
  blocks: Block[],
  files: Block[],
  readable = true,
  // Files already read in slices.
  stored: string[] = [],
) {
  const created =
    await sql`insert into km.knowledge_versions(tenant_id,page_id,publication_id,readable)
      select p.tenant_id,p.page_id,p.id,${readable} from km.editor_publications p
      where (p.tenant_id,p.page_id,p.id)=(${tenant}::uuid,${page}::uuid,${publication}::uuid)
      on conflict do nothing returning 1`.execute(tx);
  if (!created.rows.length) return;
  let ordinal = 0;
  let length = 0;
  const keep = async (content: Part[]) => {
    if (!content.length) return;
    length += content.reduce((size, part) => size + part.content.length, 0);
    await sql`insert into km.knowledge_version_parts(tenant_id,page_id,publication_id,ordinal,section,content,attachment_id)
      select ${tenant},${page},${publication},e.ordinal,array(select jsonb_array_elements_text(e.section)),e.content,e.attachment_id
      from jsonb_to_recordset(${JSON.stringify(
        content.map((part) => ({ ordinal: ordinal++, ...part })),
      )}::jsonb) as e(ordinal int,section jsonb,content text,attachment_id uuid)`.execute(
      tx,
    );
  };
  await keep([
    ...parts(blocks, new Set()),
    ...parts(files, new Set(files.map(({ id }) => id))),
  ]);
  for (const id of stored)
    for await (const { block } of storedSlices(tx, tenant, id))
      await keep(parts([block], new Set([id])));
  await sql`update km.knowledge_versions set characters=${length}
    where (tenant_id,page_id,publication_id)=(${tenant}::uuid,${page}::uuid,${publication}::uuid)`.execute(
    tx,
  );
}

// Keeps the text of one version published before this record existed. Returns
// false when none is missing.
export async function recordEarlier(tx: TenantTransaction, tenant: string) {
  const missing = (
    await sql<{
      page_id: string;
      id: string;
      content: string;
      blocks: Block[];
    }>`select p.page_id,p.id,v.content,v.blocks from km.editor_publications p
      join km.editor_versions v using(tenant_id,page_id,revision)
      join km.wiki_pages w on (w.tenant_id,w.id)=(p.tenant_id,p.page_id)
      where p.tenant_id=${tenant} and w.deleted_batch is null
        and not exists(select from km.knowledge_versions k
          where (k.tenant_id,k.page_id,k.publication_id)=(p.tenant_id,p.page_id,p.id))
        and not exists(select from km.ingest_jobs j
          where (j.tenant_id,j.page_id)=(p.tenant_id,p.page_id) and j.status='queued')
      order by p.published_at desc,p.id limit 1`.execute(tx)
  ).rows[0];
  if (!missing) return false;
  const files = (
    await sql<Attachment>`select id,filename,content_type,bytes,digest from km.ingest_clean_files
      where page_id=${missing.page_id} and publication_id=${missing.id} order by id limit 50`.execute(
      tx,
    )
  ).rows;
  const derived: Block[] = [];
  let readable = true;
  for (const file of files) {
    const block = await extract(file, tenant).catch(() => {
      readable = false;
      return null;
    });
    if (block) derived.push(block);
  }
  const { page_id: page, id, content } = missing;
  const blocks = missing.blocks.length
    ? missing.blocks
    : [{ id: page, text: content }];
  // One version that cannot be stored must not hold back the others.
  await sql`savepoint earlier_version`.execute(tx);
  try {
    await recordVersion(tx, tenant, page, id, blocks, derived, readable);
  } catch {
    await sql`rollback to savepoint earlier_version`.execute(tx);
    await recordVersion(tx, tenant, page, id, [], [], false);
  }
  await sql`release savepoint earlier_version`.execute(tx);
  return true;
}
