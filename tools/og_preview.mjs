// Render share images offline from out/*.json and data/: node tools/og_preview.mjs DEMO [VS]  -> out/og-DEMO[-VS].png
// or a page's card: node tools/og_preview.mjs --view screener|backtest|watchlist|home
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const real = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  const s = String(u);
  if (s.startsWith("file:")) return new Response(await readFile(fileURLToPath(s)));
  const dm = s.match(/\/(data\/[a-z/]+\.json)$/i);
  if (dm) {
    try { return new Response(await readFile(dm[1]), { headers: { "content-type": "application/json" } }); }
    catch { return new Response("{}", { status: 404 }); }
  }
  const m = s.match(/\/api\/score\?t=([A-Z0-9-]+)/);
  if (m) {
    try { return new Response(await readFile(`out/${m[1]}.json`), { headers: { "content-type": "application/json" } }); }
    catch { return new Response(JSON.stringify({ error: "not found" }), { status: 404 }); }
  }
  return real(u, o);
};
const { GET: handler } = await import("../api/og.js");
const args = process.argv.slice(2), view = args[0] === "--view" ? args[1] : "";
const [t, vs] = view ? [] : args;
const q = view ? `view=${view}` : `t=${t || ""}${vs ? "&vs=" + vs : ""}`;
const res = await handler(new Request(`https://stock-scorecard-eosin.vercel.app/api/og?${q}`));
const name = `out/og-${view || t || "home"}${vs ? "-" + vs : ""}.png`;
await writeFile(name, Buffer.from(await res.arrayBuffer()));
console.log(res.status, res.headers.get("content-type"), name);
