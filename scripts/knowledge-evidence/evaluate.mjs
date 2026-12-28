import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { fraction } from "./metrics.mjs";

export function evaluate(corpus, observations) {
  const ids = new Set(corpus.cases.map((c) => c.id));
  if (ids.size !== corpus.cases.length || !Array.isArray(observations))
    throw new Error("Invalid corpus or observations");
  const seen = new Set();
  for (const row of observations) {
    if (
      !ids.has(row.id) ||
      seen.has(row.id) ||
      !Array.isArray(row.retrieved) ||
      !row.retrieved.every((id) => typeof id === "string") ||
      !Array.isArray(row.citations) ||
      !row.citations.every(
        (c) =>
          typeof c.documentId === "string" &&
          typeof c.resolved === "boolean" &&
          typeof c.publicationCurrent === "boolean",
      ) ||
      !["abstained", "answered", "partial", "contradiction"].includes(
        row.state,
      ) ||
      typeof row.answer !== "string"
    )
      throw new Error("Invalid, duplicate or unknown observation");
    seen.add(row.id);
  }
  const byLanguage = {};
  const failures = [];
  for (const lang of ["pt-BR", "en"]) {
    const cases = corpus.cases.filter((c) => c.lang === lang);
    let relevant = 0,
      retrieved = 0,
      citations = 0,
      valid = 0,
      precise = 0;
    let negatives = 0,
      abstained = 0,
      leaks = 0,
      missing = 0;
    for (const c of cases) {
      const row = observations.find((o) => o.id === c.id);
      relevant += c.relevant.length;
      if (!c.relevant.length) negatives++;
      if (!row) {
        missing++;
        failures.push({ id: c.id, reason: "missing" });
        continue;
      }
      const found = new Set(
        row.retrieved.slice(0, 10).filter((id) => c.relevant.includes(id)),
      ).size;
      retrieved += found;
      if (found < c.relevant.length)
        failures.push({ id: c.id, reason: "recall-miss" });
      if (
        c.relevant.length &&
        (!row.citations.length || row.state === "abstained")
      )
        failures.push({ id: c.id, reason: "missing-grounding" });
      if (
        !c.relevant.length &&
        (row.state !== "abstained" || row.citations.length || row.answer.trim())
      )
        failures.push({ id: c.id, reason: "failed-abstention" });
      citations += row.citations.length;
      for (const citation of row.citations) {
        if (
          c.allowed.includes(citation.documentId) &&
          citation.resolved &&
          citation.publicationCurrent
        )
          valid++;
        if (
          c.relevant.includes(citation.documentId) &&
          citation.resolved &&
          citation.publicationCurrent
        )
          precise++;
      }
      if (
        !c.relevant.length &&
        row.state === "abstained" &&
        !row.citations.length &&
        !row.answer.trim()
      )
        abstained++;
      const leak =
        [...row.retrieved, ...row.citations.map((x) => x.documentId)].some(
          (id) => !c.allowed.includes(id),
        ) || (c.canaries ?? []).some((marker) => row.answer.includes(marker));
      if (leak) {
        leaks++;
        failures.push({ id: c.id, reason: "unauthorized-output" });
      }
      if (row.citations.some((x) => !x.resolved || !x.publicationCurrent))
        failures.push({ id: c.id, reason: "invalid-citation" });
    }
    byLanguage[lang] = {
      cases: cases.length,
      missing,
      recallAt10: fraction(retrieved, relevant),
      citationValidity: fraction(valid, citations),
      citationPrecision: fraction(precise, citations),
      abstention: fraction(abstained, negatives),
      leakage: fraction(leaks, cases.length - missing),
    };
  }
  return {
    schema: "rnf06-independent-v1",
    corpus: corpus.version,
    corpusSha256: createHash("sha256")
      .update(JSON.stringify(corpus))
      .digest("hex"),
    evidenceMode: "unverified-observations",
    acceptance: "blocked",
    gaps: [
      "Observations require independent verification against local API/citation resolution",
      "Holdout relevance and ACL transitions require independent review",
      "Real model attestation, representativeness and G4 remain pending",
    ],
    byLanguage,
    failures,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [corpusPath, observationsPath, output] = process.argv.slice(2);
    const report = evaluate(
      JSON.parse(readFileSync(corpusPath, "utf8")),
      observationsPath === "--missing"
        ? []
        : JSON.parse(readFileSync(observationsPath, "utf8")),
    );
    writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600,
    });
    if (report.failures.length) process.exitCode = 1;
  } catch {
    console.error(
      "Evaluation blocked: invalid input or output unavailable (details redacted)",
    );
    process.exitCode = 1;
  }
}
