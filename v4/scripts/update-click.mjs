// Presses the real update button of an installed Amara Suite on Windows, through the debugging port of WebView2.
//   node --experimental-websocket update-click.mjs <amara-suite.exe> <address of the release info> install|page
// install: the app must download the package, start the installer and close.
// page:    the app must find the update, but offer the download page instead of installing it.
import { spawn } from "node:child_process";

// GitHub shows "::error::" lines on the page of the run.
process.on("uncaughtException", (e) => { console.log(`::error::${e.message}`); process.exit(1); });

const [exe, api, want] = process.argv.slice(2);
const PORT = 9333;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, seconds, look) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited ${seconds} s in vain: ${what}`);
    await sleep(300);
  }
}

const app = spawn(exe, [], {
  detached: true,
  stdio: "ignore",
  env: { ...process.env, AMARA_UPDATE_API: api, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
});
let closed = false;
app.on("exit", () => { closed = true; });

const page = await until("the window of the app", 60, async () => {
  const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => []);
  return list.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
});
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("No connection to the window")); });
const waiting = new Map();
socket.onmessage = (m) => { const answer = JSON.parse(m.data); waiting.get(answer.id)?.(answer); };
let last = 0;
const run = (expression) => new Promise((done, fail) => {
  const id = ++last;
  waiting.set(id, ({ result, error }) => {
    if (error || result.exceptionDetails) fail(new Error(JSON.stringify(error || result.exceptionDetails)));
    else done(result.result.value);
  });
  socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
});

await until("the update notice", 60, () => run(`(() => { const p = document.getElementById("update-pill"); return !!p && !p.hidden; })()`));
await run(`document.getElementById("update-pill").click()`);
const info = await run(`window.__TAURI__.core.invoke("cmd_check_update")`);
const button = await run(`document.getElementById("upd-action").textContent`);
console.log(`${info.current_version} sees ${info.latest_version}, signed: ${info.signed}, can install by itself: ${info.can_self_update}, button: "${button}"`);
if (!info.available || !info.can_self_update) throw new Error("The app does not offer the update");
if (info.signed !== (want === "install")) throw new Error(`Expected the way "${want}"`);

if (want === "install") {
  await run(`document.getElementById("upd-action").click()`);
  let said = "";
  await until("the app to close for the update", 120, async () => {
    if (closed) return true;
    said = await Promise.race([run(`document.getElementById("upd-err").textContent`).catch(() => ""), sleep(2000).then(() => "")]);
    if (said) throw new Error(`The app says: ${said}`);
    return false;
  });
  console.log("The app closed for the update");
}
process.exit(0);
