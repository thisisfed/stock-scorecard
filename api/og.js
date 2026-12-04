// GET /api/og -> a 1200x630 PNG for link previews, in the site's dark terminal style.
//   ?t=AAPL            one company: price, a year of prices, score, grade and the six pillars
//   ?t=AAPL&vs=MSFT    two side by side
//   ?view=screener     the highest scores today, from /data/screener.json
//   ?view=backtest     growth of $1 by score fifth since 2013, from /data/backtest.json
//   ?view=watchlist, or nothing   the home card, with today's top-scored large company
// A Node.js function on Vercel's free plan, written with the web-standard GET(request) signature. It reads this site's
// own /api/score and /data files, so the image and the page always agree.
import { readFile } from "node:fs/promises";
import { ImageResponse } from "@vercel/og";

const W = 1200, H = 630;
const BG = "#0a0c10", PANEL = "#10131a", LINE = "#212733", TRACK = "#1b2029";
const INK = "#e7eaf0", MUTED = "#7f8899", MUTED2 = "#aab2c0", ACCENT = "#f5a524";
const GREEN = "#2fd27a", RED = "#ff5d5d", BLUE = "#5b9dff";
const TONE = { green: GREEN, amber: ACCENT, red: RED, grey: "#465063" };
const TONE_BG = { green: "rgba(47,210,122,0.14)", amber: "rgba(245,165,36,0.15)", red: "rgba(255,93,93,0.15)", grey: TRACK };
const tone = (s) => (s == null ? "grey" : s >= 6.5 ? "green" : s >= 4 ? "amber" : "red");
const gtone = (g) => ({ A: "green", B: "green", C: "amber", D: "red", F: "red" }[g] || "grey");
const norm = (t) => String(t || "").trim().toUpperCase().replace(/[./]/g, "-").replace(/[^A-Z0-9-]/g, "").slice(0, 12);
const MONO = "JetBrains Mono";
const day = (iso) => (iso ? `${iso.slice(8, 10)} ${iso.slice(5, 7)} ${iso.slice(0, 4)}` : "");
const spct = (v, d = 1) => (v == null ? "n/a" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`);
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trim() + "…" : s);
function money(v) {
  if (v == null) return "n/a";
  const a = Math.abs(v);
  return a >= 1e12 ? `$${(a / 1e12).toFixed(2)}tn` : a >= 1e9 ? `$${(a / 1e9).toFixed(a >= 1e11 ? 0 : 1)}bn` : `$${(a / 1e6).toFixed(0)}M`;
}
const price = (v, cur) => (v == null ? "n/a" : `${cur && cur !== "USD" ? cur + " " : "$"}${v >= 10000 ? Math.round(v).toLocaleString("en-GB") : v.toFixed(2)}`);

// a tiny element builder: satori takes React-like objects, so no JSX or build step is needed
function h(type, style, ...children) {
  const kids = children.flat().filter((c) => c != null && c !== false);
  return { type, props: { style, children: kids.length === 0 ? undefined : kids.length === 1 ? kids[0] : kids } };
}
const row = (style, ...c) => h("div", { display: "flex", ...style }, ...c);
const col = (style, ...c) => h("div", { display: "flex", flexDirection: "column", ...style }, ...c);
const text = (style, s) => h("div", { display: "flex", ...style }, String(s));
const svg = (w, hh, children, style = {}) => ({ type: "svg", props: { width: w, height: hh, viewBox: `0 0 ${w} ${hh}`, style, children } });
const el = (type, props) => ({ type, props });

function ring(score, size) {
  const stroke = Math.round(size * 0.075), r = (size - stroke) / 2, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, (score || 0) / 10));
  return h("div", { display: "flex", position: "relative", width: size, height: size, alignItems: "center", justifyContent: "center" },
    svg(size, size, [
      el("circle", { cx: size / 2, cy: size / 2, r, fill: "none", stroke: TRACK, "stroke-width": stroke }),
      el("circle", { cx: size / 2, cy: size / 2, r, fill: "none", stroke: TONE[tone(score)], "stroke-width": stroke, "stroke-linecap": "round",
        "stroke-dasharray": `${(c * f).toFixed(1)} ${c.toFixed(1)}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }),
    ], { position: "absolute", top: 0, left: 0 }),
    col({ alignItems: "center" },
      row({ alignItems: "flex-end" },
        text({ fontFamily: MONO, fontSize: size * 0.27, fontWeight: 700, letterSpacing: "-0.04em", lineHeight: 1, color: INK }, (score ?? 0).toFixed(1)),
        text({ fontFamily: MONO, fontSize: size * 0.085, color: MUTED, marginLeft: 4, marginBottom: size * 0.025 }, "/10")),
      text({ fontSize: size * 0.06, color: MUTED, letterSpacing: "0.12em", marginTop: 8 }, "SCORE")));
}
const gradeBox = (g, size) => text({ width: size, height: size, borderRadius: size * 0.16, alignItems: "center", justifyContent: "center",
  fontFamily: MONO, fontSize: size * 0.6, fontWeight: 700, color: TONE[gtone(g)], backgroundColor: TONE_BG[gtone(g)] }, g);

