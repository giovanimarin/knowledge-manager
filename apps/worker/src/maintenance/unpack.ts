// Emergency path of make restore, in an empty installation. Receives the
// recovery key by the standard input, stores the files, leaves the database
// ready to be loaded and prints the key of the stored credentials. With --clear
// it takes away what an attempt that failed left.
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { readArchive } from "@km/foundation";
import { work } from "./backup.js";
import { decrypt } from "./tools.js";

const [path = ""] = process.argv.slice(2);
const root = join(process.env.STORAGE_PATH!, "objects");
const key = "/tmp/recovery.key";
const secret = "/tmp/identity.age";
const dump = join(work, "restore.dump");
// Written only after the place was found empty, so everything stored while it
// exists came from an attempt that did not finish.
const attempt = join(work, "restoring");
async function clear() {
  for (const name of await readdir(root).catch(() => []))
    await rm(join(root, name), { recursive: true, force: true });
  await rm(dump, { force: true });
  await rm(attempt, { force: true });
}
if (await stat(attempt).catch(() => null)) await clear();
if (path === "--clear") process.exit();
if ((await readdir(root).catch(() => [])).length) {
  console.error("A recuperação exige uma instalação vazia.");
  process.exit(1);
}
try {
  await mkdir(work, { recursive: true });
  await writeFile(attempt, "", { flush: true });
  await writeFile(key, (await text(process.stdin)).trim() + "\n", {
    mode: 0o600,
  });
  await decrypt(path, key, (content) =>
    readArchive(content, async (entry) => {
      const target =
        entry.name === "database.dump"
          ? dump
          : entry.name === "identity.age"
            ? secret
            : join(root, entry.name.slice("objects/".length));
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await pipeline(
        entry.content,
        createWriteStream(target, { mode: 0o600, flush: true }),
      );
    }),
  );
  process.stdout.write(
    await decrypt(secret, key, async (content) => text(content)),
  );
} catch {
  await clear();
  console.error(
    "Não foi possível abrir este backup. Confira a chave de recuperação e se o arquivo está inteiro.",
  );
  process.exitCode = 1;
} finally {
  await rm(key, { force: true });
  await rm(secret, { force: true });
}
