import { randomUUID } from "node:crypto";
import { request } from "node:http";

export type PrivateScope = {
  tenant: string;
  source: string;
  provider: "notion" | "s3" | "gcs";
  target: string;
  object: string;
  version: string;
  member: string;
  principal: string;
  policy: string;
  credentialVersion: number;
};

export async function verifyPrivate(scope: PrivateScope): Promise<boolean> {
  const socketPath = process.env.KM_PRIVATE_PROOF_SOCKET;
  if (!socketPath?.startsWith("/")) return false;
  const challenge = randomUUID();
  const body = JSON.stringify({ scope, challenge });
  try {
    const reply = await new Promise<Record<string, unknown>>(
      (resolve, reject) => {
        const req = request(
          {
            socketPath,
            path: "/verify",
            method: "POST",
            signal: AbortSignal.timeout(3500),
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
            },
          },
          async (response) => {
            try {
              if (response.statusCode !== 200) throw new Error("Proof denied");
              const chunks = [];
              let size = 0;
              for await (const chunk of response) {
                if ((size += chunk.length) > 8192)
                  throw new Error("Proof exceeds bound");
                chunks.push(chunk);
              }
              resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch (error) {
              reject(error);
            }
          },
        );
        req.on("error", reject);
        req.end(body);
      },
    );
    const now = Date.now();
    const bound = reply.scope as Record<string, unknown> | undefined;
    return (
      reply.allowed === true &&
      reply.challenge === challenge &&
      typeof reply.lease === "string" &&
      /^[a-zA-Z0-9_.:-]{1,160}$/.test(reply.lease) &&
      typeof reply.until === "number" &&
      reply.until > now + 200 &&
      reply.until <= now + 15000 &&
      !!bound &&
      Object.entries(scope).every(([key, value]) => bound[key] === value)
    );
  } catch {
    return false;
  }
}
