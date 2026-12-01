import { request } from "node:http";
import { IdentityError } from "../identity/security.js";

const maxBody = 2 * 1024 * 1024;

export function channelFetch(socketVariable: string): typeof fetch {
  return async (input, init) => {
    const socketPath = process.env[socketVariable];
    if (!socketPath) return fetch(input, init);
    if (!socketPath.startsWith("/")) throw new IdentityError(409);
    const outbound = new Request(input, init);
    const data = outbound.body
      ? Buffer.from(await outbound.arrayBuffer())
      : null;
    if (data && data.length > maxBody) throw new IdentityError(400);
    return new Promise<Response>((resolve, reject) => {
      const bridge = request(
        {
          socketPath,
          path: "/",
          method: outbound.method,
          signal: outbound.signal,
          headers: {
            "x-km-meta-url": outbound.url,
            authorization: outbound.headers.get("authorization") ?? "",
            "content-type": outbound.headers.get("content-type") ?? "",
            "content-length": data?.length ?? 0,
          },
        },
        (response) => {
          let size = 0;
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBody) {
              response.destroy(new IdentityError(502));
              return;
            }
            chunks.push(chunk);
          });
          response.on("error", reject);
          response.on("end", () => {
            const status = response.statusCode ?? 502;
            resolve(
              new Response(
                [204, 205, 304].includes(status)
                  ? null
                  : new Uint8Array(Buffer.concat(chunks)),
                {
                  status,
                  headers: {
                    "content-type": response.headers["content-type"] ?? "",
                  },
                },
              ),
            );
          });
        },
      );
      bridge.on("error", reject);
      bridge.end(data);
    });
  };
}

export const whatsappFetch = channelFetch("KM_WHATSAPP_RELAY_SOCKET");
