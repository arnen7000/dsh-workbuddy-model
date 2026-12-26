// 图片请求预算契约：宿主 resolveImageRequestBudget() 依赖 requestImageBudgetCount
// 做等分除数；缺失会让 maxImageBytes 变成 NaN，触发 INVALID_ATTACHMENT_REF。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const indexBundle = readFileSync(join(root, "lib/index.js"), "utf8");

const budgets = (() => {
  const block = /const REQUEST_IMAGE_BUDGETS = \{([^}]*)\}/u.exec(indexBundle)?.[1];
  assert.ok(block, "找不到 REQUEST_IMAGE_BUDGETS 定义");
  return Object.fromEntries(
    [...block.matchAll(/(\w+):\s*([0-9]+)/gu)].map((m) => [m[1], Number(m[2])])
  );
})();

test("REQUEST_IMAGE_BUDGETS 满足当前宿主 pi-ai 的不变式", () => {
  const {
    maxRequestImageBytes,
    requestImageBudgetCount,
    requestImageMaxBytes,
    requestImagePixelBudget,
  } = budgets;
  assert.equal(Number.isSafeInteger(requestImageBudgetCount), true);
  assert.ok(requestImageBudgetCount >= 1);
  assert.ok(requestImageBudgetCount <= Math.floor(maxRequestImageBytes / 4));
  // 宿主：Math.min(3 * Math.floor(maxRequestImageBytes / requestImageBudgetCount / 4), requestImageMaxBytes)
  const allocatedBytes = Math.floor(maxRequestImageBytes / requestImageBudgetCount / 4) * 3;
  const maxImageBytes = Math.min(allocatedBytes, requestImageMaxBytes);
  assert.ok(Number.isSafeInteger(maxImageBytes) && maxImageBytes > 0);
  assert.equal(maxImageBytes, 786432);
  assert.ok(Number.isSafeInteger(requestImagePixelBudget) && requestImagePixelBudget > 0);
});
