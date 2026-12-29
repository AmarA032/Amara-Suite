// The setup and remove screens. Rust (setup_ui.rs) does the work, this page only shows it.
import { SetupSky, PATHS } from "./setup-sky.js";

const $ = (id) => document.getElementById(id);
const invoke = window.__TAURI__?.core.invoke ?? (await import("./setup-mock.js")).invoke;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = await invoke("setup_state");
const removing = state.mode === "remove";
const sky = new SetupSky($("sky"), removing ? PATHS.set : PATHS.rise, still);
let words = state.words;
let step = "ask"; // ask, work, done, failed
let folder = state.folder;
let folderIsBad = false;

export function fill(text, values = {}) {
  return text.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all);
}
const say = (key, values) => fill(words.strings[key] ?? key, values);

export function size(bytes, lang) {
  const [value, unit] = bytes >= 1e9 ? [bytes / 1e9, "gigabyte"] : [bytes / 1e6, "megabyte"];
  return new Intl.NumberFormat(lang, { style: "unit", unit, maximumFractionDigits: value < 10 && unit === "gigabyte" ? 1 : 0 }).format(Math.max(value, 1));
}

function screen() {
  const lang = words.lang;
  const now = { new: state.version, old: state.installed, size: size(state.size, lang) };
  const kind = `setup.${state.kind}`;
  if (removing) {
    const data = state.data > 0 ? { tick: say("remove.data", { size: size(state.data, lang) }) } : {};
    return {
      ask: { title: say("remove.title"), sub: say("remove.sub", now), go: say("remove.btn"), second: say("remove.keep"), ...data, note: state.running ? say("setup.running") : "" },
      work: { title: say("remove.working") },
      done: { title: say("remove.done_title"), sub: say(state.data > 0 && !$("tick").checked ? "remove.done_kept" : "remove.done_clean"), go: say("setup.close") },
      failed: { title: say("setup.fail_title"), sub: say("remove.fail_sub"), go: say("setup.retry"), second: say("setup.classic") },
    }[step];
  }
  return {
    ask: {
      title: say(`${kind}_title`), sub: say(`${kind}_sub`, now), go: say(`${kind}_btn`, now), folder: true,
      tick: state.kind === "new" ? say("setup.shortcut") : "",
      note: folderIsBad ? say("setup.folder_bad") : state.running ? say("setup.running") : "",
    },
    work: { title: say("setup.working") },
    done: { title: say("setup.done_title"), sub: say("setup.done_sub"), go: say("setup.open"), second: say("setup.close") },
    failed: { title: say("setup.fail_title"), sub: say("setup.fail_sub"), go: say("setup.retry"), second: say("setup.classic") },
  }[step];
}

function draw() {
  const now = screen();
  document.documentElement.lang = words.lang;
  document.documentElement.dir = words.rtl ? "rtl" : "ltr";
  document.title = say(removing ? "remove.window" : "setup.window");
  const text = (id, value) => { $(id).textContent = value || ""; $(id).hidden = !value; };
  text("title", now.title);
  text("sub", now.sub);
  text("go", now.go);
  text("second", now.second);
  text("note", now.note);
  text("tick-text", now.tick);
  $("check").hidden = !now.tick;
  $("folder").hidden = !now.folder;
  $("path").textContent = folder;
  $("path").title = folder;
  $("change").textContent = say("setup.change");
  $("go").disabled = folderIsBad && step === "ask";
  $("close").disabled = step === "work";
  $("close").ariaLabel = say("setup.close");
  $("lang").ariaLabel = say("setup.language");
  $("lang").value = words.lang;
  $("lang-name").textContent = $("lang").selectedOptions[0]?.textContent ?? "";
  $("lang").parentElement.hidden = step === "work";
}

const wait = (ms) => new Promise((done) => setTimeout(done, still ? 0 : ms));

async function turnTo(next) {
  $("screen").classList.add("turning");
  await wait(280);
  step = next;
  draw();
  $("screen").classList.remove("turning");
}

// The sun goes three quarters of the way by itself and waits there until the work is really done.
async function follow(work) {
  const begin = performance.now();
  const from = sky.progress;
  let ended = false;
  const result = work.then(() => null, (error) => error ?? true).finally(() => { ended = true; });
  while (!ended || (!still && performance.now() - begin < 1500)) {
    const t = 1 - Math.exp(-(performance.now() - begin) / 900);
    sky.progress = from + (0.75 - from) * t;
    await new Promise((next) => setTimeout(next, 16));
  }
  const error = await result;
  const [start, goal, time] = [sky.progress, error ? 0 : 1, performance.now()];
  for (let t = still ? 1 : 0; ; t = Math.min(1, (performance.now() - time) / 800)) {
    sky.progress = start + (goal - start) * (1 - (1 - t) ** 3);
    if (t >= 1) return !error;
    await new Promise((next) => setTimeout(next, 16));
  }
}

async function work() {
  const tick = $("tick").checked;
  await turnTo("work");
  const good = await follow(removing ? invoke("setup_remove", { data: tick && state.data > 0 }) : invoke("setup_install", { folder, shortcut: tick }));
  if (good && !removing) sky.flash();
  await turnTo(good ? "done" : "failed");
}

const leave = (open) => invoke("setup_leave", { open, folder, lang: words.lang });

$("go").addEventListener("click", () => {
  if (step === "ask" || step === "failed") work();
  else if (step === "done") leave(!removing);
});
$("second").addEventListener("click", () => (step === "failed" ? invoke("setup_classic") : leave(false)));
$("close").addEventListener("click", () => leave(false));
$("change").addEventListener("click", async () => {
  const picked = await invoke("setup_folder", { start: folder });
  if (!picked) return;
  folder = picked.folder;
  folderIsBad = !picked.good;
  draw();
});
$("lang").addEventListener("change", async (event) => {
  words = await invoke("setup_words", { lang: event.target.value });
  draw();
});
addEventListener("keydown", (event) => {
  if (event.key === "Escape" && step !== "work") $("close").click();
  if (event.key === "Enter" && document.activeElement === document.body) $("go").click();
});
addEventListener("pointermove", (event) => sky.point(event.clientX / innerWidth * 2 - 1));
addEventListener("contextmenu", (event) => event.preventDefault());

$("lang").replaceChildren(...words.available.map((l) => new Option(l.label, l.code)));
$("tick").checked = !removing;
draw();
sky.run();
await document.fonts.ready;
await invoke("setup_show");
