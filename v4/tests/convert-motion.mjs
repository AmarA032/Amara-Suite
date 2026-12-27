import test from "node:test";
import assert from "node:assert/strict";
import { dragValue, advanceSwitch } from "../ui/js/convert-motion.js";

test("Ctrl changes only subsequent slider travel, including RTL and limits", () => {
  const move = (v, dx, ctrl = false, rtl = false) => dragValue(v, dx, 255, 14, 38, ctrl, rtl);
  assert.equal(move(22, 50), 27);
  assert.equal(move(22, 50, true), 23);
  assert.equal(move(23, 0), 23);
  assert.equal(move(23, 50, true, true), 22);
  assert.equal(move(23, 500), 38);
  assert.equal(move(23, -500), 14);
  let v = 22;
  for (let i = 0; i < 50; i++) v = move(v, 1, true);
  assert.ok(Math.abs(v - 23) < 1e-9);
});

test("a switch reverses in flight and the shared frame loop can stop", () => {
  const s = { x: 0, velocity: 0, goal: 1 };
  advanceSwitch(s, .048);
  const before = s.x;
  assert.ok(before > 0 && before < 1);
  s.goal = 0;
  advanceSwitch(s, .001);
  assert.ok(s.x > before && s.x - before < .02);
  for (let i = 0; i < 60; i++) advanceSwitch(s, 1 / 60);
  assert.equal(advanceSwitch(s, 1 / 60), false);
  assert.ok(Math.abs(s.x) < .001);
});
