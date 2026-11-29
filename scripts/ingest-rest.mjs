import { pushSnapshot } from "./ingestion/push.mjs";
import { restSource } from "./ingestion/rest.mjs";
import { sourceConnection } from "./ingestion/connection.mjs";

const [endpoint, source, mode] = process.argv.slice(2);
const {
  KM_BASE_URL: base,
  KM_SOURCE_SESSION: session,
  KM_REST_SOURCE_ACL,
} = process.env;
if (!endpoint || !/^[a-f0-9-]{36}$/i.test(source ?? "") || !base || !session)
  throw new Error("Informe endpoint, fonte, URL do KM e sessão C1");

const connection = await sourceConnection({
  base,
  source,
  session,
  provider: "rest",
  target: endpoint,
});
const { cursor } = await connection.request("/objects");
const snapshot = await restSource(endpoint, { mode });
const records = await pushSnapshot({
  snapshot,
  source,
  base,
  session,
  expectedSyncCursor: cursor,
  mapped: KM_REST_SOURCE_ACL === "mapped-space",
});
console.log(JSON.stringify({ provider: "rest", records }));
