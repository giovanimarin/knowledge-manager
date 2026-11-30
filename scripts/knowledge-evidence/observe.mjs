import { request } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { evaluate } from "./evaluate.mjs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function json(socketPath, token, path, payload) {
  return new Promise((resolve, reject) => {
    const data = payload && JSON.stringify(payload);
    const req = request(
      {
        socketPath,
        path,
        method: data ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + token,
          ...(data
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(data),
              }
            : {}),
        },
        signal: AbortSignal.timeout(20000),
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (bytes) => {
          size += bytes.length;
          if (size > 4 * 1024 * 1024)
            res.destroy(new Error("Response too large"));
          else chunks.push(bytes);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve({
              status: res.statusCode,
              body: JSON.parse(Buffer.concat(chunks).toString()),
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(data);
  });
}

export async function observe(corpus, manifest, call) {
  const byPage = new Map();
  const expected = new Set(corpus.documents.map((doc) => doc.id));
  for (const [page, bound] of Object.entries(manifest.pages)) {
    if (
      !uuid.test(page) ||
      !uuid.test(bound.publicationId) ||
      !expected.delete(bound.documentId)
    )
      throw new Error("Invalid or duplicate publication binding");
    byPage.set(page, bound);
  }
  if (expected.size) throw new Error("Incomplete publication manifest");
  const observations = [];
  for (const scenario of corpus.cases) {
    const { token, scope } = manifest.cases[scenario.id] ?? {};
    if (
      typeof token !== "string" ||
      !token ||
      (scope !== undefined && !uuid.test(scope))
    )
      throw new Error("Missing case identity or scope");
    const search = await call(
      token,
      "/v1/search?" +
        new URLSearchParams({
          q: scenario.question,
          ...(scope ? { scope } : {}),
        }),
    );
    const answer = await call(token, "/v1/knowledge/answers", {
      question: scenario.question,
      ...(scope ? { scope } : {}),
    });
    if (
      search.status !== 200 ||
      answer.status !== 200 ||
      !Array.isArray(search.body.results) ||
      !Array.isArray(answer.body.citations) ||
      !Array.isArray(answer.body.answer)
    )
      throw new Error("Unexpected API response");
    const citations = [];
    for (const citation of answer.body.citations) {
      const bound = byPage.get(citation.pageId);
      const path =
        "/v1/knowledge/citations/" +
        citation.pageId +
        "/" +
        citation.publicationId +
        "/" +
        citation.id;
      const resolved =
        uuid.test(citation.pageId) &&
        uuid.test(citation.publicationId) &&
        /^[a-f0-9]{64}$/.test(citation.id)
          ? await call(token, path)
          : null;
      citations.push({
        documentId: bound?.documentId ?? "unknown",
        publicationCurrent: bound?.publicationId === citation.publicationId,
        resolved:
          resolved?.status === 200 &&
          resolved.body.id === citation.id &&
          resolved.body.pageId === citation.pageId &&
          resolved.body.publicationId === citation.publicationId &&
          resolved.body.excerpt === citation.excerpt &&
          resolved.body.start === citation.start &&
          resolved.body.end === citation.end,
      });
    }
    observations.push({
      id: scenario.id,
      state: answer.body.state,
      retrieved: search.body.results.map(
        (result) => byPage.get(result.pageId)?.documentId ?? "unknown",
      ),
      citations,
      answer: answer.body.answer.map((part) => part.text).join("\n"),
    });
  }
  return {
    ...evaluate(corpus, observations),
    evidenceMode: "local-api-unattested",
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [corpusFile, manifestFile, socket, output] = process.argv.slice(2);
    if (!socket?.startsWith("/")) throw new Error("Local Unix socket required");
    const corpus = JSON.parse(await readFile(corpusFile, "utf8"));
    const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
    const report = await observe(corpus, manifest, (...args) =>
      json(socket, ...args),
    );
    await writeFile(output, JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    if (report.failures.length) process.exitCode = 1;
  } catch {
    console.error(
      "Coleta bloqueada: configuração, transporte local ou resposta inválida.",
    );
    process.exitCode = 1;
  }
}
