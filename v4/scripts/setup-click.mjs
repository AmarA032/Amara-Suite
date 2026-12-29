// Presses the buttons of the setup and remove screens on Windows, through the debugging port of WebView2.
//   node --experimental-websocket setup-click.mjs <Setup.exe or uninstall.exe> open|close|data|plain <folder for pictures>
// open: install, then open the app. close: remove, keep settings. data: remove everything. plain: ask for the NSIS pages.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

process.on("uncaughtException", (e) => { console.log(`::error::${e.message}`); process.exit(1); });

const [exe, want, pictures] = process.argv.slice(2);
const PORT = 9334;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, seconds, look) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited ${seconds} s in vain: ${what}`);
    await sleep(200);
  }
}

spawn(exe, [], { detached: true, stdio: "ignore" }).unref();
const list = () => fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => []);
const page = await until("the screen", 60, async () => (await list()).find((p) => p.type === "page" && p.webSocketDebuggerUrl));
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("No connection to the screen")); });
let last = 0;
const waiting = new Map();
socket.onmessage = (m) => { const answer = JSON.parse(m.data); waiting.get(answer.id)?.(answer.result); };
const send = (method, params) => new Promise((done) => { waiting.set(++last, done); socket.send(JSON.stringify({ id: last, method, params })); });
const run = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.value;
const button = () => run(`document.getElementById("go").offsetParent && getComputedStyle(document.getElementById("screen")).opacity === "1" ? document.getElementById("go").textContent : ""`);
const words = () => run(`[...document.querySelectorAll("h1, #sub, button, #path, #tick-text, #note")].filter((e) => e.offsetParent && e.textContent).map((e) => e.textContent).join(" | ")`);
async function picture(name) {
  mkdirSync(pictures, { recursive: true });
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${pictures}/${name}.png`, Buffer.from(data, "base64"));
}

const first = await until("the first button", 30, button);
await sleep(1600);
console.log(await words());
await picture(`${want}-1`);
if (want === "plain") {
  run(`window.__TAURI__.core.invoke("setup_classic")`);
} else {
  if (want === "data") await run(`document.getElementById("tick").click()`);
  await run(`document.getElementById("go").click()`);
  await sleep(1100);
  await picture(`${want}-2`);
  const began = Date.now();
  await until("the end of the work", 120, async () => { const now = await button(); return now && now !== first; });
  console.log(await words());
  await picture(`${want}-3`);
  const took = Math.round((Date.now() - began) / 1000);
  console.log(`${took} s`);
  if (took > 40) throw new Error(`It took ${took} s, something was waiting for the app to close`);
  if (await run(`document.getElementById("title").textContent`) === "That didn't work") throw new Error("The screen says that it did not work");
  run(`document.getElementById("go").click()`);
}
await until("the screen to close", 20, async () => !(await list()).length);
process.exit(0);
