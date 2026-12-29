import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";

globalThis.document = { getElementById: () => null };
globalThis.window = {
  __TAURI__: { core: { invoke: async (cmd, args) => {
    if (cmd === "get_history") return [];
    if (cmd === "set_taskbar_progress") return;
    return args.run();
  } } },
};
const { executeToolJob, ensureDepsOrPrompt, hooks, state, bindJobInput, stopToolJob } = await import("../ui/js/core.js");
const { sounds } = await import("../ui/js/feel.js");
state.settings.system_notify = false;
const idle = [];
hooks.onAllJobsIdle = ok => idle.push(ok);
let successes = 0;
sounds.click = sounds.error = () => {};
sounds.success = () => successes++;
const run = (tool, fn) => executeToolJob(tool, tool, "test", () => ({ run: fn }));

test("complete and partial failures suppress success and power actions", async () => {
  for (const ok_count of [0, 1]) {
    await run("images", () => ({ ok_count, fail_count: 1 }));
    assert.equal(state.jobs.images.state, "err");
    assert.equal(state.jobs.images.succeededAt, null);
    assert.equal(state.tasks[0].status, "error");
    assert.equal(idle.pop(), false);
    assert.equal(successes, 0);
  }
});

test("a concurrent cancellation vetoes the group, but a fresh job can succeed", async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const other = run("convert", () => waiting);
  await run("images", () => { throw new Error("CANCELLED"); });
  assert.equal(state.jobs.images.state, "idle");
  assert.equal(state.jobs.images.succeededAt, null);
  assert.equal(idle.length, 0);
  release({});
  await other;
  assert.ok(Number.isFinite(state.jobs.convert.succeededAt));
  assert.equal(state.jobs.images.succeededAt, null);
  assert.equal(idle.pop(), false);
  await run("images", () => ({ ok_count: 1, fail_count: 0, elapsed_sec: 0.25, before_total: 64, after_total: 40 }));
  assert.equal(idle.pop(), true);
  assert.equal(state.jobs.images.state, "ok");
  assert.ok(Number.isFinite(state.jobs.images.succeededAt));
});

test("group result preserves failures, suppresses hidden UI, then resets", async () => {
  const results = [];
  hooks.onJobSettled = (...args) => results.push(args);
  const before = successes;
  state.powerMode = "ultra";
  let finish;
  const wait = run("convert", () => new Promise(resolve => { finish = resolve; }));
  await run("images", () => { throw new Error("CANCELLED"); });
  await run("images", () => { throw new Error("failure"); });
  finish({});
  await wait;
  assert.equal(successes, before);
  assert.equal(idle.pop(), false);
  state.powerMode = "normal";
  await run("images", () => ({}));
  assert.deepEqual(results, [["cancelled", false], ["error", false], ["error", true], ["done", true]]);
  assert.equal(idle.pop(), true);
  delete hooks.onJobSettled;
});

test("stop only clears the original input after an explicit removal and confirmed cancellation", async () => {
  const original = window.__TAURI__.core.invoke;
  const slot = state.jobs.speed;
  try {
    for (const outcome of ["stop", "remove", "rejected", "finished", "replaced", "error"]) {
      const calls = [];
      window.__TAURI__.core.invoke = async (cmd, args) => {
        if (cmd !== "cancel_job") return original(cmd, args);
        calls.push(args.jobId);
        return outcome !== "rejected";
      };
      const file = { name: "clip.mp4" };
      const editor = { file };
      bindJobInput("speed", "spd-clr", editor, () => { editor.file = null; });
      let finish, fail;
      const pending = run("speed", () => new Promise((ok, err) => { finish = ok; fail = err; }));
      await Promise.all([stopToolJob(slot, outcome !== "stop"), stopToolJob(slot, true)]);
      assert.deepEqual(calls, [slot.jobId]);
      assert.equal(editor.file, file);
      assert.equal(slot.stopping, outcome !== "rejected");
      const replacement = { name: "next.mp4" };
      if (outcome === "replaced") editor.file = replacement;
      if (outcome === "finished") finish({});
      else fail(new Error(outcome === "error" ? "Worker failed" : "CANCELLED"));
      await pending;
      assert.equal(editor.file, outcome === "remove" ? null : outcome === "replaced" ? replacement : file);
      assert.equal(slot.stopping, false);
    }
  } finally {
    window.__TAURI__.core.invoke = original;
    slot.boundInput = null;
  }
});

