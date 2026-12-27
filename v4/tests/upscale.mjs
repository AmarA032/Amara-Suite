import assert from "node:assert/strict";
import test from "node:test";
import { upscalePlan } from "../ui/js/pages/ai.js";

const video = { kind: "video", width: 2560, height: 1440 };
const plan = overrides => upscalePlan({
  file: video, model: "auto", size: "4K", scale: 4, look: "natural", speed: "fast", ...overrides,
});

test("4K overrides a stale 4x preset, including portrait video", () => {
  assert.deepEqual(plan().outDim, { w2: 3840, h2: 2160 });
  assert.deepEqual(plan().request, { model: "up_general", scale: 2, target_short: 2160 });
  assert.deepEqual(plan({ file: { ...video, width: 1440, height: 2560 } }).outDim, { w2: 2160, h2: 3840 });
  assert.deepEqual(plan({ size: "4x" }).request, { model: "up_general", scale: 4, target_short: null });
  for (const size of ["1080p", "1440p"]) assert.equal(plan({ size }).request.target_short, parseInt(size));
});

test("automatic selection respects manual settings and input type", () => {
  assert.equal(plan({ model: "up_x2plus" }).request.model, "up_x2plus");
  assert.equal(plan({ model: "up_span2" }).request.model, "up_span2");
  assert.equal(plan({ denoiseCustom: true }).request.model, "up_general");
  assert.equal(plan({ speed: "quality" }).request.model, "up_general");
  assert.equal(plan({ look: "anime" }).request.model, "up_anime_video");
  assert.equal(plan({ look: "detail", file: { ...video, kind: "image" } }).request.model, "up_x4plus");
  assert.equal(plan({ file: { ...video, width: 1280, height: 720 } }).request.model, "up_general");
});
