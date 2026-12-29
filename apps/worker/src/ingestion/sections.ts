import type { Block } from "./segments.js";

export type Part = { label?: string[]; text: string; section?: boolean };

export const normalize = (text: string) =>
  text.normalize("NFC").replaceAll("\r\n", "\n").replaceAll("\r", "\n");

// Joins the parts and remembers where each one starts, so a citation can name
// the page, the section or the moment without cutting sentences there.
export function joinParts(parts: Part[], separator = "\n") {
  const marks: NonNullable<Block["marks"]> = [];
  let text = "";
  let at = 0;
  for (const part of parts) {
    const value = normalize(part.text);
    if (!value.trim()) continue;
    if (text) {
      text += separator;
      at += separator.length;
    }
    if (part.label)
      marks.push({
        at,
        label: part.label,
        ...(part.section ? { section: true } : {}),
      });
    text += value;
    at += Array.from(value).length;
  }
  return { text, marks };
}

// Keeps the open section between two stretches of the same document.
export function markdownReader() {
  const path: string[] = [];
  let fence = "";
  return (source: string): Part[] => {
    const parts: Part[] = [];
    let lines: string[] = [];
    let started = false;
    const flush = () => {
      if (lines.length)
        parts.push({
          text: lines.join("\n"),
          ...(path.some(Boolean)
            ? {
                label: path.filter(Boolean),
                ...(started ? { section: true } : {}),
              }
            : {}),
        });
      lines = [];
    };
    for (const line of normalize(source).split("\n")) {
      const marker = /^\s{0,3}(```|~~~)/.exec(line)?.[1];
      if (marker && (!fence || fence === marker)) fence = fence ? "" : marker;
      const heading = fence ? null : /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
      if (heading) {
        flush();
        started = true;
        path.length = heading[1]!.length - 1;
        for (let i = 0; i < path.length; i++) path[i] ??= "";
        path.push(heading[2]!.replace(/[*_`]/g, "").slice(0, 160));
      }
      lines.push(line);
    }
    flush();
    return parts;
  };
}
export const markdownParts = (source: string) => markdownReader()(source);

const cue =
  /^\s*((?:\d{1,3}:)?\d{2}:\d{2})[.,]\d{3}\s+-->\s+(?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3}/;

// WebVTT and SubRip. Consecutive lines of one speaker become one paragraph.
export function transcriptParts(source: string): Part[] {
  const parts: { label: string[]; speaker: string; text: string }[] = [];
  for (const block of normalize(source).split(/\n[ \t]*\n/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((line) => cue.test(line));
    if (at < 0) continue;
    const time = cue.exec(lines[at]!)![1]!;
    const raw = lines
      .slice(at + 1)
      .join(" ")
      .trim();
    const voice = /^<v(?:\.[^ >]*)?\s+([^>]+)>/.exec(raw)?.[1]?.trim();
    const spoken = raw.replace(/<[^>]*>/g, "").trim();
    if (!spoken) continue;
    const named = voice
      ? null
      : /^([\p{Lu}][\p{L}.' -]{1,60}):\s+(.+)$/u.exec(spoken);
    const speaker = voice ?? named?.[1] ?? "";
    const text = named ? named[2]! : spoken;
    const last = parts.at(-1);
    if (last && last.speaker === speaker && last.text.length < 600)
      last.text += " " + text;
    else parts.push({ label: [time], speaker, text });
  }
  return parts.map(({ label, speaker, text }) => ({
    label,
    text: speaker ? speaker + ": " + text : text,
  }));
}
