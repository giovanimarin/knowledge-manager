import { createHash } from "node:crypto";
import type { Selection } from "./model.js";
import type { Evidence } from "./pipeline.js";

const ttl = 60000;
const capacity = 256;
const entries = new Map<string, { expires: number; selection: Selection }>();

export function cacheKey(
  tenant: string,
  principal: string,
  epoch: string,
  question: string,
  configuration: {
    model_revision: string | null;
    instruction_revision: string | null;
    preferences?: unknown;
  },
  evidence: Evidence[],
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        tenant,
        principal,
        epoch,
        question,
        configuration,
        evidence.map(
          ({
            id,
            page_id,
            publication_id,
            revision,
            digest,
            attachment_id,
            heading,
          }) => [
            page_id,
            publication_id,
            revision,
            id,
            digest,
            attachment_id,
            heading,
          ],
        ),
      ]),
    )
    .digest("hex");
}

export function cachedSelection(key: string, now = Date.now()) {
  const found = entries.get(key);
  if (!found) return null;
  if (found.expires <= now) {
    entries.delete(key);
    return null;
  }
  return { ...found.selection, usage: { input: 0, output: 0, cacheHit: true } };
}

export function cacheSelection(
  key: string,
  selection: Selection,
  now = Date.now(),
) {
  entries.delete(key);
  if (entries.size >= capacity) {
    const oldest = entries.keys().next().value;
    if (oldest) entries.delete(oldest);
  }
  entries.set(key, {
    expires: now + ttl,
    selection: {
      disposition: selection.disposition,
      indices: [...selection.indices],
      ...(selection.statements
        ? { statements: selection.statements.map((entry) => ({ ...entry })) }
        : {}),
    },
  });
}
