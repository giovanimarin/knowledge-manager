import { sourceFileType, maxSourceFile } from "@km/foundation";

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
export type Provider = {
  separateRead?: boolean;
  list(source: Connected): Promise<Listing>;
  read(source: Connected, file: RemoteFile): Promise<Buffer>;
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

// Requests leave only through the gateway, which knows the fixed addresses.
export function gateway(request: Fetch = fetch) {
  return async (
    path: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    } = {},
  ) => {
    const base = process.env.KM_SOURCE_GATEWAY;
    if (!base) throw new SourceProblem("unavailable");
    try {
      return await request(base + path, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(60000),
      });
    } catch {
      throw new SourceProblem("unavailable");
    }
  };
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
    size <= maxSourceFile &&
    (!folder || key.startsWith(folder + "/")) &&
    !!sourceFileType(key) &&
    !segments.some(
      (segment, index) =>
        segment.startsWith(".") ||
        (index < segments.length - 1 && ignored.has(segment)),
    )
  );
}
