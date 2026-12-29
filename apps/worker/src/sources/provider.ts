import { sourceFileType } from "@km/foundation";

export type Connected = {
  target: string;
  branch: string | null;
  folder: string | null;
  credential: string | null;
  cursor: string | null;
  native_cursor: string | null;
};
export type RemoteFile = {
  // What identifies the file at the origin, even when it is renamed.
  key: string;
  // How people know it. The key is used when there is no other name.
  name?: string;
  version: string;
  url: string | null;
};
export type Listing = {
  cursor: string;
  identity: string;
  // The current name at the origin, when the address is only a code.
  title?: string;
  // null means that nothing changed since the last reading.
  files: RemoteFile[] | null;
  skipped: number;
};
export type Content = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
export type Provider = {
  separateRead?: boolean;
  list(source: Connected): Promise<Listing>;
  // The content comes in parts, because a file may not fit in memory.
  read(source: Connected, file: RemoteFile): Promise<Content>;
};

export const maxFiles = 500;

export class SourceProblem extends Error {
  constructor(
    readonly code: string,
    // What is stored can no longer be confirmed at the origin, so it is hidden.
    readonly denied = false,
    readonly retryAfterMs: number | null = null,
  ) {
    super(code);
  }
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const idle = 60000;

// Requests leave only through the gateway, which knows the fixed addresses.
export function gateway(request: Fetch = fetch) {
  return async (
    path: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      // A file may take long. Only a pause without data ends the reading.
      long?: boolean;
    } = {},
  ) => {
    const base = process.env.KM_SOURCE_GATEWAY;
    if (!base) throw new SourceProblem("unavailable");
    const { long, ...options } = init;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), idle);
    try {
      return await request(base + path, {
        ...options,
        redirect: "error",
        signal: long ? controller.signal : AbortSignal.timeout(idle),
      });
    } catch {
      throw new SourceProblem("unavailable");
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function* content(response: Response): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    for (;;) {
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Origin paused")), idle);
        }),
      ]).finally(() => clearTimeout(timer));
      if (done) return;
      yield value as Uint8Array;
    }
  } catch {
    throw new SourceProblem("unavailable");
  } finally {
    // Also ends the request when only the beginning was needed.
    void reader.cancel().catch(() => {});
  }
}

export async function body(response: Response, limit: number) {
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const part of response.body ?? []) {
      size += part.length;
      if (size > limit) throw new SourceProblem("too_large");
      parts.push(part);
    }
  } catch (error) {
    throw error instanceof SourceProblem
      ? error
      : new SourceProblem("unavailable");
  }
  return Buffer.concat(parts);
}

export async function json(response: Response, limit = 32 * 1024 * 1024) {
  try {
    const value: unknown = JSON.parse(
      (await body(response, limit)).toString("utf8"),
    );
    if (value && typeof value === "object")
      return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SourceProblem) throw error;
  }
  throw new SourceProblem("unavailable");
}

const ignored = new Set(["node_modules", "vendor", "dist", "build"]);

export function wanted(key: string, size: number, folder: string | null) {
  const segments = key.split("/");
  return (
    key.length <= 400 &&
    size > 0 &&
    (!folder || key.startsWith(folder + "/")) &&
    !!sourceFileType(key) &&
    !segments.some(
      (segment, index) =>
        segment.startsWith(".") ||
        (index < segments.length - 1 && ignored.has(segment)),
    )
  );
}