test("folder selection and image options reach the native job", async () => {
  const { renderImages } = await import("../ui/js/pages/image_tools.js");
  const handlers = {};
  document.getElementById = id => id.startsWith("im-") ? {
    addEventListener: (_, handler) => { handlers[id] = handler; },
  } : null;
  let submitted;
  window.__TAURI__.dialog = { open: async () => "folder" };
  window.__TAURI__.core.invoke = async (cmd, args) => {
    if (cmd === "list_image_files") {
      assert.equal(args.dir, "folder");
      return ["one.JPG", "two.png", "one.JPG"];
    }
    if (cmd === "start_batch_images") {
      submitted = args.req;
      return { ok_count: 2, fail_count: 0, elapsed_sec: 0.25, before_total: 64, after_total: 40 };
    }
    if (cmd === "get_history") return [];
  };
  sounds.toggle = () => {};
  state.activePage = "images";
  const ws = { querySelectorAll: () => [] };
  hooks.renderPage = () => renderImages(ws);
  hooks.renderPage();
  await handlers["im-pick-dir"]({ stopPropagation() {} });
  handlers["im-comp"]({ target: { value: 1 } });
  handlers["im-exif"]();
  handlers["im-go"]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(submitted.paths, ["one.JPG", "two.png"]);
  assert.equal(submitted.keep_exif, true);
  assert.equal(submitted.compression, 1);
});

