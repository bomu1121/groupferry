import assert from "node:assert/strict";
import { chunkIds } from "../src/lib/avatarBatches.ts";

assert.deepEqual(chunkIds([]), [], "empty list makes no requests");
assert.deepEqual(chunkIds(["a"]), [["a"]], "single id stays in one batch");
assert.deepEqual(
  chunkIds(["a", "b", "c", "d", "e"], 2),
  [["a", "b"], ["c", "d"], ["e"]],
  "remainder becomes a final shorter batch"
);
assert.deepEqual(
  chunkIds(["a", "a", "b"], 10),
  [["a", "b"]],
  "duplicate ids are asked for once"
);
assert.deepEqual(
  chunkIds(["a", "", "b"], 10),
  [["a", "b"]],
  "empty ids are dropped"
);
assert.deepEqual(chunkIds(["a"], 0), [["a"]], "zero size falls back to one per batch");
const many = Array.from({ length: 120 }, (_, index) => `g${index}`);
const batches = chunkIds(many, 40);
assert.equal(batches.length, 3, "120 ids split into three requests");
assert.equal(batches.flat().length, 120, "no id is lost");

console.log(`avatar batching: ${7} cases passed`);
