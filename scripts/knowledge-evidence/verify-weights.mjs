import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

async function artifact(path, expected, magic) {
  if (
    !Number.isSafeInteger(expected?.bytes) ||
    expected.bytes < 1 ||
    !/^[a-f0-9]{64}$/.test(expected.sha256 ?? "")
  )
    throw new Error("Invalid artifact declaration");
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(expected.bytes))
      throw new Error("Artifact size or type differs");
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      if (
        bytes === 0 &&
        magic &&
        !chunk.subarray(0, magic.length).equals(magic)
      )
        throw new Error("Unsupported model container");
      bytes += chunk.length;
      if (bytes > expected.bytes)
        throw new Error("Artifact changed while reading");
      hash.update(chunk);
    }
    const after = await file.stat({ bigint: true });
    const sha256 = hash.digest("hex");
    if (
      bytes !== expected.bytes ||
      sha256 !== expected.sha256 ||
      before.ctimeNs !== after.ctimeNs ||
      before.mtimeNs !== after.mtimeNs
    )
      throw new Error("Artifact digest or identity differs");
    return { bytes, sha256 };
  } finally {
    await file.close();
  }
}

export async function verifyWeights(manifest, weightsPath, licensePath) {
  if (
    !manifest ||
    manifest.format !== "gguf" ||
    ![
      manifest.model,
      manifest.revision,
      manifest.licenseSpdx,
      manifest.attestation,
    ].every(
      (value) =>
        typeof value === "string" &&
        /^[\x20-\x7e]{1,180}$/.test(value) &&
        value.trim(),
    )
  )
    throw new Error("Missing provenance or license metadata");
  const weights = await artifact(
    weightsPath,
    manifest.weights,
    Buffer.from("GGUF"),
  );
  const license = await artifact(licensePath, manifest.license);
  return {
    schema: "km-local-weights-v1",
    model: manifest.model,
    revision: manifest.revision,
    licenseSpdx: manifest.licenseSpdx,
    attestation: manifest.attestation,
    weights,
    license,
    integrity: "matched-declaration",
    acceptance: "pending-independent-review",
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [declaration, weights, license, output] = process.argv.slice(2);
    const report = await verifyWeights(
      JSON.parse(await readFile(declaration, "utf8")),
      weights,
      license,
    );
    await writeFile(output, JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
  } catch {
    console.error(
      "Verificação offline bloqueada: declaração, arquivo ou integridade inválidos.",
    );
    process.exitCode = 1;
  }
}
