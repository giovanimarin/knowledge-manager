import { createHash } from "node:crypto";

// Offline lexical baseline. It is deterministic and uses no model or external API.
export function embed(text: string) {
  const values = Array<number>(64).fill(0);
  for (const word of text
    .toLowerCase()
    .normalize("NFC")
    .match(/[\p{L}\p{N}]+/gu) ?? []) {
    const hash = createHash("sha256").update(word).digest();
    const bucket = hash[0]! % values.length;
    values[bucket] = values[bucket]! + (hash[1]! & 1 ? 1 : -1);
  }
  const norm = Math.hypot(...values);
  return norm ? values.map((value) => value / norm) : values;
}
