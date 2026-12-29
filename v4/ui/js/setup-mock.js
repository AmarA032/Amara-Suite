// Only for looking at setup.html in a browser: setup.html?mode=remove&kind=upd&lang=de&fail=1&running=1
const q = new URLSearchParams(location.search);
const words = async (lang) => {
  const read = (code) => fetch(`/locales/${code}.json`).then((r) => r.json());
  const available = [["en", "English"], ["tr", "Türkçe"], ["de", "Deutsch"], ["es", "Español"], ["fr", "Français"], ["ru", "Русский"], ["ar", "العربية"], ["ja", "日本語"], ["ko", "한국어"], ["zh", "中文"]];
  return { lang, rtl: lang === "ar", strings: { ...(await read("en")), ...(await read(lang)) }, available: available.map(([code, label]) => ({ code, label })) };
};
export async function invoke(command, args) {
  if (command === "setup_state") {
    const kind = q.get("kind") || "new";
    return {
      mode: q.get("mode") || "install", kind, version: "4.0.4", installed: { upd: "4.0.3", same: "4.0.4", old: "4.1.0" }[kind] ?? null,
      folder: "C:\\Users\\Demo\\AppData\\Local\\Amara Suite", size: 18.2e6, data: Number(q.get("data") ?? 3.4e9), running: q.has("running"),
      words: await words(q.get("lang") || "en"),
    };
  }
  if (command === "setup_words") return words(args.lang);
  if (command === "setup_folder") return { folder: "C:\\Program Files\\Amara Suite", good: false };
  if (command === "setup_install" || command === "setup_remove") {
    await new Promise((done) => setTimeout(done, 900));
    if (q.has("fail")) throw new Error("mock");
  }
  return null;
}
