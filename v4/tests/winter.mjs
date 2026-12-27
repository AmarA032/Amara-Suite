import { test } from "node:test";
import assert from "node:assert/strict";
import { floorLimit } from "../ui/js/snowfall.js";
import { swayStep, catchFlake, shed, treeSpots } from "../ui/js/winter.js";

test("snow on the window floor makes low hills that never reach the controls", () => {
  const heights = Array.from({ length:800 }, (_,i) => floorLimit(i));
  assert.ok(Math.max(...heights) <= 16);
  assert.ok(Math.min(...heights) >= 3);
  assert.ok(Math.max(...heights) - Math.min(...heights) > 6);
});

test("a pushed tree swings slowly, both ways, and comes to rest", () => {
  const s = { angle:0, speed:24 };
  let left = 0, right = 0, time = 0, firstPeak = 0;
  while (swayStep(s,1/60) && time < 30) {
    time += 1/60;
    if (s.angle > right) { right = s.angle; firstPeak = time; }
    left = Math.min(left,s.angle);
  }
  assert.ok(right > 3 && right < 9, `${right}`);
  assert.ok(left < -1.5);
  assert.ok(firstPeak > .25);
  assert.ok(time > 2 && time < 12, `${time}`);
  assert.equal(s.angle, 0);
});

test("branches fill up, stop at full, and give everything back when shaken", () => {
  const spots = treeSpots.map(s => ({ ...s, level:0, sx:s.x, sy:s.y, reach:4 }));
  const first = spots[0];
  assert.equal(catchFlake(spots,{ x:first.sx+20, y:first.sy+1 },first.sy-1,() => 0), null);
  assert.equal(catchFlake(spots,{ x:first.sx, y:first.sy-3 },first.sy-5,() => 0), null);
  for (let i=0;i<40;i++) catchFlake([first],{ x:first.sx, y:first.sy+1 },first.sy-1,() => 0);
  assert.equal(first.level, 1);
  const powder = shed(spots);
  assert.equal(powder.length, 4);
  assert.ok(spots.every(s => s.level === 0));
  assert.equal(shed(spots).length, 0);
});
