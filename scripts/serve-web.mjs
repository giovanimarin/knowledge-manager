import { createServer, request as forward } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const distribution = "/app/site";
const configuredWorkspace = process.env.KM_ACCESS_DEFAULT_ORG ?? "";
const defaultWorkspace = /^[a-f0-9-]{36}$/.test(configuredWorkspace)
  ? configuredWorkspace
  : "";
const cookieName = "__Host-km-local-session";
const localAuth =
  process.env.KM_AUTH_LOCAL_DEVELOPMENT === "true" &&
  process.env.NODE_ENV === "development";
const authPaths = new Set([
  "/v1/sessions",
  "/v1/mfa/challenge",
  "/v1/sessions/refresh",
  "/v1/sessions/browser-logout",
]);

const sourceFile =
  /^\/v1\/sources\/(?:files|uploads\/[^/]+\/(?:parts|completion)|documents\/[^/]+\/file)$/;

const backupFile = /^\/v1\/backup-files\/[a-f0-9]{64}$/;

function loopback(host) {
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host ?? "");
}

function sessionCookie(request) {
  return (request.headers.cookie ?? "")
    .split(/;\s*/)
    .find((pair) => pair.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
}

function setSessionCookie(value, maxAge) {
  const lifetime = maxAge === undefined ? "" : `; Max-Age=${maxAge}`;
  return `${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict${lifetime}`;
}

const index = await readFile(join(distribution, "index.html"));
const assetTypes = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
};

