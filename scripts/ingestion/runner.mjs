import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const git = new Set(["github", "gitlab", "bitbucket"]);
const cloud = new Set([
  "drive",
  "sharepoint",
  "onedrive",
  "confluence",
  "notion",
  "gcs",
]);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const valid = (item) =>
  typeof item === "string" &&
  item.length > 0 &&
  item.length <= 400 &&
  !item.startsWith("-") &&
  !/[\x00-\x1f\x7f]/.test(item);

export function runnerBase(input) {
  const value = new URL(input);
  if (
    !(
      value.protocol === "https:" ||
      (value.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(value.hostname))
    ) ||
    value.pathname !== "/" ||
    value.username ||
    value.password ||
    value.search ||
    value.hash
  )
    throw new Error("C1 requires HTTPS or loopback origin");
  return value.origin;
}

export function connectorCommand(config) {
  const { provider, source, target, revision, mode } = config;
  if (!(uuid.test(source ?? "") && valid(target)))
    throw new Error("Invalid source binding");
  if (git.has(provider) && valid(revision))
    return ["ingest-git.mjs", provider, target, revision, source];
  if (cloud.has(provider))
    return ["ingest-cloud.mjs", provider, target, source];
  if (provider === "s3") return ["ingest-s3.mjs", target, source];
  if (provider === "crawler" || provider === "rest") {
    const endpoint = new URL(target);
    runnerBase(endpoint.origin);
    if (endpoint.username || endpoint.password || endpoint.hash)
      throw new Error("Invalid source URL");
    if (provider === "crawler") return ["ingest-crawler.mjs", target, source];
    if (["catalog", "document"].includes(mode))
      return ["ingest-rest.mjs", target, source, mode];
  }
  throw new Error("Unsupported source binding");
}

export async function runConnector(
  config,
  { request = fetch, execute = executeConnector } = {},
) {
  const args = connectorCommand(config);
  const base = runnerBase(config.base);
  if (
    !uuid.test(config.clientId ?? "") ||
    typeof config.clientSecret !== "string" ||
    !config.clientSecret ||
    config.clientSecret.length > 2048
  )
    throw new Error("Invalid runner credentials");
  const result = await request(base + "/v1/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
  });
  if (!result.ok) throw new Error("C1 session denied");
  const { access_token: session } = await result.json();
  if (typeof session !== "string" || !session || /[\r\n]/.test(session))
    throw new Error("Invalid C1 session");
  await execute(args, {
    KM_BASE_URL: base,
    KM_SOURCE_SESSION: session,
    KM_INGEST_NATIVE_PRIVATE: config.nativePrivate === true ? "1" : "0",
    KM_CLOUD_FULL_RECONCILE: config.fullReconcile === true ? "1" : "0",
  });
}

function executeConnector([script, ...args], env) {
  const file = fileURLToPath(new URL("../" + script, import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], {
      env: { ...process.env, ...env },
      stdio: "ignore",
      shell: false,
      timeout: 300000,
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error("Connector execution failed")),
    );
  });
}
