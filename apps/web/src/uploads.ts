import { useSyncExternalStore } from "react";
import { request, sessionToken, whenSignedOut } from "./step-up";

export type Upload = {
  key: string;
  space: string;
  name: string;
  size: number;
  sent: number;
  state: "waiting" | "sending" | "retrying" | "done" | "failed";
  problem: string;
};
type Item = Upload & { file: File; id?: string; stop: AbortController };

// Small enough for a slow connection to finish one part before its time ends.
const partSize = 4 * 1024 * 1024;
const lanes = 2;

// The queue lives outside the screens, so sending goes on while the person
// uses other parts of the system.
let items: Item[] = [];
let view: Upload[] = [];
const listeners = new Set<() => void>();
let running = 0;

const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
const active = ({ state }: Upload) => state !== "done" && state !== "failed";

function changed() {
  view = items.map(({ key, space, name, size, sent, state, problem }) => ({
    key,
    space,
    name,
    size,
    sent,
    state,
    problem,
  }));
  if (view.some(active)) addEventListener("beforeunload", leaving);
  else removeEventListener("beforeunload", leaving);
  for (const listener of listeners) listener();
}
function update(item: Item, next: Partial<Item>) {
  Object.assign(item, next);
  changed();
}

class Refused extends Error {
  constructor(readonly status: number) {
    super("Refused");
  }
}

export const uploadProblem = (status: number) =>
  status === 400
    ? "o conteúdo não corresponde ao tipo do arquivo"
    : status === 429
      ? "o espaço de armazenamento acabou"
      : status === 404 || status === 403
        ? "você não pode publicar neste espaço"
        : status === 401
          ? "seu acesso terminou; entre de novo e envie o mesmo arquivo para continuar de onde parou"
          : "o serviço não respondeu; envie de novo para continuar de onde parou";

async function call(
  item: Item | null,
  path: string,
  method: string,
  body?: Blob | object,
  token = sessionToken(),
) {
  const blob = body instanceof Blob;
  const response = await request("/v1/sources/uploads" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      ...(body
        ? {
            "Content-Type": blob
              ? "application/octet-stream"
              : "application/json",
          }
        : {}),
    },
    ...(body ? { body: blob ? body : JSON.stringify(body) } : {}),
    ...(item ? { signal: item.stop.signal } : {}),
  });
  if (!response.ok) throw new Refused(response.status);
  return (await response.json()) as {
    id: string;
    received: number;
    uploads: Interrupted[];
  };
}

const begin = async (item: Item) => {
  const { id, received } = await call(item, "", "POST", {
    space: item.space,
    name: item.name,
    size: item.size,
    modified: item.file.lastModified,
  });
  update(item, { id, sent: received, state: "sending" });
};

async function transfer(item: Item) {
  let failures = 0;
  let finishing = false;
  for (;;)
    try {
      if (finishing) {
        // The answer to the last request was lost. It may have worked.
        const { uploads } = await call(item, "", "GET");
        if (!uploads.some(({ id }) => id === item.id)) return;
        finishing = false;
      }
      if (!item.id || failures) await begin(item);
      while (item.sent < item.size) {
        const { received } = await call(
          item,
          `/${item.id}/parts?at=${item.sent}`,
          "POST",
          item.file.slice(item.sent, item.sent + partSize),
        );
        failures = 0;
        update(item, { sent: received, state: "sending" });
      }
      finishing = true;
      await call(item, `/${item.id}/completion`, "POST", {});
      return;
    } catch (error) {
      if (item.stop.signal.aborted) throw error;
      const status = error instanceof Refused ? error.status : 0;
      if ([400, 403, 404, 413, 429].includes(status)) throw error;
      if (status) finishing = false;
      if (++failures > 10) throw error;
      update(item, { state: "retrying" });
      // The connection or the session may take a moment to come back.
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(30000, 1000 * 2 ** (failures - 1))),
      );
    }
}

function run() {
  while (running < lanes) {
    const item = items.find(({ state }) => state === "waiting");
    if (!item) return;
    running++;
    update(item, { state: "sending" });
    void transfer(item)
      .then(
        () => update(item, { state: "done", sent: item.size }),
        (error: unknown) => {
          if (!item.stop.signal.aborted)
            update(item, {
              state: "failed",
              problem: uploadProblem(
                error instanceof Refused ? error.status : 0,
              ),
            });
        },
      )
      .finally(() => {
        running--;
        run();
      });
  }
}

// Sends the files and returns how to find them in the list.
export function sendFiles(space: string, files: File[]) {
  const added = files.map((file): Item => ({
    key: crypto.getRandomValues(new Uint32Array(3)).join("-"),
    space,
    name: file.name,
    size: file.size,
    sent: 0,
    state: "waiting",
    problem: "",
    file,
    stop: new AbortController(),
  }));
  // The same file chosen again takes the place of the one that failed.
  items = items.filter(
    (item) =>
      item.state !== "failed" ||
      !added.some(({ name }) => item.space === space && item.name === name),
  );
  items.push(...added);
  changed();
  run();
  return added.map(({ key }) => key);
}

export async function cancelUpload(key: string) {
  const item = items.find((entry) => entry.key === key);
  if (!item) return;
  item.stop.abort();
  items = items.filter((entry) => entry !== item);
  changed();
  if (item.id) await discardUpload(item.id).catch(() => {});
}

export type Interrupted = {
  id: string;
  spaceId: string;
  space: string;
  name: string;
  size: number;
  received: number;
};
export const discardUpload = (id: string) => call(null, "/" + id, "DELETE");

// Files that started to arrive in another moment and are not being sent now.
export async function interruptedUploads(token: string) {
  const { uploads } = await call(null, "", "GET", undefined, token);
  return uploads.filter(
    ({ name, spaceId }) =>
      !items.some(
        (item) => item.name === name && item.space === spaceId && active(item),
      ),
  );
}

// Nothing goes on in the name of the next person to use this browser.
whenSignedOut(() => {
  for (const item of items) item.stop.abort();
  items = [];
  changed();
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useUploads = () => useSyncExternalStore(subscribe, () => view);
export const useSending = () =>
  useSyncExternalStore(subscribe, () => view.some(active));
