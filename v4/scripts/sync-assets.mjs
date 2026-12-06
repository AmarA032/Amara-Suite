import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const v4 = path.join(root, "v4");
const uiAssets = path.join(v4, "ui", "assets");
const tauriIcons = path.join(v4, "src-tauri", "icons");

function copyDir(src, dst, filter = () => true) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d, filter);
    } else if (filter(entry.name)) {
      if (!fs.existsSync(d) || fs.statSync(s).mtimeMs > fs.statSync(d).mtimeMs) {
        fs.copyFileSync(s, d);
      }
    }
  }
}

copyDir(path.join(root, "assets", "fonts"), path.join(uiAssets, "fonts"), (n) => n.endsWith(".ttf"));
copyDir(path.join(root, "assets", "icons"), path.join(uiAssets, "icons"), (n) => n.endsWith(".svg"));

fs.mkdirSync(tauriIcons, { recursive: true });
for (const name of ["app_icon.ico", "app_icon.png"]) {
  const src = path.join(root, "assets", name);
  const dst = path.join(tauriIcons, name === "app_icon.ico" ? "icon.ico" : "icon.png");
  if (fs.existsSync(src)) fs.copyFileSync(src, dst);
}

console.log("[sync-assets] Synced fonts, SVG icons, and app icons from root assets/");
