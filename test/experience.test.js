import test from "node:test";
import assert from "node:assert/strict";
import { chooseProfile } from "../public/ui/experience.js";

test("Auto respects memory, CPU and network limits even with conflicting device hints", () => {
  const fast = { deviceMemory: 8, hardwareConcurrency: 8 };
  for (const constraint of [{ deviceMemory: 2 }, { hardwareConcurrency: 4 },
    { connection: { saveData: true } }, { connection: { effectiveType: "3g" } }]) {
    const device = { ...fast, ...constraint };
    assert.equal(chooseProfile("auto", device).limit, 48);
    assert.equal(chooseProfile("full", device).limit, 160);
  }
  assert.equal(chooseProfile("auto", {}).limit, 96);
  assert.equal(chooseProfile("auto", fast).limit, 160);
  assert.equal(chooseProfile("lite", fast).concurrency, 2);
});
