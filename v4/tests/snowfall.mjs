import { cancelEffectFrame } from "../ui/js/effect-frames.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Snowfall, winterDefault, swept, snowLimit, swirl, advanceWeather, forecast } from "../ui/js/snowfall.js";

test("seasonal default uses local calendar days across New Year", () => {
  assert.equal(winterDefault(new Date(2026,11,19,23,59)), false);
  assert.equal(winterDefault(new Date(2026,11,20)), true);
  assert.equal(winterDefault(new Date(2027,0,7,23,59)), true);
  assert.equal(winterDefault(new Date(2027,0,8)), false);
  assert.equal(winterDefault(new Date(2027,6,1)), false);
});

test("snow ends with the season, even for someone who switched it on by hand", () => {
  const button = { hidden:false, attrs:{}, setAttribute(k,v) { this.attrs[k] = v; } };
  const snow = Object.create(Snowfall.prototype);
  const old = { document:globalThis.document };
  globalThis.document = { hidden:true };
  try {
    Object.assign(snow, { button, enabled:true, flakes:[{}], ledges:[], resize:{ disconnect(){} }, reduced:{ matches:false } });
    let decorated;
    snow.decorate = on => { decorated = on; };
    snow.today = () => new Date(2027,0,7,23,59);
    snow.sync();
    assert.equal(button.hidden, false);
    assert.equal(button.attrs["aria-pressed"], "true");
    assert.equal(snow.flakes.length, 1);
    assert.equal(decorated, true);
    snow.today = () => new Date(2027,0,8);
    snow.sync();
    assert.equal(button.hidden, true);
    assert.equal(snow.flakes.length, 0);
    assert.equal(decorated, false);
    assert.equal(snow.enabled, true); // Next winter it is back as the user left it.
  } finally {
    globalThis.document = old.document;
  }
});

test("a quick sweep clears the path but not beyond its endpoints", () => {
  const a = { x:0, y:95 }, b = { x:220, y:95 };
  assert.ok(swept(112,90,a,b,34));
  assert.ok(swept(112,90,b,a,34));
  assert.ok(!swept(112,145,a,b,34));
  assert.ok(!swept(280,95,a,b,34));
  assert.ok(swept(222,95,b,b,34));
});

test("accumulation stays shallow and varied on wide panels", () => {
  const heights = Array.from({ length:1000 }, (_,i) => snowLimit(i));
  assert.ok(Math.max(...heights) < 10);
  assert.ok(Math.min(...heights) > 3);
  assert.ok(Math.max(...heights) - Math.min(...heights) > 4);
});

test("wind eases toward a new forecast independently of frame rate", () => {
  const a = { slope:-.34, speed:1, density:1 }, b = { ...a };
  const target = { slope:-.5, speed:.75, density:1.2 };
  for (let i=0;i<360;i++) advanceWeather(a,target,1/60);
  advanceWeather(b,target,6);
  for (const key of Object.keys(a)) assert.ok(Math.abs(a[key]-b[key]) < 1e-10);
  assert.ok(a.slope > target.slope && a.slope < -.34);
  assert.ok(a.density > 1 && a.density < target.density);
  const next = forecast();
  assert.ok(next.slope > -1 && next.slope < 0 && next.speed > 0 && next.density > 0);
});

test("the pointer swirls nearby flakes gently on opposite tangents", () => {
  const cursor = { x:100, y:120 };
  const push = x => {
    const p = { x, y:120, vx:0, vy:0 };
    swirl(p,cursor,cursor,1,1/60);
    return p;
  };
  assert.equal(push(100).vy,0);
  assert.equal(push(210).vy,0);
  assert.ok(push(140).vy > 0 && push(140).vy < 10);
  assert.equal(push(60).vy,-push(140).vy);
});

test("scrolling freezes panel accumulation and reuses the same strip", () => {
  const snow = Object.create(Snowfall.prototype);
  const pile = [{depth:5}];
  const panel = { scrolls:true, visible:true, pile, y:100, left:0, n:1, strip:{}, cap:{} };
  const calls = [];
  Object.assign(snow, {
    ledges:[panel], scrolling:.12, flakes:[], last:100, untilForecast:60,
    weather:{slope:-.34,speed:1,density:1}, target:{slope:-.34,speed:1,density:1},
    spin:0, canvas:{}, ctx:{clearRect(){}}, baseCount:0,
    measure(){ calls.push("measure"); this.dirty=false; },
    moved(){ calls.push("read"); return false; },
    paintStrip(l){ calls.push("paint"); Snowfall.prototype.paintStrip.call(this,l); }
  });
  const old = globalThis.requestAnimationFrame;
  const cancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  try {
    snow.tick(140);
    cancelEffectFrame(snow.frame);
    snow.tick(180);
    assert.deepEqual(calls,[]);
    assert.equal(panel.pile,pile);
    assert.equal(pile[0].depth,5);
    cancelEffectFrame(snow.frame);
    snow.tick(230);
    assert.deepEqual(calls,["measure","paint"]);
    assert.equal(panel.pile,pile);
  } finally {
    cancelEffectFrame(snow.frame);
    globalThis.requestAnimationFrame = old;
    globalThis.cancelAnimationFrame = cancel;
  }
});