test("Whisper repair waits for explicit consent and supports CPU fallback", async () => {
  const elements = new Map();
  let onChange;
  const checkbox = {
    dataset: { depOpt: "whisper_cublas" },
    addEventListener: (_, handler) => { onChange = handler; },
    closest: () => null,
  };
  const el = id => {
    if (!elements.has(id)) elements.set(id, {
      style: {}, addEventListener() {}, removeEventListener() {},
      querySelectorAll: () => [checkbox],
    });
    return elements.get(id);
  };
  globalThis.document = { getElementById: el, addEventListener() {}, removeEventListener() {} };
  hooks.renderPage = () => {};
  const installs = [];
  window.__TAURI__.core.invoke = async (cmd, args) => {
    if (cmd === "cmd_check_missing_deps") return [{
      id: "whisper_cublas", name: "NVIDIA cuBLAS", kind: "runtime",
      files_note: "cublas64_11.dll", source_host: "developer.download.nvidia.com",
      install_dir: "whisper/cuda", size_bytes: 61234227, approx: true, optional: true,
    }];
    if (cmd === "cmd_install_component") installs.push(args.componentId);
  };
  for (const choice of ["cancel", "cpu", "download"]) {
    const pending = ensureDepsOrPrompt({ tool: "subtitles", use_gpu: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(installs, []);
    assert.match(el("dep-list").innerHTML, /cublas64_11.dll/);
    assert.match(el("dep-list").innerHTML, /developer.download.nvidia.com/);
    if (choice === "cancel") await el("dep-cancel").onclick();
    else {
      if (choice === "cpu") {
        checkbox.checked = false;
        onChange();
      }
      await el("dep-confirm").onclick();
    }
    assert.equal(await pending, choice !== "cancel");
    assert.deepEqual(installs, choice === "download" ? ["whisper_cublas"] : []);
  }
});

test("subtitle controls reflect CPU, missing cuBLAS, ready CUDA and first install in every locale", async () => {
  const { renderSubtitles } = await import("../ui/js/pages/ai.js");
  globalThis.document = {
    getElementById: id => id.startsWith("sub-") ? { addEventListener() {} } : null,
  };
  const ws = { querySelectorAll: () => [], querySelector: () => null };
  renderSubtitles(ws);
  const dir = new URL("../../locales/", import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith(".json"))) {
    const strings = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    state.locale = { lang: file.slice(0, -5), strings };
    for (const [gpu, missing, ready, action] of [
      [false, true, false, null],
      [true, true, false, "sub.cuda_repair"],
      [true, false, true, null],
      [true, false, false, "sub.cuda_add"],
    ]) {
      state.ai.inv = { whisper_cpu: true, whisper_needs_cublas: missing, whisper_cuda: ready, models: [] };
      state.ai.subtitles.useGpu = gpu;
      renderSubtitles(ws);
      assert.equal(ws.innerHTML.includes('id="sub-dl-cuda"'), Boolean(action));
      if (action) assert.ok(ws.innerHTML.includes(strings[action]));
      assert.equal(ws.innerHTML.includes(strings["sub.cuda_missing"]), gpu && missing);
    }
  }
});

test("active jobs can complete while decorative effects are paused", async () => {
  const { pauseEffects } = await import("../ui/js/effect-frames.js");
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  const jobs = ["convert", "download"].map(tool => run(tool, () => waiting));
  pauseEffects(true);
  try {
    finish({});
    await Promise.all(jobs);
    assert.equal(state.jobs.convert.state, "ok");
    assert.equal(state.jobs.download.state, "ok");
  } finally {
    pauseEffects(false);
  }
});

test("mini follows the selected job, then the oldest still running", async () => {
  const { nextJob } = await import("../ui/js/power-saver.js");
  const jobs = { a: { jobId: "new", running: true }, b: { jobId: "old", running: true } };
  const tasks = [jobs.a, { jobId: "done" }, jobs.b];
  assert.equal(nextJob(jobs, tasks, "new"), jobs.a);
  assert.equal(nextJob(jobs, tasks), jobs.b);
  jobs.a.running = false;
  assert.equal(nextJob(jobs, tasks, "new"), jobs.b);
  jobs.b.running = false;
  assert.equal(nextJob(jobs, tasks), undefined);
});

test("saver holds the outcome, the countdown can be cancelled, and only wake restores", async () => {
  const { installPowerSaver, updateCounter, miniStatus, restorePower } = await import("../ui/js/power-saver.js");
  const originalDocument = globalThis.document;
  const originalInvoke = window.__TAURI__.core.invoke;
  const controls = [];
  const handlers = {};
  const elements = {};
  const previous = { jobs: state.jobs, locale: state.locale, settings: state.settings, platform: state.platform };
  const make = tag => {
    const el = {
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {}, append() {}, replaceChildren() {},
      addEventListener(name, fn) { handlers[name] = fn; },
      showModal() { this.open = true; }, close() { this.open = false; },
      animate() { return { finished: Promise.resolve(), cancel() {} }; },
      matches: () => true,
    };
    if (tag === "label") {
      const select = make("select"), span = make("span");
      el.querySelector = selector => selector === "select" ? select : span;
      controls.push(select);
    }
    elements[tag] = el;
    return el;
  };
  const saved = Object.fromEntries(["matchMedia", "getComputedStyle", "Option"].map(k => [k,globalThis[k]]));
  globalThis.document = {
    body: make("body"), documentElement: make("html"),
    createElement: make, getElementById: () => null,
    querySelector: () => ({ matches: () => true, prepend() {} }),
  };
  globalThis.matchMedia = () => ({ matches:false });
  globalThis.getComputedStyle = el => el.style;
  globalThis.Option = class {};
  window.addEventListener = () => {};
  const calls = [];
  window.__TAURI__.core.invoke = async (cmd,args) => { calls.push([cmd,args]); };
  state.locale = { lang:"tr", strings: { "power.done":"Bitti", "wd.cancel":"İptal" } };
  state.jobs = { convert: { jobId:"one", running:true, pct:10 } };
  state.platform = "windows";
  try {
    installPowerSaver(() => {}, () => miniStatus());
    elements.dialog.style = {};
    hooks.syncPower();
    controls[0].onchange({target:{value:"saver"}});
    updateCounter({ jobId:"one", pct:62.4 });
    assert.equal(elements.output.textContent, "%62,4");
    state.jobs.convert.running = false;
    hooks.onJobSettled("done", true);
    assert.equal(elements.output.textContent, "Bitti");
    assert.equal(state.powerMode, "saver");
    miniStatus("15 s");
    assert.equal(elements.button.hidden, false);
    elements.button.onclick({stopPropagation(){}});
    assert.equal(elements.output.textContent, "Bitti");
    restorePower();
    assert.equal(state.powerMode, "normal");
    assert.deepEqual(calls.filter(([cmd])=>cmd==="cmd_power_saver").map(([,args])=>args.enabled), [true,false]);
  } finally {
    Object.assign(state, previous);
    delete hooks.syncPower;
    delete hooks.onJobSettled;
    delete window.addEventListener;
    window.__TAURI__.core.invoke = originalInvoke;
    globalThis.document = originalDocument;
    Object.assign(globalThis,saved);
  }
});

test("duplicate finder bounds large lists and never selects similar assets or the keeper", async () => {
  const { dedupePage, exactCopies, clearDedupe } = await import("../ui/js/pages/pro_tools.js");
  const files = Array.from({ length: 2610 }, (_, i) => ({ path: "texture-" + i, size: 2048 }));
  const result = { exact_groups:[{ kind:"exact", signature:"sig", files:files.slice(0,3) }],
    similar_groups:[{ kind:"similar", files }] };
  const { groups, pages } = dedupePage(result, 0);
  assert.equal(pages,109);
  assert.deepEqual(exactCopies(groups).map(x=>x.path), ["texture-1","texture-2"]);
  assert.equal(exactCopies(dedupePage(result,1).groups).length,0);
  assert.equal(groups.flatMap(g=>g.files).length,26);
  assert.equal(dedupePage(result,pages-1).groups[0].files.at(-1).path,"texture-2609");
  const d = { result, selected:new Set(["texture-1"]), page:54 };
  clearDedupe(d);
  assert.equal(d.result,null);
  assert.equal(d.selected.size,0);
  assert.equal(d.page,0);
});

test("a refused file says why in the user's language", async () => {
  const { explain, picturesAmong, readFile, IMG_EXTS } = await import("../ui/js/core.js");
  const previous = { locale: state.locale, tauri: globalThis.window.__TAURI__ };
  const files = {
    "a.mp4": { kind: "video", ext: "mp4" }, "really a photo.mp4": { kind: "image", ext: "jpg", image_compressible: true },
    "photo.jfif": { kind: "image", ext: "jpg", image_compressible: true }, "icon.ico": { kind: "image", ext: "ico" },
  };
  globalThis.window.__TAURI__ = { core: { invoke: async (_, { path }) => { if (!files[path]) throw "FILE_EMPTY: the file has no content"; return files[path]; } } };
  try {
    const { readFile: tr } = await import("node:fs/promises");
    state.locale = { lang: "tr", strings: JSON.parse(await tr(new URL("../../locales/tr.json", import.meta.url), "utf8")) };
    assert.equal(explain("FILE_SILENT: there is no sound in this file"), "Bu dosyada ses yok.");
    assert.equal(explain("[1/3] a.heic — error: FILE_BROKEN: the file is damaged"), "[1/3] a.heic — error: Bu dosya bozuk ya da eksik, o yüzden açılamıyor.");
    assert.equal(explain("Error: FILE_NOT_HERE"), "Bu araç bu dosyayı açamaz");
    assert.equal(explain("some other error"), "some other error");
    assert.equal((await readFile("a.mp4", ["video", "audio"])).kind, "video");
    assert.equal(await readFile("really a photo.mp4", ["video", "audio"]), null);
    assert.equal((await readFile("really a photo.mp4", ["video", "compressible"])).ext, "jpg");
    assert.equal(await readFile("icon.ico", ["video", "compressible"]), null);
    assert.equal(await readFile("nothing.mp4", ["video"]), null);
    assert.deepEqual(await picturesAmong(["x.PNG", "photo.jfif", "a.mp4", "nothing.bin"], IMG_EXTS), ["x.PNG", "photo.jfif"]);
  } finally {
    state.locale = previous.locale;
    globalThis.window.__TAURI__ = previous.tauri;
  }
});
