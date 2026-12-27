import { createGlass } from "./glass.js";

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const small = matchMedia("(max-width: 760px)");
const tall = matchMedia("(min-height: 520px)");
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, k) => a + (b - a) * k;
const soft = (k) => k * k * (3 - 2 * k);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(" ")})`;

// shape number, colours (pale wall, deep corner, glass, ink, warm reflector), then place and size on desktop and phone
const LOOK = {
  hero:  [0, "#e4f1fb", "#74b4ea", "#f4f1ea", "#0b2c4a", "#ff8a3c", [.5, .43, .262], [.5, .39, .44]],
  video: [1, "#ffe3d2", "#ff5a22", "#ff5b2b", "#5c1602", "#ffd24a", [.5, .46, .265], [.5, .43, .42]],
  audio: [2, "#d2f4ea", "#14ab95", "#14b8a0", "#04382f", "#ffe07a", [.5, .42, .28], [.5, .55, .42]],
  photo: [3, "#fff1c4", "#ffb515", "#ffb41c", "#4a2f00", "#ff7a3c", [.49, .47, .26], [.52, .43, .42]],
  more:  [5, "#ffdfe8", "#f4497f", "#fb4a82", "#5d0829", "#ffc35a", [.925, .245, .112], [.8, .9, .17]],
  yours: [6, "#dbe9ff", "#2c6be0", "#3a78f2", "#08235c", "#9be8ff", [.5, .49, .265], [.5, .405, .36]],
  free:  [7, "#ffe9d6", "#ff7f3f", "#ff6a35", "#571a02", "#ffd24a", [.5, .482, .158], [.5, .385, .34]],
};
const scenes = [...document.querySelectorAll("[data-scene]")].map((el) => {
  const [shape, pale, deep, glass, ink, warm, wide, phone] = LOOK[el.dataset.scene];
  const stage = el.querySelector(".stage");
  return {
    el, stage, shape, pale: rgb(pale), deep: rgb(deep), glass: rgb(glass), ink: rgb(ink), warm: rgb(warm), wide, phone,
    word: el.querySelector(".word"), items: [...stage.querySelectorAll(".note, .line, .start, .files")], deck: el.querySelector(".deck"), fade: 1, top: 0, hold: 0, box: [0, 0, 1, 1], on: -1,
  };
});
const LAST = scenes.length - 1;

const canvas = document.getElementById("glass");
const root = document.documentElement;
const glass = createGlass(canvas);
for (const s of scenes) {                     // used when there is no graphics card, or the window is very low
  s.el.style.setProperty("--wall", `radial-gradient(90% 80% at 55% 50%, ${css(s.deep)}, ${css(s.pale)})`);
  s.el.style.setProperty("--own-ink", css(s.ink));
}

/* ---------- Titles go into one texture so the glass can bend them ---------- */
const ROW_W = 2048, ROW_H = 720, PAD = .05;        // a little air, so the last letter is never cut
const sheet = document.createElement("canvas");
sheet.width = ROW_W; sheet.height = ROW_H;
function fit(s) {                                  // where a title stands, and how large it goes into its row
  const w = s.word.getBoundingClientRect(), st = s.stage.getBoundingClientRect(), air = s === own ? w.height * .2 : 0;      // names have tails and accents
  s.k = Math.min(ROW_W * (1 - PAD * 2) / s.word.offsetWidth, ROW_H / (s.word.offsetHeight + air * 2)); s.air = air;
  s.box = [w.left - st.left - ROW_W * PAD / s.k, w.top - st.top - air, ROW_W / s.k, w.height + air * 2];
}
function drawTitle(s) {
  const g = sheet.getContext("2d"), look = getComputedStyle(s.word), k = s.k, i = scenes.indexOf(s);
  g.fillStyle = "#000"; g.fillRect(0, 0, ROW_W, ROW_H);
  g.fillStyle = "#fff"; g.textBaseline = "alphabetic"; g.font = `500 ${parseFloat(look.fontSize) * k}px ${look.fontFamily}`;
  const text = s.word.textContent, gap = parseFloat(look.letterSpacing) * k, line = s.word.offsetHeight * k, m = g.measureText(text);
  const base = s.air * k + (line - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent;
  let x = ROW_W * PAD;
  if ("letterSpacing" in g) { g.letterSpacing = `${gap}px`; g.fillText(text, x, base); g.letterSpacing = "0px"; }
  else for (const ch of text) { g.fillText(ch, x, base); x += g.measureText(ch).width + gap; }
  s.row = [i / scenes.length, Math.min(line + s.air * k * 2, ROW_H) / (ROW_H * scenes.length)];
  glass.row(i * ROW_H, sheet);
}
function drawTitles() {
  if (!glass) return;
  glass.titles(ROW_W, ROW_H * scenes.length);
  scenes.forEach(drawTitle);
}

/* ---------- "Yours": the giant word is a text field. What is typed stays in this page: never sent, never stored ---------- */
const own = scenes.find((s) => s.el.id === "yours"), field = document.getElementById("name"), caret = own.stage.querySelector(".caret"), prompt = own.stage.querySelector("label");
const INVITE = [own.word.textContent, "Your", "Your n", "Your na", "Your nam", "Your name"], ASK = [prompt.textContent, "Try another name"];      // the word rewrites itself, to show it can be written on
const ASIDE = [.5, .605, .208];                     // the padlock steps down when there is a name, so the name can be read
let nudge = 0, low = 0, told = 0, wait = 0;
function sizeName() {                              // long names get smaller letters
  own.el.style.setProperty("--fit", 1);
  own.el.style.setProperty("--fit", Math.min(1, vw * .84 / own.word.offsetWidth).toFixed(4));
}
function moveCaret() {
  const node = own.word.firstChild, end = node.length, w = own.word.getBoundingClientRect(), st = own.stage.getBoundingClientRect();
  const at = own.fade < 1 ? 0 : field.value.trim() && document.activeElement === field ? field.selectionEnd : end, r = document.createRange();
  r.setStart(node, 0); r.setEnd(node, at);
  const x = at ? r.getBoundingClientRect().right + w.height * (at === end ? .04 : -.01) : w.left - w.height * .05;
  caret.style.left = `${x - st.left}px`; caret.style.top = `${w.top - st.top + w.height * .13}px`;
  caret.style.width = `${Math.max(2, w.height * .026)}px`; caret.style.height = `${w.height * .74}px`;
}
function writeName() {
  const typed = field.value, blank = !typed.trim(), font = '500 100px "Zalando Sans Expanded"';
  own.fade = blank && document.activeElement === field ? .26 : 1;      // empty and waiting: the old word steps back
  own.word.textContent = !blank ? typed : own.fade < 1 ? INVITE.at(-1) : INVITE[told];
  prompt.textContent = ASK[blank ? 0 : 1];
  own.el.classList.toggle("asking", own.fade < 1);
  sizeName(); fit(own); if (glass) drawTitle(own);
  moveCaret(); stir();
  if (!document.fonts.check(font, typed)) document.fonts.load(font, typed).then((f) => f.length && writeName(), () => {});
  if (calm.matches && root.classList.contains("gl")) frame(performance.now());
}
function invite(dt, resting) {
  if (!resting || told === INVITE.length - 1 || field.value.trim() || document.activeElement === field) return;
  wait += dt;
  if (wait > (told ? 100 : 1000)) { wait = 0; told += 1; writeName(); }
}
prompt.addEventListener("click", () => { if (field.value.trim()) { field.value = ""; writeName(); } });      // the browser then moves on to the field
field.addEventListener("input", () => { nudge = 1; writeName(); });
field.addEventListener("focus", writeName);
field.addEventListener("blur", writeName);
field.addEventListener("keydown", (e) => { if (e.key === "Enter") field.blur(); });
for (const [on, what] of [[document, "selectionchange"], [field, "keyup"], [field, "pointerup"]]) on.addEventListener(what, () => { if (document.activeElement === field) moveCaret(); });

/* ---------- The first sculpture keeps turning into something else: by itself, or when it is pressed ---------- */
const FORMS = [0, 4, 8], CAT = 4, TURN = 1250, REST = 2700;      // ring, cat, notes
const form = { now: 0, to: 0, k: 0, rest: 1500, again: false }, turner = document.getElementById("turn");
function turn() {
  if (form.to !== form.now) { form.again = true; return; }       // pressed while it is still melting
  form.to = (form.now + 1) % FORMS.length; form.k = form.rest = 0; stir();
  if (calm.matches) { form.now = form.to; frame(performance.now()); }
}
// Which two shapes to melt together, and how far. The glass can only do two at once, so if the page is scrolled while it
// is still turning, it finishes that first, quickly, and then catches up with the page.
let late = null;
function sculpt(i, k, dt, resting) {
  const next = scenes[1].shape;
  if (i > 1) { form.now = form.to; late = null; }
  if (form.to !== form.now) {
    const away = i > 0 || k > .001;
    form.k += dt / TURN * (away ? 5 : 1); stir();
    if (form.k < 1) { late = away ? 0 : null; return [FORMS[form.now], FORMS[form.to], soft(form.k)]; }
    form.now = form.to; form.k = form.rest = 0;
    if (form.again && !away) turn();
    form.again = false;
  } else if (resting && !lite && (form.rest += dt) > REST) turn();
  if (late !== null) {
    const goal = i ? 1 : k;
    late = mix(late, goal, 1 - Math.exp(-dt / 70));
    if (Math.abs(goal - late) > .01) return [FORMS[form.now], next, late];
    late = null;
  }
  return i ? [scenes[i].shape, scenes[Math.min(i + 1, LAST)].shape, k] : [FORMS[form.now], next, k];
}
function face([from, to, m], sec) {
  const beat = sec % 3.7;
  return [from === CAT ? clamp(1 - m / .1) : to === CAT ? soft(clamp((m - .88) / .12)) : 0, calm.matches || beat > .18 ? 1 : Math.max(.1, Math.abs(beat / .09 - 1))];
}
turner.addEventListener("click", turn);

/* ---------- Layout: the scenes stay put, scrolling only drives the change from one to the next ---------- */
let vw = 1, vh = 1, scale = 1, quality = 1, fine = 1;
function measure() {
  root.classList.toggle("gl", Boolean(glass) && tall.matches);
  vw = innerWidth; vh = scenes[0].stage.offsetHeight;
  // The wall and the words are cheap: as sharp as the screen, capped in total pixels so a 4K monitor costs about the same
  // as a 1440p one. The glass is not, so it may be drawn coarser (fine), and is the first to give way on a slow card (scale).
  const sharp = Math.min(devicePixelRatio || 1, 2.25, Math.max(1, Math.sqrt(3.7e6 / (vw * vh))));
  quality = sharp * Math.min(1, scale / .64);
  fine = Math.min(1, Math.min(sharp, small.matches ? 1.75 : 1.5) * scale / quality);
  canvas.width = Math.round(vw * quality); canvas.height = Math.round(canvas.clientHeight * quality);
  sizeName();
  scenes.forEach((s, i) => { s.top = s.el.offsetTop; s.hold = i ? vh * .16 : 0; fit(s); });
  moveCaret();
  const [x, y, size] = place(scenes[0]);
  turner.style.cssText = `left:${x - size * .92}px;top:${y - size * .92}px;width:${size * 1.84}px;height:${size * 1.84}px`;
}

// Between two scenes the glass is a clear drop in daylight, so neighbouring colours never mix into mud.
const DAY = { pale: [.985, .972, .95], deep: [.885, .885, .875], glass: [.95, .955, .95] };
const now3 = (a, b, k, key) => a[key].map((v, i) => mix(v, b[key][i], k));
const tone = (a, b, k, key, arc) => now3(a, b, k, key).map((v, i) => mix(v, DAY[key][i], arc * .92));

const tilt = [0, 0], aim = [0, 0], bars = [.3, .5, .7, .5, .3];
let pos = null, born = 0, solid = 0, lastInk = "", current = 0;

function place(s) {
  const [x, y, r] = small.matches ? s.phone : s === own ? s.wide.map((v, n) => mix(v, ASIDE[n], low)) : s.wide;
  return [x * vw, y * vh, r * (small.matches ? vw : Math.min(vw * .82, vh * 1.28))];
}

// Words and buttons of one scene. here: 0 to 1 while they arrive, gone: 0 to 1 while they leave.
function show(s, here, gone, age, raw = 0) {
  const key = Math.round(here * 500) * 1e6 + Math.round(gone * 500) * 1e3 + Math.round(raw * 500);
  if (key === s.on && age > 2.4) return;
  s.on = key;
  s.items.forEach((n, j) => {
    const k = soft(clamp(here * 1.6 - j * .22)) * (1 - gone);
    n.style.opacity = k.toFixed(3);
    n.style.transform = k > .999 ? "none" : `translateY(${((1 - soft(clamp(here * 1.6 - j * .22))) * 40 - gone * 60).toFixed(1)}px)`;
  });
  if (s.deck) {
    const up = 1 - soft(clamp(here)), off = clamp(raw / .62) ** 1.6;       // in from below, all the way out over the top
    s.deck.style.transform = up + off < .001 ? "none" : `perspective(1400px) translateY(${((up * .5 - off * 1.12) * vh).toFixed(1)}px) rotateX(${(up * 46 - off * 22).toFixed(2)}deg) rotateZ(${(up * 9 - off * 7).toFixed(2)}deg)`;
    s.deck.style.opacity = here <= 0 || off >= 1 ? "0" : "1";
    if (off > .02) s.deck.classList.remove("open");
  }
  const live = here > .5 && gone < .5;
  if (s === own) {
    caret.style.opacity = here > .98 && gone < .02 ? "1" : "0";         // only once the word has set
    if (here <= 0 && told) { told = wait = 0; if (!field.value.trim()) writeName(); }
    if (s.live && !live) field.blur();                                 // scrolled on: put the phone keyboard away
  }
  s.live = live; s.stage.classList.toggle("live", live);
}

function frame(t, dt = 16.7) {
  const y = scrollY, ease = (rate) => 1 - Math.exp(-rate * dt / 1000);      // same feel at 60 and 180 Hz
  pos = pos === null || calm.matches ? y : mix(pos, y, ease(12));
  let i = 0;
  while (i < LAST && pos >= scenes[i + 1].top - .5) i += 1;
  const a = scenes[i], b = scenes[Math.min(i + 1, LAST)];
  let raw = a === b ? 0 : clamp((pos - a.top - a.hold) / Math.max(1, b.top - a.top - a.hold));
  if (calm.matches) raw = Math.round(raw);
  const k = soft(clamp(raw / .96)), arc = Math.sin(k * Math.PI);
  current = raw > .5 ? i + 1 : i;

  const ink = now3(a, b, k, "ink"), key = css(ink);
  if (key !== lastInk) {
    const pale = tone(a, b, k, "pale", arc);
    lastInk = key;
    root.style.setProperty("--ink", key); root.style.setProperty("--paper", css(pale));
    root.style.setProperty("--on", css(pale.map((v) => mix(v, 1, .6))));
  }
  const sec = t / 1000, age = calm.matches ? 9 : (t - born) / 1000;
  scenes.forEach((s, n) => {
    if (n === i) show(s, n ? 1 : clamp(age * .9 - .35), a === b ? 0 : clamp(raw / .3), age, raw);
    else if (n === i + 1) show(s, clamp((raw - .55) / .45), 0, 9);
    else show(s, 0, 0, 9);
  });

  const there = !solid ? 0 : calm.matches ? 9 : (t - solid) / 1000;             // the glass pops in when it is ready, the words don't wait for it
  const grow = 1 - 2 ** (-7 * clamp(there / 1.5)) * Math.cos(there * 7.5) * (there < 1.5 ? 1 : 0);
  aim.forEach((v, n) => { tilt[n] = mix(tilt[n], v, ease(4.4)); });
  if (!calm.matches) for (let n = 0; n < 5; n++) bars[n] = .2 + .62 * Math.abs(Math.sin(sec * (1.5 + n * .37) + n * 1.9) * Math.cos(sec * .83 + n)) ** .8 * [.62, .9, 1, .84, .6][n];
  if (!calm.matches) invite(dt, a === own && raw < .01);
  const pair = sculpt(i, k, calm.matches ? 0 : dt, i === 0 && raw < .01 && there > 1.6 && !calm.matches);
  nudge = mix(nudge, 0, ease(9)); low = mix(low, field.value.trim() || told ? 1 : 0, calm.matches ? 1 : ease(5));
  const A = place(a), B = place(b);
  const point = calm.matches ? 0 : (b === scenes[LAST] ? (a === b ? 1 : k) : 0) * Math.max(0, Math.sin(sec * 2.6)) ** 2 * vh * .02;      // the arrow nudges towards the buttons
  const at = [mix(A[0], B[0], k) + arc * vw * .05 * (i % 2 ? -1 : 1), mix(A[1], B[1], k) + (calm.matches ? 0 : Math.sin(sec * .9) * vh * .006) + point];

  // The drop swallows the old word and lets the new one out.
  const text = [], row = [];
  [a, b].forEach((s, n) => {
    const [x, top, w, h] = s.box, out = clamp(raw / .46), into = clamp((raw - .5) / .44);
    const z = calm.matches || a === b ? 1 : n ? 1 - (1 - into) ** 3 * (1 - into * .9) : 1 - out ** 1.8;
    const rise = s === scenes[0] ? (1 - soft(clamp(age / .9))) * h * .5 : 0;
    text.push((at[0] + (x - at[0]) * z) * quality, (at[1] + (top + rise - at[1]) * z) * quality, w * z * quality, h * z * quality);
    const seen = calm.matches ? (raw < .5 ? !n : n) : n ? into > 0 : out < 1;
    row.push(...s.row, n && a === b ? 0 : seen ? (s === scenes[0] ? clamp(age / .7) : s.fade) : 0);
  });
  const sway = calm.matches ? .45 : Math.sin(sec * .55) * .42 + .22;
  glass.draw({
    fine,
    at: at.map((v) => v * quality), size: mix(A[2], B[2], k) * (1 - arc * .1) * quality, tilt: [tilt[0], tilt[1] + .16], time: sec,
    a: pair[0], b: pair[1], mix: pair[2], face: face(pair, sec), spin: (i + mix(k, raw, .5)) * Math.PI * 2 + sway * (b === scenes[LAST] ? 1 - k * .6 : 1) + (calm.matches ? 0 : (1 - clamp(there / 1.6)) ** 3 * -5), show: clamp(grow, 0, 1.08), pulse: calm.matches ? 0 : nudge, bars,
    pale: tone(a, b, k, "pale", arc), deep: tone(a, b, k, "deep", arc), glass: tone(a, b, k, "glass", arc), ink, warm: now3(a, b, k, "warm"), text, row,
  });
}

/* ---------- Clock: at most about 90 pictures a second, 60 when nothing moves, and fewer pixels if that is still too much ---------- */
let running = false, last = 0, slow = 0, lite = false, stirred = 0;
const stir = () => { stirred = performance.now(); };
function loop(t) {
  if (!running) return;
  requestAnimationFrame(loop);
  const dt = t - last, busy = t - stirred < 1400;
  if (dt < (busy ? 9.6 : 15)) return;
  last = t;
  if (solid && t - solid > 1500) {
    slow = dt > 24 ? slow + 1 + dt / 40 : Math.max(0, slow - .5);
    if (slow > 22 && scale > .5) { scale = Math.max(.5, scale * (dt > 60 ? .6 : .8)); slow = 0; measure(); }
    else if (slow > 60) lite = true;             // no real graphics card: only draw while the page moves
  }
  if (lite && !busy) return;
  frame(t, Math.min(dt, 100));
}
function run(on) {
  if (!root.classList.contains("gl")) { running = false; caret.style.opacity = ""; scenes.forEach((s) => { s.on = -1; s.items.concat(s.deck || []).forEach((n) => { n.style.opacity = n.style.transform = ""; }); s.stage.classList.add("live"); }); return; }
  if (calm.matches) { running = false; frame(performance.now()); return; }
  if (on && !running) { running = true; last = performance.now(); requestAnimationFrame(loop); } else if (!on) running = false;
}

addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") { aim[0] = (e.clientX / vw - .5) * .9; aim[1] = (e.clientY / vh - .5) * .55; stir(); } }, { passive: true });
addEventListener("scroll", () => { stir(); if (calm.matches && root.classList.contains("gl")) requestAnimationFrame((t) => frame(t)); }, { passive: true });
document.addEventListener("focusin", (e) => {               // reaching a link with the keyboard brings its scene up
  const n = scenes.findIndex((s) => s.stage.contains(e.target));
  if (n >= 0 && (n !== current || e.target === field) && root.classList.contains("gl")) scrollTo({ top: scenes[n].top + scenes[n].hold * .5 });
});
addEventListener("resize", () => { measure(); drawTitles(); run(true); });
document.addEventListener("visibilitychange", () => run(!document.hidden));
calm.addEventListener("change", () => run(true));
const plain = () => { running = false; root.classList.remove("gl"); run(false); };
canvas.addEventListener("webglcontextlost", plain);

/* ---------- The theme cards behind the app window ---------- */
const deck = document.getElementById("deck"), cards = [...deck.children];
let shut = 0;
const open = (yes) => { clearTimeout(shut); if (yes) deck.classList.add("open"); else shut = setTimeout(() => deck.classList.remove("open"), 420); };
deck.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") open(true); });
deck.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") open(false); });
deck.addEventListener("focusin", (e) => { if (e.target.matches(":focus-visible")) open(true); });      // keyboard only: a tap is handled below
deck.addEventListener("focusout", (e) => { if (!deck.contains(e.relatedTarget)) open(false); });
deck.addEventListener("click", (e) => {
  const card = e.target.closest(".card");
  if (!card) return;
  if (card.dataset.slot === "0") return void (e.detail && !matchMedia("(hover: hover)").matches && deck.classList.toggle("open"));
  const front = cards.find((c) => c.dataset.slot === "0");       // the two trade places
  cards.forEach((c) => c.classList.toggle("was", c === front));
  front.dataset.slot = card.dataset.slot; card.dataset.slot = "0";
  cards.forEach((c) => c.setAttribute("aria-pressed", String(c === card)));
  open(true); stir();
});

const wanted = Promise.all([document.fonts.load('500 200px "Zalando Sans Expanded"', "AmaraVideoPhotoMreYsF"), document.fonts.ready]);
root.classList.toggle("gl", Boolean(glass) && tall.matches);
await Promise.race([wanted, new Promise((r) => setTimeout(r, 2500))]);
measure(); drawTitles();
born = performance.now(); stir();
run(true);
(function wait() {
  const state = glass ? glass.state() : "none";
  if (state === "wait") setTimeout(wait, 50);
  else if (state === "failed") plain();
  else if (state === "ready") { solid = performance.now() || 1; stir(); if (calm.matches && root.classList.contains("gl")) frame(solid); }
})();
wanted.then(() => { measure(); drawTitles(); });
document.fonts.load('500 100px "Zalando Sans Expanded"', "\u011f").catch(() => {});      // letters like \u011f and \u015f, ready before anyone types a name
if (field.value) writeName();

/* ---------- Downloads ---------- */
const BASE = "https://github.com/AmarA032/Amara-Suite/releases/download/v4.0.1/";
let files = {
  setup: [BASE + "Amara.Suite.Setup.exe", 5549976], portable: [BASE + "Amara-Suite-4.0.1-windows-x64-portable.zip", 7031324], targz: [BASE + "Amara-Suite-4.0.1-linux-x64.tar.gz", 8232303],
  deb: [BASE + "Amara-Suite-4.0.1-linux-x64.deb", 8554526], appimage: [BASE + "Amara-Suite-4.0.1-linux-x64.AppImage", 86649336],
};
const KIND = { setup: /setup\.exe$/i, portable: /portable\.zip$/i, targz: /\.tar\.gz$/i, deb: /\.deb$/i, appimage: /\.appimage$/i };
const ua = navigator.userAgent.toLowerCase();
const os = /android|iphone|ipad|mac os/.test(ua) ? "" : ua.includes("linux") ? "targz" : "setup";
function showFiles() {
  document.querySelectorAll("[data-file]").forEach((a) => {
    const [url, size] = files[a.dataset.file];
    a.href = url;
    const s = a.querySelector("small");
    if (s) s.textContent = `${Math.round(size / 1e6)} MB`;
  });
  const main = document.querySelector("[data-main]");
  main.href = os ? files[os][0] : "#free";
  main.firstElementChild.textContent = os === "targz" ? "Download for Linux" : os ? "Download for Windows" : "Get it for your computer";
}
showFiles();
try {
  let r = JSON.parse(sessionStorage.getItem("amara_release") || "null");
  if (!r) {
    const res = await fetch("https://api.github.com/repos/AmarA032/Amara-Suite/releases/latest");
    if (res.ok) { const j = await res.json(); r = { tag: j.tag_name, assets: j.assets.map((x) => [x.name, x.browser_download_url, x.size]) }; sessionStorage.setItem("amara_release", JSON.stringify(r)); }
  }
  const found = r && Object.fromEntries(Object.entries(KIND).map(([k, re]) => [k, r.assets.find((x) => re.test(x[0]))?.slice(1)]));
  if (found && Object.values(found).every(Boolean)) { files = found; document.getElementById("version").textContent = r.tag.replace(/^v/i, ""); showFiles(); }
} catch { /* offline or rate limited: the links above still work */ }