const server = createServer(async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (request.url?.startsWith("/v1/")) {
    const upstreamPath = new URL(request.url, "http://api:3000");
    const sso = /^\/v1\/sso\//.test(request.url);
    const host = request.headers.host;
    const browserAuth =
      request.headers["x-km-browser-session"] === "1" &&
      request.method === "POST" &&
      authPaths.has(upstreamPath.pathname);
    if (
      browserAuth &&
      (!localAuth ||
        !loopback(host) ||
        ![`http://${host}`, `https://${host}`].includes(request.headers.origin))
    ) {
      response.writeHead(403, { "Cache-Control": "no-store" }).end();
      return;
    }
    if (
      sso &&
      defaultWorkspace &&
      upstreamPath.searchParams.get("tenant") === "local"
    )
      upstreamPath.searchParams.set("tenant", defaultWorkspace);
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    const abort = AbortSignal.any([
      controller.signal,
      // Testing and evaluating a local model answers several questions.
      AbortSignal.timeout(
        /^\/v1\/(evaluation-runs|provider-profiles\/[^/]+\/connection-tests)$/.test(
          upstreamPath.pathname,
        )
          ? 300000
          : sourceFile.test(upstreamPath.pathname)
            ? 60000
            : // A large copy takes as long as the network needs.
              backupFile.test(upstreamPath.pathname)
              ? 12 * 3600000
              : 15000,
      ),
    ]);
    const limit = sourceFile.test(upstreamPath.pathname)
      ? 20 * 1024 * 1024
      : /^\/v1\/wiki\/(import-jobs|pages\/[^/]+\/(?:attachments|uploads\/[^/]+))(?:\?|$)/.test(
            request.url,
          )
        ? 12 * 1024 * 1024
        : /^\/v1\/ingestion\/sources\/[^/]+\/sync$/.test(request.url)
          ? 2 * 1024 * 1024
          : 100 * 1024;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > limit) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const headers = {};
      const headerNames = /^\/v1\/ingestion\/hooks\//.test(request.url)
        ? [
            "content-type",
            "x-hub-signature-256",
            "x-github-delivery",
            "x-gitlab-token",
            "idempotency-key",
            "x-hub-signature",
            "x-request-uuid",
            "x-notion-signature",
            "authorization",
            "x-goog-channel-token",
            "x-goog-channel-id",
            "x-goog-resource-id",
            "x-goog-resource-state",
            "x-goog-message-number",
          ]
        : [
            "authorization",
            "content-type",
            "last-event-id",
            "idempotency-key",
            ...(sso ? ["cookie", "origin", "sec-fetch-site"] : []),
          ];
      for (const name of headerNames) {
        const value = request.headers[name];
        if (typeof value === "string") headers[name] = value;
      }
      let body = Buffer.concat(chunks);
      if (
        defaultWorkspace &&
        request.method === "POST" &&
        upstreamPath.pathname === "/v1/sessions" &&
        headers["content-type"]?.startsWith("application/json")
      ) {
        try {
          const supplied = JSON.parse(body.toString("utf8"));
          if (supplied?.orgHint === "local")
            body = Buffer.from(
              JSON.stringify({ ...supplied, orgHint: defaultWorkspace }),
            );
        } catch {
          // Forward malformed input to the existing API validation.
        }
      }
      const browserLogout =
        browserAuth && upstreamPath.pathname === "/v1/sessions/browser-logout";
      if (
        browserAuth &&
        (browserLogout || upstreamPath.pathname === "/v1/sessions/refresh")
      ) {
        const refreshToken = sessionCookie(request);
        if (!refreshToken) {
          if (browserLogout)
            response
              .writeHead(200, {
                "Cache-Control": "no-store",
                "Content-Type": "application/json",
                "Set-Cookie": setSessionCookie("", 0),
              })
              .end('{"ok":true}');
          else response.writeHead(401, { "Cache-Control": "no-store" }).end();
          return;
        }
        headers["content-type"] = "application/json";
        body = Buffer.from(JSON.stringify({ refreshToken }));
      }
      const upstream = await fetch(
        `http://api:3000${upstreamPath.pathname}${upstreamPath.search}`,
        {
          method: request.method,
          headers,
          ...(request.method === "GET" || request.method === "HEAD"
            ? {}
            : { body }),
          signal: abort,
          redirect: sso ? "manual" : "error",
        },
      );
      const forwarded = { "Cache-Control": "no-store" };
      if (sso) {
        const location = upstream.headers.get("location");
        if (location?.startsWith("/#sso")) forwarded.location = location;
        const cookies = upstream.headers.getSetCookie();
        if (cookies.length) forwarded["set-cookie"] = cookies;
        forwarded["referrer-policy"] = "no-referrer";
      }
      for (const name of ["content-type", "retry-after", "x-correlation-id"]) {
        const value = upstream.headers.get(name);
        if (value) forwarded[name] = value;
      }
      if (browserAuth) {
        if (upstream.ok) {
          const result = await upstream.json();
          const { refreshToken, persistFor, ...publicResult } = result;
          if (typeof refreshToken === "string")
            forwarded["set-cookie"] = setSessionCookie(
              refreshToken,
              persistFor,
            );
          if (browserLogout) forwarded["set-cookie"] = setSessionCookie("", 0);
          response
            .writeHead(upstream.status, forwarded)
            .end(JSON.stringify(publicResult));
          return;
        }
        if (
          upstream.status === 401 &&
          upstreamPath.pathname === "/v1/sessions/refresh"
        )
          forwarded["set-cookie"] = setSessionCookie("", 0);
      }
      if (
        upstream.ok &&
        backupFile.test(upstreamPath.pathname) &&
        upstream.body
      ) {
        for (const name of ["content-length", "content-disposition"])
          forwarded[name] = upstream.headers.get(name);
        response.writeHead(200, {
          ...forwarded,
          "Referrer-Policy": "no-referrer",
        });
        // A copy cut halfway must not look complete.
        await pipeline(upstream.body, response).catch(() => response.destroy());
      } else if (
        upstream.headers.get("content-type")?.startsWith("text/event-stream") &&
        upstream.body
      ) {
        response.writeHead(upstream.status, {
          ...forwarded,
          "X-Accel-Buffering": "no",
        });
        response.flushHeaders();
        for await (const chunk of upstream.body) {
          if (abort.aborted) break;
          if (!response.write(chunk))
            await new Promise((resolve) => {
              response.once("drain", resolve);
              response.once("close", resolve);
            });
        }
        response.end();
      } else
        response
          .writeHead(upstream.status, forwarded)
          .end(await upstream.text());
    } catch {
      if (!response.headersSent)
        response
          .writeHead(503, { "Content-Type": "application/problem+json" })
          .end(
            JSON.stringify({
              type: "about:blank",
              title: "Service Unavailable",
              status: 503,
            }),
          );
      else response.end();
    }
    return;
  }
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET" }).end();
    return;
  }
  const path = request.url?.split("?", 1)[0];
  if (
    path === "/licenses/inter-OFL.txt" ||
    path === "/licenses/lucide-ISC.txt" ||
    path === "/licenses/qrcode-MIT.txt" ||
    path === "/licenses/khroma-MIT.txt" ||
    path === "/licenses/DOMPurify-Apache-2.0.txt"
  ) {
    response
      .writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
      .end(await readFile(join(distribution, path)));
    return;
  }
  if (path === "/access-context") {
    response
      .writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      })
      .end(
        JSON.stringify({
          defaultWorkspace: Boolean(defaultWorkspace),
          localAuth: localAuth && loopback(request.headers.host),
          rememberedSession:
            localAuth &&
            loopback(request.headers.host) &&
            Boolean(sessionCookie(request)),
        }),
      );
    return;
  }
  if (path === "/vendor/qrcode.js") {
    response
      .writeHead(200, { "Content-Type": assetTypes.js })
      .end(await readFile(join(distribution, "vendor", "qrcode.js")));
    return;
  }
  if (path === "/" || path === "/diagnostico") {
    response
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end(index);
    return;
  }
  if (path === "/healthz" || path === "/readyz") {
    try {
      const upstream = await fetch(`http://api:3000${path}`, {
        signal: AbortSignal.timeout(4000),
      });
      const body = await upstream.text();
      response
        .writeHead(upstream.status, {
          "Content-Type":
            upstream.headers.get("Content-Type") ?? "application/json",
          "Cache-Control": "no-store",
        })
        .end(body);
    } catch {
      response
        .writeHead(503, {
          "Content-Type": "application/problem+json",
          "Cache-Control": "no-store",
        })
        .end(
          JSON.stringify({
            type: "about:blank",
            title: "Service Unavailable",
            status: 503,
          }),
        );
    }
    return;
  }
  const asset = /^\/assets\/([A-Za-z0-9][A-Za-z0-9_.-]*\.(js|css|woff2))$/.exec(
    path ?? "",
  );
  if (asset) {
    try {
      const value = await readFile(join(distribution, "assets", asset[1]));
      response
        .writeHead(200, {
          "Content-Type": assetTypes[asset[2]],
          "Cache-Control": "public, max-age=31536000, immutable",
        })
        .end(value);
      return;
    } catch (error) {
      if (error.code !== "ENOENT") {
        response.writeHead(500).end();
        return;
      }
    }
  }
  response.writeHead(404).end();
});

