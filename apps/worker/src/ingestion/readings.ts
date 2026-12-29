import { stat } from "node:fs/promises";
import { objectPath, sql, type TenantTransaction } from "@km/foundation";
import { characters, readSlices, type Slice } from "./read.js";
import { segments } from "./segments.js";
import type { Block } from "./segments.js";

export type Save = <T>(
  work: (tx: TenantTransaction) => Promise<T>,
) => Promise<T>;

type State = {
  position: string;
  slices: number;
  characters: string;
  unread: number;
  finished_at: Date | null;
};
export type Reading = { finished: boolean; characters: number; unread: number };

// The database refuses a null character and half of a character pair, which a
// damaged file may contain.
const clean = (text: string) => text.toWellFormed().replaceAll("\0", " ");

export const extensionOf = (name: string) =>
  name.split(".").at(-1)?.toLowerCase() ?? "";

const store = (
  tx: TenantTransaction,
  tenant: string,
  attachment: string,
  ordinal: number,
  base: number,
  slice: Slice,
) =>
  sql`insert into km.ingest_slices(tenant_id,attachment_id,ordinal,base,content,marks)
    values(${tenant},${attachment},${ordinal},${base},${clean(slice.content)},
      ${JSON.stringify(slice.marks.map((mark) => ({ ...mark, label: mark.label.map(clean) })))}::jsonb)`.execute(
    tx,
  );

// Reads a stored file slice by slice. A format that can be read from the middle
// stops at the given moment and continues later from the same place. The others
// start again when they are interrupted.
export async function advanceReading(
  save: Save,
  tenant: string,
  file: { page: string; attachment: string; filename: string },
  advanced: (done: number, total: number) => void = () => {},
  until = Infinity,
): Promise<Reading> {
  const { attachment } = file;
  const state = await save(async (tx) => {
    await sql`insert into km.ingest_readings(tenant_id,page_id,attachment_id)
      values(${tenant},${file.page},${attachment}) on conflict do nothing`.execute(
      tx,
    );
    const row = (
      await sql<State>`select position,slices,characters,unread,finished_at from km.ingest_readings
        where tenant_id=${tenant} and attachment_id=${attachment} for update`.execute(
        tx,
      )
    ).rows[0]!;
    // Slices after the last safe point are read again.
    await sql`delete from km.ingest_slices where tenant_id=${tenant}
      and attachment_id=${attachment} and ordinal>=${row.slices}`.execute(tx);
    return row;
  });
  let length = Number(state.characters);
  let unread = state.unread;
  if (state.finished_at) return { finished: true, characters: length, unread };
  let ordinal = state.slices;
  const point = (tx: TenantTransaction, position: number, finished: boolean) =>
    sql`update km.ingest_readings set position=${position},slices=${ordinal},characters=${length},
        unread=${unread},finished_at=case when ${finished} then now() end
      where tenant_id=${tenant} and attachment_id=${attachment}`.execute(tx);
  let position = Number(state.position);
  for await (const slice of readSlices(
    extensionOf(file.filename),
    { path: objectPath(tenant, attachment) },
    position,
  )) {
    advanced(slice.done, slice.total);
    unread += slice.unread;
    const text = !!slice.content.trim();
    if (text || slice.position !== null)
      await save(async (tx) => {
        if (text) {
          const base = length ? length + 1 : 0;
          await store(tx, tenant, attachment, ordinal, base, slice);
          ordinal++;
          length = base + characters(slice.content);
        }
        if (slice.position !== null) {
          position = slice.position;
          await point(tx, position, false);
        }
      });
    if (
      slice.position !== null &&
      slice.position < slice.total &&
      Date.now() > until
    )
      return { finished: false, characters: length, unread };
  }
  await save((tx) => point(tx, position, true));
  return { finished: true, characters: length, unread };
}

export const sizeOf = async (tenant: string, attachment: string) =>
  (await stat(objectPath(tenant, attachment))).size;

// The slices as they were stored, one at a time.
export async function* storedSlices(
  tx: TenantTransaction,
  tenant: string,
  attachment: string,
): AsyncGenerator<{ base: number; block: Block }> {
  for (let ordinal = 0; ; ordinal++) {
    const row = (
      await sql<{
        base: string;
        content: string;
        marks: NonNullable<Block["marks"]>;
      }>`select base,content,marks from km.ingest_slices where tenant_id=${tenant}
        and attachment_id=${attachment} and ordinal=${ordinal}`.execute(tx)
    ).rows[0];
    if (!row) return;
    yield {
      base: Number(row.base),
      block: { id: attachment, text: row.content, marks: row.marks },
    };
  }
}

// Excerpts of one slice, with their place in the whole file.
export function sliceSegments(
  title: string,
  filename: string,
  { base, block }: { base: number; block: Block },
) {
  const table = ["csv", "xlsx"].includes(extensionOf(filename));
  return segments(
    title,
    [{ ...block, kind: table ? "table" : "attachment" }],
    undefined,
    undefined,
    base,
  );
}
