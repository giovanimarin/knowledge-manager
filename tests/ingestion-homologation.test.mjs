import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  repositoryPath,
  originalDelivery,
} from "../scripts/homologation/private-github.mjs";

test("private rehearsal accepts only a dedicated repository namespace", () => {
  assert.equal(
    repositoryPath("owner/km-pkg05-private-test"),
    "/repos/owner/km-pkg05-private-test",
  );
  for (const repo of [
    undefined,
    "owner/product",
    "owner/km-pkg05-private-test/../product",
    "https://github.com/owner/km-pkg05-private-test",
  ])
    assert.throws(() => repositoryPath(repo));
});

test("real webhook ingestion requires original signature and the owned ref", () => {
  const ref = "refs/heads/km-lab-test";
  const key = "synthetic-secret";
  const body = JSON.stringify({ ref, other: "synthetic" });
  const sig = "sha256=" + createHmac("sha256", key).update(body).digest("hex");
  const id = "00000000-0000-4000-8000-000000000000";
  const event = {
    event: "push",
    request: {
      headers: { "X-GitHub-Delivery": id, "X-Hub-Signature-256": sig },
      payload: JSON.parse(body),
    },
  };
  assert.deepEqual(originalDelivery(event, key, ref), { body, id, sig });
  assert.throws(() => originalDelivery(event, key, ref + "-wrong"));
  assert.throws(() =>
    originalDelivery(
      { ...event, request: { ...event.request, payload: body + "\n" } },
      key,
      ref,
    ),
  );
  assert.throws(() => originalDelivery(event, "rotated", ref));
});