// a price line with a soft fill, from [[date, close], ...]
function spark(hist, w, hh) {
  const v = hist.map((p) => p[1]), lo = Math.min(...v), hi = Math.max(...v), up = v[v.length - 1] >= v[0], c = up ? GREEN : RED;
  const pts = v.map((x, i) => `${(i * w / (v.length - 1)).toFixed(1)},${(6 + (1 - (x - lo) / (hi - lo || 1)) * (hh - 12)).toFixed(1)}`);
  return svg(w, hh, [
    el("defs", { children: el("linearGradient", { id: "f", x1: 0, x2: 0, y1: 0, y2: 1, children: [
      el("stop", { offset: "0", "stop-color": c, "stop-opacity": 0.28 }), el("stop", { offset: "1", "stop-color": c, "stop-opacity": 0 })] }) }),
    el("path", { d: `M0,${hh} L${pts.join(" L")} L${w},${hh} Z`, fill: "url(#f)" }),
    el("polyline", { points: pts.join(" "), fill: "none", stroke: c, "stroke-width": 3, "stroke-linejoin": "round" }),
  ]);
}

function frame(label, host, ...children) {
  return col({ width: W, height: H, padding: "40px 56px 32px", backgroundColor: BG, fontFamily: "Inter", color: INK,
    backgroundImage: `radial-gradient(circle 700px at 100% 0%, rgba(245,165,36,0.10), rgba(245,165,36,0))` },
    row({ alignItems: "center", justifyContent: "space-between", marginBottom: 26 },
      row({ alignItems: "center", gap: 14 },
        text({ width: 40, height: 40, borderRadius: 9, backgroundColor: ACCENT, color: "#111", alignItems: "center", justifyContent: "center",
          fontFamily: MONO, fontWeight: 700, fontSize: 22 }, "S"),
        text({ fontFamily: MONO, fontWeight: 700, fontSize: 22, letterSpacing: "0.1em" }, "SCORECARD"),
        label ? text({ fontFamily: MONO, fontSize: 18, color: MUTED, marginLeft: 6, letterSpacing: "0.08em" }, `/ ${label}`) : null),
      text({ fontFamily: MONO, fontSize: 18, color: MUTED }, host || "")),
    ...children,
    row({ marginTop: "auto", justifyContent: "space-between", alignItems: "center", fontSize: 17, color: MUTED, borderTop: `1px solid ${LINE}`, paddingTop: 16 },
      text({}, "Any US stock, scored 0–10 from its SEC filings"), text({}, "Not investment advice")));
}

function pillars(ps, width) {
  const w = Math.floor((width - 5 * 16) / 6);
  return row({ gap: 16, width },
    ps.map((p) => col({ width: w, padding: "12px 14px", backgroundColor: PANEL, border: `1px solid ${LINE}`, borderRadius: 10 },
      text({ fontSize: 15, color: MUTED, letterSpacing: "0.04em" }, p.name.toUpperCase()),
      text({ fontFamily: MONO, fontSize: 28, fontWeight: 700, marginTop: 4, color: TONE[tone(p.score)] }, p.score == null ? "n/a" : p.score.toFixed(1)),
      row({ width: w - 28, height: 6, borderRadius: 3, backgroundColor: TRACK, marginTop: 8 },
        h("div", { width: Math.max(6, (w - 28) * (p.score || 0) / 10), height: 6, borderRadius: 3, backgroundColor: TONE[tone(p.score)] })))));
}

