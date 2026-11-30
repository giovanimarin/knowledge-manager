import { request as httpRequest } from "node:http";
import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { percentiles } from "./metrics.mjs";

export function validate(config) {
  if (
    !Number.isInteger(config.concurrency) ||
    config.concurrency < 1 ||
    config.concurrency > 20 ||
    !Number.isInteger(config.rounds) ||
    config.rounds < 1 ||
    config.rounds > 10000 ||
    !Array.isArray(config.workloads) ||
    !config.workloads.length
  )
    throw new Error("Invalid campaign bounds");
  for (const row of config.workloads) {
    if (
      !/^[a-zA-Z0-9-]+$/.test(row.id) ||
      !["cold", "warm", "unknown"].includes(row.cache) ||
      !["filtered", "unfiltered"].includes(row.filters) ||
      !["api-read", "retrieval"].includes(row.stage) ||
      !/^\/v1\/(search\?|wiki\/pages\/[a-f0-9-]+$)/.test(row.path) ||
      row.path.includes("\r") ||
      row.path.includes("\n") ||
      !Array.isArray(row.tokens) ||
      row.tokens.length !== config.concurrency ||
      !row.tokens.every((token) => typeof token === "string" && token.length)
    )
      throw new Error("Invalid read-only workload");
    const query = new URL(row.path, "http://local.invalid").searchParams;
    const filtered = ["scope", "category", "tag"].some((key) => query.has(key));
    if (row.stage === "retrieval" && filtered !== (row.filters === "filtered"))
      throw new Error("Filter label does not match operation");
    if ((row.stage === "retrieval") !== row.path.startsWith("/v1/search?"))
      throw new Error("Stage does not match operation");
  }
  if (
    new Set(config.workloads.map((r) => r.id)).size !== config.workloads.length
  )
    throw new Error("Duplicate workload ID");
}

// Unix socket only: no DNS, TCP, redirects or remote model calls in this client.
export function unixRead(socketPath, row) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        method: "GET",
        path: row.path,
        headers: { Authorization: "Bearer " + row.token },
        agent: false,
      },
      (res) => {
        let bytes = 0;
        res.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > 4 * 1024 * 1024)
            req.destroy(new Error("Response too large"));
        });
        res.on("end", () => resolve(res.statusCode));
        res.on("error", reject);
      },
    );
    req.setTimeout(10000, () => req.destroy(new Error("Timeout")));
    req.on("error", reject);
    req.end();
  });
}

export async function benchmark(config, read, now = () => performance.now()) {
  validate(config);
  const samples = [];
  // A round is a closed-loop batch of users. Every user executes each workload.
  for (let round = 0; round < config.rounds; round++) {
    await Promise.all(
      Array.from({ length: config.concurrency }, async (_, user) => {
        for (const row of config.workloads) {
          const started = now();
          let status = null;
          try {
            status = await read({ ...row, token: row.tokens[user] });
          } catch {
            /* redacted transport failure */
          }
          samples.push({
            workload: row.id,
            round,
            user,
            stage: row.stage,
            cache: row.cache,
            filters: row.filters,
            ms: now() - started,
            status,
            ok: status === 200,
          });
        }
      }),
    );
  }
  const groups = config.workloads.map((row) => {
    const selected = samples.filter((s) => s.workload === row.id);
    return {
      workload: row.id,
      stage: row.stage,
      cache: row.cache,
      filters: row.filters,
      attempted: selected.length,
      failures: selected.filter((s) => !s.ok).length,
      successLatency: percentiles(
        selected.filter((s) => s.ok).map((s) => s.ms),
      ),
      allLatency: percentiles(selected.map((s) => s.ms)),
    };
  });
  return {
    schema: "rnf02-local-v1",
    acceptance: "blocked",
    evidenceMode: "local-http-read",
    concurrency: config.concurrency,
    rounds: config.rounds,
    gaps: [
      "Hardware/topology, 10 tenants and 100000 indexed chunks require independent inventory",
      "Cache labels require reset/warmup evidence; this client does not reset caches",
      "Per-stage server spans and generation time/tokens are not measured by this read-only client",
      "Independent review and full target campaign remain required",
    ],
    groups,
    samples,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [configPath, socketPath, output] = process.argv.slice(2);
    if (!socketPath?.startsWith("/") || !output)
      throw new Error("Missing arguments");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const report = await benchmark(config, (row) => unixRead(socketPath, row));
    writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600,
    });
    if (report.samples.some((s) => !s.ok)) process.exitCode = 1;
  } catch {
    console.error(
      "Benchmark blocked: invalid input or local transport/output unavailable (details redacted)",
    );
    process.exitCode = 1;
  }
}
