import assert from "node:assert/strict";
import { test } from "node:test";
import { turnEvents } from "../apps/api/dist/conversation/protocol.js";

test("conversation event cursors remain stable across reconnects", () => {
  const result = {
    state: "partial",
    answer: [{ text: "Verified text", citation: 1 }],
    citations: [{ href: "/versioned", excerpt: "Verified text" }],
  };
  const first = turnEvents("turn", "completed", result);
  const replay = turnEvents("turn", "completed", result).filter(
    ({ seq }) => seq > 2,
  );
  assert.deepEqual(replay, first.slice(2));
  assert.deepEqual(
    first.map(({ type }) => type),
    ["processing", "delta", "citation", "partial", "completed"],
  );
});

test("cancellation, failure and processing do not emit stored answer bytes", () => {
  for (const state of ["cancelled", "error", "running", "queued"]) {
    const events = turnEvents("turn", state, { answer: [{ text: "PRIVATE" }] });
    assert.equal(JSON.stringify(events).includes("PRIVATE"), false);
  }
});