function single(r, host) {
  const s = r.score, px = r.price || {}, hist = (r.history || []).slice(-252), chg = px.change_1d;
  const name = cut(r.name, 30);
  return frame("STOCK", host,
    row({ gap: 40, flex: 1 },
      col({ flex: 1 },
        row({ alignItems: "flex-end", gap: 18 },
          text({ fontFamily: MONO, fontSize: 64, fontWeight: 700, color: ACCENT, lineHeight: 1, letterSpacing: "-0.03em" }, r.ticker),
          text({ fontSize: name.length > 22 ? 28 : 34, fontWeight: 600, marginBottom: 6 }, name)),
        text({ fontSize: 19, color: MUTED, marginTop: 10 }, `${r.exchange || "US"} · ${r.sector.label}`),
        row({ alignItems: "flex-end", gap: 16, marginTop: 18 },
          text({ fontFamily: MONO, fontSize: 40, fontWeight: 700 }, price(px.price, px.currency)),
          chg != null ? text({ fontFamily: MONO, fontSize: 24, color: chg >= 0 ? GREEN : RED, marginBottom: 5 }, `${spct(chg, 2)} today`) : null,
          px.return_1y != null ? text({ fontFamily: MONO, fontSize: 20, color: MUTED, marginBottom: 7 }, `1Y ${spct(px.return_1y)}`) : null),
        hist.length > 20 ? row({ marginTop: 14 }, spark(hist, 640, 120)) : null),
      col({ alignItems: "center", justifyContent: "center", gap: 18, width: 300 },
        ring(s.overall, 230),
        row({ alignItems: "center", gap: 14 }, gradeBox(s.grade, 64),
          col({}, text({ fontSize: 14, color: MUTED, letterSpacing: "0.1em" }, "GRADE"), text({ fontSize: 22, fontWeight: 600 }, s.verdict.split(":")[0]))))),
    row({ marginTop: 18, marginBottom: 20 }, pillars(s.pillars, W - 112)));
}

function compare(a, b, host) {
  const side = (r, color) => col({ flex: 1, alignItems: "center", padding: "22px 0", backgroundColor: PANEL, border: `1px solid ${LINE}`, borderRadius: 14 },
    row({ alignItems: "center", gap: 10 }, h("div", { width: 18, height: 4, borderRadius: 2, backgroundColor: color }),
      text({ fontFamily: MONO, fontSize: 46, fontWeight: 700, color: ACCENT }, r.ticker)),
    text({ fontSize: 21, color: MUTED2, marginTop: 4, marginBottom: 20 }, cut(r.name, 32)),
    row({ alignItems: "center", gap: 26 }, ring(r.score.overall, 200), gradeBox(r.score.grade, 72)));
  const best = a.score.overall >= b.score.overall ? a : b;
  return frame("COMPARE", host,
    row({ flex: 1, alignItems: "center", gap: 24 }, side(a, ACCENT), text({ fontFamily: MONO, fontSize: 28, color: MUTED }, "vs"), side(b, BLUE)),
    text({ fontSize: 25, color: MUTED2, justifyContent: "center", margin: "18px 0 18px" },
      a.score.overall === b.score.overall ? "Level on the overall score" : `${best.ticker} scores higher overall`));
}

function screener(d, host) {
  const top = d.rows.filter((r) => (r[7] || 0) >= 1e10).sort((x, y) => y[3] - x[3]).slice(0, 6);
  const cell = (style, s) => text({ fontFamily: MONO, fontSize: 24, ...style }, s);
  return frame("SCREENER", host,
    row({ alignItems: "flex-end", justifyContent: "space-between" },
      text({ fontSize: 46, fontWeight: 600, letterSpacing: "-0.02em" }, `The ${d.rows.length.toLocaleString("en-GB")} largest US stocks, scored`),
      text({ fontSize: 18, color: MUTED, marginBottom: 8 }, `Highest scores over $10bn · ${day(d.date)}`)),
    col({ marginTop: 22, backgroundColor: PANEL, border: `1px solid ${LINE}`, borderRadius: 14, padding: "6px 24px" },
      top.map((r, i) => row({ alignItems: "center", height: 58, borderTop: i ? `1px solid ${LINE}` : "none" },
        cell({ width: 130, color: ACCENT, fontWeight: 700 }, r[0]),
        text({ flex: 1, fontSize: 22, color: MUTED2 }, cut(r[1].replace(/\s*\/[A-Z]{2,3}\/?\s*$/i, "").replace(/\b(INC|CORP|CO|LTD|PLC)\b\.?/gi, "").replace(/[,.]\s*$/, "").trim(), 30)),
        row({ width: 120, height: 8, borderRadius: 4, backgroundColor: TRACK, marginRight: 16 },
          h("div", { width: 120 * r[3] / 10, height: 8, borderRadius: 4, backgroundColor: TONE[tone(r[3])] })),
        cell({ width: 90, fontWeight: 700 }, r[3].toFixed(2)),
        row({ width: 70 }, text({ width: 40, height: 40, borderRadius: 7, alignItems: "center", justifyContent: "center", fontFamily: MONO, fontWeight: 700, fontSize: 22,
          color: TONE[gtone(r[4])], backgroundColor: TONE_BG[gtone(r[4])] }, r[4])),
        cell({ width: 130, justifyContent: "flex-end", color: r[8] == null ? MUTED : r[8] >= 0 ? GREEN : RED }, `1Y ${spct(r[8], 0)}`)))));
}

