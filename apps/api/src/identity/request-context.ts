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
  // A new secret ends the former one.
  /^\/v1\/service-clients\/[^/]+\/rotate$/,
  // Refuses there whoever is not in the group yet.
  /^\/v1\/groups\/[^/]+\/members$/,
  /^\/v1\/conversations\/[^/]+\/exports$/,
  /^\/v1\/wiki\/export-jobs$/,
];
// Late payment never keeps an access open: whatever takes one away goes on.
const withdrawals = [
  /^\/v1\/(grants|service-clients|shares|channel-links|installations|external-identities|idp-connections)\/[^/]+$/,
  /^\/v1\/ingestion\/sources\/[^/]+\/connection$/,
  /^\/v1\/editor\/pages\/[^/]+\/publication$/,
  /^\/v1\/turns\/[^/]+\/generation$/,
  /^\/v1\/members\/invitations\/[^/]+$/,
  /^\/v1\/notification-preferences\/[^/]+\/delivery$/,
];
export function changesCompany(method: string, path: string, body?: unknown) {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return false;
  if (method === "DELETE" && withdrawals.some((rule) => rule.test(path)))
    return false;
  // Taking someone out goes on. Bringing someone back does not.
  const { state } = (body ?? {}) as { state?: unknown };
  if (method === "PATCH" && /^\/v1\/members\/[^/]+$/.test(path))
    return state !== "suspended" && state !== "closed";
  return !allowed.some((rule) => rule.test(path));
}
