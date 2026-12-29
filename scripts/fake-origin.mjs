// A stand-in for the way out to connected sources, in disposable tests. Each
// repository has one file. Every request is written to the log.
// POST /test {refuse} makes one repository answer as if it did not exist.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const commit = "a".repeat(40);
const text = (name) =>
  `O armazem ${name} guarda ferramentas amarelas no corredor nove.\n`;
const blob = (content) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(content)}\0${content}`)
    .digest("hex");
let refuse = null;
createServer(async (request, response) => {
  let body = "";
  for await (const part of request) body += part;
  if (request.url === "/test") {
    refuse = JSON.parse(body).refuse;
    return response.end("{}");
  }
  console.log(request.url);
  const [, name, rest] =
    /^\/github(?:-raw|\/repos)\/ensaio\/([a-z]+)(.*)$/.exec(request.url) ?? [];
  if (!name || name === refuse) {
    response.writeHead(404);
    return response.end("{}");
  }
  const content = text(name);
  if (request.url.startsWith("/github-raw/")) return response.end(content);
  if (rest === "/commits/main") return response.end(commit);
  response.setHeader("Content-Type", "application/json");
  if (rest.startsWith("/git/trees/"))
    return response.end(
      JSON.stringify({
        truncated: false,
        tree: [
          {
            path: "segredo-do-armazem.md",
            type: "blob",
            mode: "100644",
            sha: blob(content),
            size: Buffer.byteLength(content),
          },
        ],
      }),
    );
  response.end(JSON.stringify({ id: name.length, default_branch: "main" }));
}).listen(3080);