function backtest(b, host) {
  const cw = W - 112 - 330, chh = 300, keys = [["S&P 500 (SPY)", BLUE, 2], ["Q1", RED, 4], ["Q5", GREEN, 4]];
  const all = keys.flatMap(([k]) => (b.curves[k] || []).map((p) => Math.log(p[1])));
  const lo = Math.min(...all), hi = Math.max(...all), n = b.curves.Q5.length;
  const line = (k, c, w) => {
    const pts = (b.curves[k] || []).map((p, i) => `${(i * cw / (n - 1)).toFixed(1)},${(8 + (1 - (Math.log(p[1]) - lo) / (hi - lo || 1)) * (chh - 16)).toFixed(1)}`);
    return el("polyline", { points: pts.join(" "), fill: "none", stroke: c, "stroke-width": w, "stroke-linejoin": "round", "stroke-opacity": k.startsWith("S&P") ? 0.8 : 1 });
  };
  const grid = [0.25, 0.5, 0.75].map((f) => el("line", { x1: 0, x2: cw, y1: 8 + f * (chh - 16), y2: 8 + f * (chh - 16), stroke: LINE, "stroke-width": 1 }));
  const q5 = b.quintiles[4], q1 = b.quintiles[0], bench = b.benchmark || {};
  const stat = (label, v, c, sub) => col({ padding: "12px 0", borderTop: `1px solid ${LINE}` },
    text({ fontSize: 15, color: MUTED, letterSpacing: "0.06em" }, label),
    row({ alignItems: "flex-end", gap: 8 }, text({ fontFamily: MONO, fontSize: 34, fontWeight: 700, color: c }, v), text({ fontSize: 16, color: MUTED, marginBottom: 6 }, sub)));
  return frame("BACK-TEST", host,
    text({ fontSize: 44, fontWeight: 600, letterSpacing: "-0.02em" }, "Has a high score meant better returns?"),
    text({ fontSize: 20, color: MUTED, marginTop: 6 }, `Point in time, the ${b.top.toLocaleString("en-GB")} largest US companies, every quarter since ${b.first.slice(0, 4)}`),
    row({ marginTop: 22, gap: 36 },
      col({ width: cw, padding: 14, backgroundColor: PANEL, border: `1px solid ${LINE}`, borderRadius: 14 },
        svg(cw - 28, chh, [...grid, ...keys.map(([k, c, w]) => line(k, c, w))]),
        row({ gap: 22, marginTop: 8, fontSize: 16, color: MUTED2 },
          [["Top fifth by score", GREEN], ["Bottom fifth", RED], ["S&P 500", BLUE]].map(([l, c]) =>
            row({ alignItems: "center", gap: 8 }, h("div", { width: 16, height: 4, borderRadius: 2, backgroundColor: c }), text({}, l))))),
      col({ flex: 1 },
        stat("TOP FIFTH", spct(q5.cagr), GREEN, "a year"),
        stat("BOTTOM FIFTH", spct(q1.cagr), RED, "a year"),
        stat("S&P 500", spct(bench.cagr), BLUE, "a year"),
        stat("RANK CORRELATION", (b.ic.mean_3m ?? 0).toFixed(3), INK, `t = ${(b.ic.t_3m ?? 0).toFixed(2)}`))));
}

