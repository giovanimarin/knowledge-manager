import { createHash } from "node:crypto";
import { googleAssertion } from "@km/foundation";
import {
  json,
  SourceProblem,
  type Connected,
  type gateway,
} from "./provider.js";

const noKey: Record<string, string> = {};

// Exchanges the key of a service account for a short read-only token.
export function googleAuthorization(
  send: ReturnType<typeof gateway>,
  scope: string,
) {
  const tokens = new Map<string, { value: string; until: number }>();

  return async (source: Connected) => {
    // Without a key, only what is public can be read.
    if (!source.credential) return noKey;
    const id = createHash("sha256").update(source.credential).digest("hex");
    let token = tokens.get(id);
    if (!token || token.until < Date.now()) {
      let assertion;
      try {
        assertion = await googleAssertion(source.credential, scope);
      } catch {
        throw new SourceProblem("key_rejected", true);
      }
      const response = await send("/google-token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }).toString(),
      });
      if (response.status === 400 || response.status === 401) {
        void response.body?.cancel();
        throw new SourceProblem("key_rejected", true);
      }
      if (!response.ok) {
        void response.body?.cancel();
        throw new SourceProblem("unavailable");
      }
      const { access_token: value } = await json(response, 16384);
      if (typeof value !== "string") throw new SourceProblem("unavailable");
      if (tokens.size > 100) tokens.clear();
      token = { value, until: Date.now() + 30 * 60000 };
      tokens.set(id, token);
    }
    return { Authorization: "Bearer " + token.value };
  };
}