server.on("upgrade", (request, client, head) => {
  if (!/^\/v1\/collaboration\/[a-f0-9-]{36}$/i.test(request.url ?? "")) {
    client.destroy();
    return;
  }
  if (request.headers.origin) {
    try {
      if (new URL(request.headers.origin).host !== request.headers.host) {
        client.destroy();
        return;
      }
    } catch {
      client.destroy();
      return;
    }
  }
  const upstream = forward({
    host: "api",
    port: 3000,
    path: request.url,
    headers: {
      host: "api:3000",
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-key": request.headers["sec-websocket-key"] ?? "",
      "sec-websocket-version": "13",
    },
  });
  upstream.setTimeout(4000, () => upstream.destroy());
  upstream.on("error", () => client.destroy());
  upstream.on("response", (response) => {
    response.resume();
    client.destroy();
  });
  client.on("error", () => upstream.destroy());
  upstream.on("upgrade", (response, socket, rest) => {
    socket.setTimeout(0);
    socket.on("error", () => client.destroy());
    client.on("close", () => socket.destroy());
    socket.on("close", () => client.destroy());
    client.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        response.rawHeaders.reduce(
          (headers, value, index) =>
            headers + (index % 2 ? value + "\r\n" : value + ": "),
          "",
        ) +
        "\r\n",
    );
    if (head.length) socket.write(head);
    if (rest.length) client.write(rest);
    client.pipe(socket).pipe(client);
  });
  upstream.end();
});
server.listen(8080, "0.0.0.0");
process.once("SIGTERM", () => server.close());
