import { IdentityError, input, string } from "../identity/security.js";

const choices = {
  language: ["pt-BR", "en"],
  tone: ["formal", "neutral", "concise"],
  detail: ["brief", "standard", "detailed"],
  format: ["prose", "bullets"],
} as const;

export function instructionPreferences(value: unknown, strict = true) {
  const supplied = input(value);
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(supplied)) {
    if (
      key === "glossary" &&
      typeof val === "string" &&
      val.trim() &&
      val.length <= 300
    ) {
      result[key] = string(val, 300);
      continue;
    }
    const allowed = Object.hasOwn(choices, key)
      ? (choices[key as keyof typeof choices] as readonly string[])
      : [];
    if (typeof val === "string" && allowed.includes(val)) result[key] = val;
    else if (strict) throw new IdentityError(400);
  }
  return result;
}

// Platform rules are fixed in the model adapter. Higher scopes win per field.
export function resolveInstructions(...layers: unknown[]) {
  return Object.assign(
    {},
    ...layers
      .reverse()
      .map((layer) =>
        layer && typeof layer === "object" && !Array.isArray(layer)
          ? instructionPreferences(layer, false)
          : {},
      ),
  );
}
