import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PATHS, sunAt } from "../ui/js/setup-sky.js";

test("the sun rises from the left to the top while installing", () => {
  const steps = [0, 0.25, 0.5, 0.75, 1].map((p) => sunAt(PATHS.rise, p));
  for (let i = 1; i < steps.length; i++) {
    assert.ok(steps[i].angle < steps[i - 1].angle && steps[i].heat > steps[i - 1].heat);
  }
  assert.equal(steps.at(-1).angle, 90);
});

test("the sun sets to the right and fades while removing", () => {
  const [begin, end] = [sunAt(PATHS.set, 0), sunAt(PATHS.set, 1)];
  assert.equal(begin.angle, 90);
  assert.ok(end.angle < 60 && end.heat < begin.heat && end.top > begin.top);
  assert.deepEqual(sunAt(PATHS.set, 7), end);
});

test("every word on the screens exists in all languages, with the same places to fill", () => {
  const page = readFileSync(new URL("../ui/js/setup.js", import.meta.url), "utf8");
  const used = [...page.matchAll(/say\("([a-z_.]+)"/g)].map((m) => m[1]);
  for (const kind of ["new", "upd", "same", "old"]) for (const part of ["title", "sub", "btn"]) used.push(`setup.${kind}_${part}`);
  assert.ok(used.length > 30);
  const folder = new URL("../../locales/", import.meta.url);
  const read = (file) => JSON.parse(readFileSync(new URL(file, folder), "utf8"));
  const places = (text) => (text.match(/\{\w+\}/g) ?? []).sort();
  const en = read("en.json");
  for (const file of readdirSync(folder).filter((f) => f.endsWith(".json"))) {
    const own = read(file);
    for (const key of used) {
      assert.ok(own[key], `${file} has no ${key}`);
      assert.deepEqual(places(own[key]), places(en[key]), `${file} ${key}`);
    }
  }
});
