import assert from "node:assert/strict";
import { test } from "node:test";
import { changesCompany } from "../apps/api/dist/identity/request-context.js";

test("a company that may only read still reads, exports, leaves and reduces access", () => {
  for (const [method, path, body] of [
    ["GET", "/v1/wiki/pages"],
    ["POST", "/v1/sessions"],
    ["POST", "/v1/mfa/step-up"],
    ["POST", "/v1/conversations/a/exports"],
    ["POST", "/v1/wiki/export-jobs"],
    ["DELETE", "/v1/grants/a"],
    ["PATCH", "/v1/members/a", { state: "suspended" }],
    ["PATCH", "/v1/members/a", { state: "closed" }],
    ["DELETE", "/v1/service-clients/a"],
    ["DELETE", "/v1/shares/a"],
    ["DELETE", "/v1/members/invitations/a"],
    ["DELETE", "/v1/notification-preferences/a/delivery"],
    ["POST", "/v1/service-clients/a/rotate"],
    ["PATCH", "/v1/groups/a/members"],
    ["DELETE", "/v1/channel-links/a"],
    ["DELETE", "/v1/installations/a"],
    ["DELETE", "/v1/external-identities/a"],
    ["DELETE", "/v1/idp-connections/a"],
    ["DELETE", "/v1/ingestion/sources/a/connection"],
    ["DELETE", "/v1/editor/pages/a/publication"],
    ["DELETE", "/v1/turns/a/generation"],
  ])
    assert.equal(
      changesCompany(method, path, body),
      false,
      `${method} ${path}`,
    );
  for (const [method, path, body] of [
    ["POST", "/v1/wiki/pages"],
    ["POST", "/v1/wiki/import-jobs"],
    ["PUT", "/v1/editor/a/draft"],
    ["POST", "/v1/sources/files"],
    ["POST", "/v1/conversations/a/turns"],
    ["POST", "/v1/grants"],
    ["POST", "/v1/members"],
    ["DELETE", "/v1/sources/a/documents"],
    ["DELETE", "/v1/wiki/pages/a"],
    ["DELETE", "/v1/conversations/a"],
    ["POST", "/v1/service-clients"],
    ["POST", "/v1/groups"],
    ["PATCH", "/v1/members/a", { state: "active" }],
    ["PATCH", "/v1/members/a"],
  ])
    assert.equal(changesCompany(method, path, body), true, `${method} ${path}`);
});