function home(top, host, label) {
  const feat = ["Live 0–10 score", "Candlestick charts", "Screener", "Watchlist", "Back-tested since 2013"];
  return frame(label, host,
    row({ flex: 1, alignItems: "center", gap: 40 },
      col({ flex: 1 },
        text({ fontSize: 92, fontWeight: 600, letterSpacing: "-0.04em", lineHeight: 1 }, "Any stock,"),
        text({ fontSize: 92, fontWeight: 600, letterSpacing: "-0.04em", lineHeight: 1.05, color: ACCENT }, "scored."),
        row({ flexWrap: "wrap", gap: 10, marginTop: 30, width: 600 },
          feat.map((f) => text({ fontSize: 19, color: MUTED2, padding: "8px 14px", border: `1px solid ${LINE}`, borderRadius: 8, backgroundColor: PANEL }, f)))),
      top ? col({ width: 380, padding: "26px 28px", backgroundColor: PANEL, border: `1px solid ${LINE}`, borderRadius: 16, alignItems: "center" },
        text({ fontSize: 15, color: MUTED, letterSpacing: "0.1em" }, "TOP SCORE OVER $10BN"),
        text({ fontFamily: MONO, fontSize: 52, fontWeight: 700, color: ACCENT, marginTop: 10 }, top[0]),
        text({ fontSize: 19, color: MUTED2, marginBottom: 18 }, cut(top[1], 28)),
        row({ alignItems: "center", gap: 20 }, ring(top[3], 170), gradeBox(top[4], 58))) : null),
    text({ height: 20 }, ""));
}

function message(t, msg, host) {
  return frame("", host, col({ flex: 1, justifyContent: "center" },
    text({ fontFamily: MONO, fontSize: 80, fontWeight: 700, color: ACCENT }, t || "Any stock, scored."),
    text({ fontSize: 32, color: MUTED2, marginTop: 16 }, msg)));
}

async function getJSON(url) {
  const r = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(25000) });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const getScore = (origin, t) => getJSON(`${origin}/api/score?t=${encodeURIComponent(t)}`);

let FONTS = null;
async function fonts() {
  if (!FONTS) {
    const load = (f) => readFile(new URL(`./_og/${f}`, import.meta.url));
    const [r, sb, m5, m7] = await Promise.all(["inter-latin-400-normal.woff", "inter-latin-600-normal.woff",
      "jetbrains-mono-latin-500-normal.woff", "jetbrains-mono-latin-700-normal.woff"].map(load));
    FONTS = [{ name: "Inter", data: r, weight: 400, style: "normal" }, { name: "Inter", data: sb, weight: 600, style: "normal" },
      { name: MONO, data: m5, weight: 400, style: "normal" }, { name: MONO, data: m7, weight: 700, style: "normal" }];
  }
  return FONTS;
}

export async function GET(req) {
  const url = new URL(req.url), t = norm(url.searchParams.get("t")), vs = norm(url.searchParams.get("vs"));
  const view = String(url.searchParams.get("view") || "").toLowerCase(), host = url.host;
  let node, ok = true;
  try {
    if (t && vs && vs !== t) { const [a, b] = await Promise.all([getScore(url.origin, t), getScore(url.origin, vs)]); node = compare(a, b, host); }
    else if (t) node = single(await getScore(url.origin, t), host);
    else if (view === "screener") node = screener(await getJSON(`${url.origin}/data/screener.json`), host);
    else if (view === "backtest") node = backtest(await getJSON(`${url.origin}/data/backtest.json`), host);
    else {
      let top = null;
      try {
        const d = await getJSON(`${url.origin}/data/screener.json`);
        top = d.rows.filter((r) => (r[7] || 0) >= 1e10).sort((x, y) => y[3] - x[3])[0] || null;
      } catch { /* the home card works without it */ }
      node = home(top, host, view === "watchlist" ? "WATCHLIST" : "");
    }
  } catch (e) {
    ok = false;
    node = message(t, "Open the link to see its score.", host);
  }
  const img = new ImageResponse(node, { width: W, height: H, fonts: await fonts() });
  const png = await img.arrayBuffer();  // render now, so a failure is caught here and not mid-response
  return new Response(png, { headers: { "Content-Type": "image/png",
    "Cache-Control": ok ? "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400" : "public, max-age=60, s-maxage=300" } });
}
