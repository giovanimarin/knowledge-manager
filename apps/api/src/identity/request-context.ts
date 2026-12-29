import { AsyncLocalStorage } from "node:async_hooks";

// Whether the request under way changes something of the company. Whoever
// checks the session reads it, so every route passes by the same rule.
export const requestContext = new AsyncLocalStorage<{ changes: boolean }>();

// In a company that may only read: reading, leaving, taking data out, protecting
// the account and reducing an access go on.
const allowed = [
  /^\/v1\/(sessions|mfa|sso|sso-logout)(\/|$)/,
  /^\/v1\/(me|access\/check|grants\/eligibility|privacy-requests)$/,
  /^\/v1\/notifications\//,
  /^\/v1\/conversations\/[^/]+\/exports$/,
  /^\/v1\/wiki\/export-jobs$/,
];
export function changesCompany(method: string, path: string, body?: unknown) {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return false;
  if (method === "DELETE" && /^\/v1\/grants\/[^/]+$/.test(path)) return false;
  // Taking someone out goes on. Bringing someone back does not.
  if (method === "PATCH" && /^\/v1\/members\/[^/]+$/.test(path))
    return (body as { state?: unknown } | null)?.state !== "suspended";
  return !allowed.some((rule) => rule.test(path));
}
