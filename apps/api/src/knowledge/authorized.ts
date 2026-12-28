import { setTimeout as pause } from "node:timers/promises";
import type { EditorStore } from "../editor/store.js";
import { IdentityError } from "../identity/security.js";

// Cancels a slow operation as soon as the reader loses access.
export async function whileAuthorized<T>(
  allowed: () => Promise<boolean>,
  operation: (cancellation: AbortSignal) => Promise<T>,
) {
  if (!(await allowed())) return null;
  const finished = new AbortController();
  const authorized = new AbortController();
  const monitor = (async () => {
    try {
      while (!finished.signal.aborted) {
        await pause(200, undefined, { signal: finished.signal });
        if (!(await allowed())) {
          authorized.abort();
          return;
        }
      }
    } catch {
      if (!finished.signal.aborted) authorized.abort();
    }
  })();
  try {
    const result = await operation(authorized.signal).catch(() => null);
    return !authorized.signal.aborted && (await allowed()) ? result : null;
  } finally {
    finished.abort();
    await monitor;
  }
}

// Model tests take minutes in the worst case. They hold no tenant lock, stop
// when the administrator loses the permission and share one total deadline.
export async function administeredModel<T>(
  store: EditorStore,
  stillAuthenticated: () => Promise<boolean>,
  scope: { scope: string; scope_key: string },
  operation: (cancellation: AbortSignal) => Promise<T>,
) {
  const allowed = async () =>
    (await stillAuthenticated()) &&
    (await store.canGovern(scope.scope === "space" ? scope.scope_key : null));
  const deadline = AbortSignal.timeout(280000);
  const result = await whileAuthorized(allowed, (cancellation) =>
    operation(AbortSignal.any([cancellation, deadline])),
  );
  if (result === null) throw new IdentityError((await allowed()) ? 502 : 403);
  return result;
}
