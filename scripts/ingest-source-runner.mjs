import { isAbsolute } from "node:path";
import { setTimeout } from "node:timers/promises";
import { readPolicy } from "./ingestion/delegation.mjs";
import { runConnector } from "./ingestion/runner.mjs";

const [file, runOnce] = process.argv.slice(2);
if (
  !file ||
  !isAbsolute(file) ||
  (runOnce !== undefined && runOnce !== "--once")
)
  throw new Error("Private absolute runner configuration required");
const stop = new AbortController();
process.once("SIGTERM", () => stop.abort());
process.once("SIGINT", () => stop.abort());
let failures = 0;
while (!stop.signal.aborted) {
  let delay = 60000;
  try {
    const config = await readPolicy(file);
    if (
      config.version !== 1 ||
      !Number.isSafeInteger(config.intervalMs) ||
      config.intervalMs < 20000 ||
      config.intervalMs > 86400000
    )
      throw new Error("Invalid schedule");
    delay = config.intervalMs;
    await runConnector(config);
    failures = 0;
    console.log("Source reconciliation completed.");
  } catch {
    failures++;
    console.error(
      "Source reconciliation failed; next run will use the current C3 cursor.",
    );
    if (runOnce) process.exitCode = 1;
  }
  if (runOnce) break;
  await setTimeout(
    Math.min(86400000, delay * 2 ** Math.min(failures, 4)),
    undefined,
    { signal: stop.signal },
  ).catch((error) => {
    if (error.name !== "AbortError") throw error;
  });
}
