/* Stock Scorecard front end: one page, routed by path.
   /            home         /AAPL          one company     /AAPL/vs/MSFT   two side by side
   /screener    the 1,000 largest companies, filtered and sorted       /watchlist   the visitor's own list
   /backtest    how the score has done since 2013
   Scores come from /api/score; the screener, back-test and score histories from /data/ (rebuilt every Saturday). */
(function () {
  "use strict";
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return [].slice.call((el || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]; }); };
  var out = $("#out"), hero = $("#hero"), form = $("#search"), q = $("#q"), list = $("#sugg"), mtip = $("#mtip");
  var BASE_TITLE = "Stock Scorecard: any US stock, scored 0–10";
  var COLORS = {a: "#5b9dff", b: "#f5a524"};
  var C = {green: "#2fd27a", red: "#ff5d5d", amber: "#f5a524", blue: "#5b9dff", purple: "#b48cff", grid: "#171b23", line: "#212733",
    muted: "#7f8899", panel: "#10131a", track: "#1b2029"};
  var TONE_INK = {green: C.green, amber: C.amber, red: C.red, grey: "#465063"};
  var PILLARS = ["Growth", "Profitability", "Balance sheet", "Dilution", "Valuation", "Momentum"];
  var PSHORT = ["Grw", "Prof", "Bal", "Dil", "Val", "Mom"];
  var ICON_LINK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 014 4l-1 1M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1"/></svg>';
  var ICON_OK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-7"/></svg>';
  var ICON_IMG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M2.5 11l3.5-3.5 3 3 2-2 2.5 2.5"/></svg>';
  var ICON_VS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M5 2v12M11 2v12M2 6h6M8 10h6"/></svg>';

  // ---------------------------------------------------------------- formatting (dates day first: 31 03 2025)
  function money(v, cur) {
    if (v == null) return "n/a";
    var a = Math.abs(v), s = v < 0 ? "-" : "", p = cur && cur !== "USD" ? cur + " " : "$";
    if (a >= 1e12) return s + p + (a / 1e12).toFixed(2) + "tn";
    if (a >= 1e9) return s + p + (a / 1e9).toFixed(a >= 1e11 ? 0 : a >= 1e10 ? 1 : 2) + "bn";
    if (a >= 1e6) return s + p + (a / 1e6).toFixed(a >= 1e8 ? 0 : 1) + "M";
    return s + p + Math.round(a).toLocaleString("en-GB");
  }
  function pct(v, d) { return v == null ? "–" : (v * 100).toFixed(d == null ? 1 : d) + "%"; }
  function spct(v, d) { return v == null ? "–" : (v >= 0 ? "+" : "−") + Math.abs(v * 100).toFixed(d == null ? 1 : d) + "%"; }
  function cash(v, cur) { return v == null ? "n/a" : (cur && cur !== "USD" ? cur + " " : "$") + (v >= 10000 ? Math.round(v).toLocaleString("en-GB") : v.toFixed(2)); }
  function date(iso) { return iso ? iso.slice(8, 10) + " " + iso.slice(5, 7) + " " + iso.slice(0, 4) : ""; }
  function mon(iso) {
    var d = new Date(iso.slice(0, 10) + "T12:00:00Z");
    return d.toLocaleDateString("en-GB", {month: "short", timeZone: "UTC"}) + " " + String(d.getUTCFullYear()).slice(2);
  }
  function tone(s) { return s == null ? "grey" : s >= 6.5 ? "green" : s >= 4 ? "amber" : "red"; }
  function gtone(g) { return {A: "green", B: "green", C: "amber", D: "red", F: "red"}[g] || "grey"; }
  function num(s) { return s == null ? "n/a" : s.toFixed(1); }
  function updn(v) { return v == null || Math.abs(v) < 5e-5 ? "" : v > 0 ? "up" : "dn"; }
  function fmtRule(v, kind) {  // mirrors fmt() in api/_engine.py
    if (v == null) return "n/a";
    if (kind === "pct") return (v >= 0 ? "+" : "") + (v * 100).toFixed(1) + "%";
    if (kind === "share") return (v * 100).toFixed(1) + "%";
    if (kind === "pp") return (v >= 0 ? "+" : "") + (v * 100).toFixed(1) + " pts";
    if (kind === "qtrs") return v.toFixed(1) + " qtrs";
    return v.toFixed(1) + "x";
  }
  function ago(iso) {
    var m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    return m < 1 ? "just now" : m === 1 ? "a minute ago" : m < 60 ? m + " minutes ago" : "within the hour";
  }

  // ---------------------------------------------------------------- browser storage: recent scores and the watchlist
  function store(key, fallback) { try { var v = JSON.parse(localStorage.getItem(key) || "null"); return v == null ? fallback : v; } catch (e) { return fallback; } }
  function keep(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage may be off: fine */ } }
  var RKEY = "ss.recent.v1", WKEY = "ss.watch.v1", PKEY = "ss.chart.v1";
  function getRecent() { var v = store(RKEY, []); return Array.isArray(v) ? v : []; }
  function remember(r) {
    var l = getRecent().filter(function (x) { return x.t !== r.ticker; });
    l.unshift({t: r.ticker, n: r.name, s: r.score.overall, g: r.score.grade, at: Date.now()});
    keep(RKEY, l.slice(0, 12));
  }
  function watchlist() { var v = store(WKEY, null); return Array.isArray(v) ? v : []; }
  function watching(t) { return watchlist().indexOf(t) >= 0; }
  function toggleWatch(t) {
    var l = watchlist(), i = l.indexOf(t);
    if (i >= 0) l.splice(i, 1); else l.unshift(t);
    keep(WKEY, l); countWatch();
    toast(i >= 0 ? t + " removed from your watchlist" : t + " added to your watchlist");
    return i < 0;
  }
  function countWatch() { var n = watchlist().length, el = $("#wcount"); el.textContent = n; el.hidden = !n; }

  // ---------------------------------------------------------------- data files (built weekly) and scores (live)
  var FILES = {};
  function file(url) {
    if (!FILES[url]) FILES[url] = fetch(url).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    return FILES[url];
  }
  var SCORES = {};
  function fetchScore(t) {
    var c = SCORES[t];
    if (c && Date.now() - c.at < 10 * 60000) return Promise.resolve(c.r);
    return fetch("/api/score?t=" + encodeURIComponent(t)).then(function (r) {
      return r.json().catch(function () { return {error: "The server sent an unexpected answer. Try again in a minute."}; });
    }, function () { return {error: "Couldn’t reach the server. Check your connection and try again."}; }).then(function (j) {
      if (j.error) { var e = new Error(j.error); e.ticker = t; throw e; }
      SCORES[t] = {r: j, at: Date.now()};
      if (j.ticker && j.ticker !== t) SCORES[j.ticker] = SCORES[t];
      return j;
    });
  }

  // ---------------------------------------------------------------- ticker suggestions
  var TICKERS = null, loadingTickers = null;
  function loadTickers() {
    if (TICKERS) return Promise.resolve(TICKERS);
    if (!loadingTickers) loadingTickers = fetch("/api/tickers").then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) { TICKERS = rows; return rows; }).catch(function () { TICKERS = []; return []; });
    return loadingTickers;
  }
  function matches(term) {
    term = term.trim().toUpperCase();
    if (!term || !TICKERS) return [];
    var t1 = [], t2 = [], t3 = [];
    for (var i = 0; i < TICKERS.length && t1.length + t2.length + t3.length < 400; i++) {
      var r = TICKERS[i], tk = r[0], nm = r[1].toUpperCase();
      if (tk === term || tk === term.replace(".", "-")) t1.unshift(r);
      else if (tk.indexOf(term) === 0) t1.push(r);
      else if (nm.indexOf(term) === 0) t2.push(r);
      else if (term.length > 2 && nm.indexOf(term) > 0) t3.push(r);
    }
    return t1.concat(t2, t3).slice(0, 8);
  }
  function suggester(input, ul, termOf, pick) {
    var sel = -1, shown = [];
    function hide() { ul.hidden = true; input.setAttribute("aria-expanded", "false"); sel = -1; input.removeAttribute("aria-activedescendant"); }
    function show() {
      shown = matches(termOf(input.value));
      if (!shown.length) { hide(); return; }
      sel = -1;
      ul.innerHTML = shown.map(function (r, i) {
        return '<li role="option" id="' + ul.id + i + '" data-i="' + i + '"><b>' + esc(r[0]) + "</b><span>" + esc(r[1]) + "</span><small>" + esc(r[2]) + "</small></li>";
      }).join("");
      ul.hidden = false; input.setAttribute("aria-expanded", "true");
    }
    function mark() {
      [].forEach.call(ul.children, function (li, i) { li.setAttribute("aria-selected", i === sel ? "true" : "false"); });
      if (sel >= 0) { input.setAttribute("aria-activedescendant", ul.id + sel); ul.children[sel].scrollIntoView({block: "nearest"}); }
    }
    input.addEventListener("focus", loadTickers);
    input.addEventListener("input", function () { loadTickers().then(show); });
    input.addEventListener("keydown", function (e) {
      if (ul.hidden) return;
      if (e.key === "ArrowDown") { sel = Math.min(shown.length - 1, sel + 1); mark(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { sel = Math.max(-1, sel - 1); mark(); e.preventDefault(); }
      else if (e.key === "Escape") { hide(); }
      else if (e.key === "Enter" && sel >= 0) { e.preventDefault(); hide(); pick(shown[sel][0]); }
    });
    ul.addEventListener("mousedown", function (e) {
      var li = e.target.closest("li"); if (li) { e.preventDefault(); hide(); pick(shown[+li.getAttribute("data-i")][0]); }
    });
    document.addEventListener("click", function (e) { if (!input.parentNode.parentNode.contains(e.target)) hide(); });
    return {hide: hide, best: function () { return shown[0] && shown[0][0]; }};
  }
  var VS = /^\s*(\S+)\s+(?:vs\.?|versus|v\.?|and|&|,)\s*(\S+)\s*$/i;
  var mainSug = suggester(q, list, function (v) { var m = v.match(VS); return m ? m[2] : v; }, function (t) {
    var m = q.value.match(VS);
    if (m) goCompare(m[1], t); else go(t);
  });
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var v = q.value.trim(), m = v.match(VS) || v.match(/^\s*([A-Za-z0-9.\-]{1,8})\s*,\s*([A-Za-z0-9.\-]{1,8})\s*$/);
    if (!v) { q.focus(); return; }
    mainSug.hide();
    if (m) { goCompare(m[1], m[2]); return; }
    if (TICKERS && !/^[A-Za-z0-9.\-]{1,6}$/.test(v) && mainSug.best()) v = mainSug.best();
    go(v);
  });
  (function () {
    var ca = $("#ca"), cb = $("#cb"), f = $("#cmphome");
    var sa = suggester(ca, $("#casugg"), function (v) { return v; }, function (t) { ca.value = t; cb.focus(); });
    var sb = suggester(cb, $("#cbsugg"), function (v) { return v; }, function (t) { cb.value = t; if (ca.value.trim()) goCompare(ca.value, t); else ca.focus(); });
    var pickT = function (inp, sug) { var v = inp.value.trim(); return TICKERS && v && !/^[A-Za-z0-9.\-]{1,6}$/.test(v) && sug.best() ? sug.best() : v; };
    f.addEventListener("submit", function (e) {
      e.preventDefault(); sa.hide(); sb.hide();
      var a = pickT(ca, sa), b = pickT(cb, sb);
      if (!a) { ca.focus(); return; } if (!b) { cb.focus(); return; }
      goCompare(a, b);
    });
  })();
  $$(".chips button").forEach(function (b) { b.addEventListener("click", function () { go(b.getAttribute("data-t")); }); });
  document.addEventListener("keydown", function (e) {  // "/" jumps to the command line
    if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); q.focus(); q.select(); }
  });

  // ---------------------------------------------------------------- routing
  var VIEWS = ["screener", "watchlist", "backtest"];
  function norm(t) { return String(t || "").trim().toUpperCase().replace(/[./]/g, "-").replace(/[^A-Z0-9-]/g, "").slice(0, 12); }
  function go(t) {
    t = norm(t); if (!t) return;
    q.value = ""; q.blur();
    if (location.pathname !== "/" + t) history.pushState({}, "", "/" + t);
    load(t);
  }
  function goCompare(a, b) {
    a = norm(a); b = norm(b); if (!a || !b) return;
    if (a === b) { go(a); return; }
    q.value = ""; q.blur();
    var path = "/" + a + "/vs/" + b;
    if (location.pathname !== path) history.pushState({}, "", path);
    loadCompare(a, b);
  }
  function nav(view) {
    if (location.pathname !== "/" + view) history.pushState({}, "", "/" + view);
    showView(view);
  }
  function fromUrl() {
    var p = location.pathname.replace(/^\/+|\/+$/g, ""), sp = new URLSearchParams(location.search);
    if (VIEWS.indexOf(p.toLowerCase()) >= 0) return {view: p.toLowerCase()};
    var m = p.match(/^([^/]+)\/vs\/([^/]+)$/i);
    if (m) return {t: norm(m[1]), vs: norm(m[2])};
    return {t: norm(sp.get("t") || (p && p !== "index.html" && p.indexOf("/") < 0 ? p : "")), vs: norm(sp.get("vs"))};
  }
  function route(replace) {
    var u = fromUrl();
    if (u.view) showView(u.view);
    else if (u.t && u.vs && u.t !== u.vs) { if (replace) history.replaceState({}, "", "/" + u.t + "/vs/" + u.vs); loadCompare(u.t, u.vs); }
    else if (u.t) { if (replace) history.replaceState({}, "", "/" + u.t); load(u.t); }
    else home();
  }
  window.addEventListener("popstate", function () { route(false); });
  document.addEventListener("click", function (e) {
    var a = e.target.closest("a[data-nav], a[data-nav-link], a[data-home], a[data-go]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    if (a.hasAttribute("data-home")) { history.pushState({}, "", "/"); home(); }
    else if (a.hasAttribute("data-go")) go(a.getAttribute("data-go"));
    else nav(a.getAttribute("data-nav") || a.getAttribute("data-nav-link"));
  });
  function setTab(view) { $$(".tabs a[data-nav]").forEach(function (a) { if (a.getAttribute("data-nav") === view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); }); }
  var seq = 0, timer = null, CHARTS = [], VIEW = null;
  function reset(view) {
    seq++; clearInterval(timer); hideTip();
    CHARTS.forEach(function (c) { try { c.remove(); } catch (e) { /* already gone */ } }); CHARTS = [];
    VIEW = null; setTab(view || "");
    hero.classList.toggle("compact", view !== "home");
    out.classList.remove("ready");
    return seq;
  }
  function home() {
    reset("home"); out.innerHTML = ""; document.title = BASE_TITLE; showRecent(); homeExtras(); window.scrollTo({top: 0});
  }
  function showView(view) {
    var my = reset(view);
    window.scrollTo({top: 0});
    if (view === "screener") screener(my);
    else if (view === "watchlist") watchPage(my);
    else if (view === "backtest") backtestPage(my);
  }

  // ---------------------------------------------------------------- loading and errors
  var steps = ["Finding the company", "Reading its SEC filings", "Fetching the share price", "Working out the score"];
  function loading(label) {
    var i = 0, sk = function (w, h, extra) { return '<div class="skeleton" style="width:' + w + ";height:" + (h || 12) + "px;" + (extra || "") + '"></div>'; };
    out.innerHTML = '<div class="thead"><div style="flex:1">' + sk("30%", 30) + sk("45%", 12, "margin-top:10px") + "</div></div>" +
      '<div class="tgrid"><div><div class="card" aria-busy="true"><div class="loading"><span class="spin"></span><span id="step">' + esc(steps[0]) + " for " + esc(label) + "…</span></div>" +
      '<div class="bd">' + sk("100%", 360) + "</div></div></div><div>" +
      '<div class="card"><div class="bd">' + [80, 60, 90, 70, 50, 85].map(function (w) { return sk(w + "%", 12, "margin:10px 0"); }).join("") + "</div></div></div></div>";
    clearInterval(timer);
    timer = setInterval(function () { i = Math.min(steps.length - 1, i + 1); var s = $("#step"); if (s) s.textContent = steps[i] + "…"; }, 1400);
  }
  function fail(t, msg) {
    clearInterval(timer);
    out.innerHTML = '<div class="card" style="margin-top:20px"><div class="error"><b>Couldn’t score ' + esc(t) + "</b>" + esc(msg) + "</div></div>";
  }
  function load(t) {
    var my = reset("ticker");
    loading(t);
    window.scrollTo({top: 0});
    fetchScore(t).then(function (j) {
      if (my !== seq) return;
      clearInterval(timer); remember(j); render(j, my);
    }, function (e) { if (my === seq) fail(t, e.message); });
  }
  function loadCompare(a, b) {
    var my = reset("compare");
    loading(a + " and " + b);
    window.scrollTo({top: 0});
    Promise.all([fetchScore(a), fetchScore(b)]).then(function (rs) {
      if (my !== seq) return;
      clearInterval(timer); remember(rs[0]); remember(rs[1]); renderCompare(rs[0], rs[1]);
    }, function (e) { if (my === seq) fail(e.ticker || a + " and " + b, e.message); });
  }

  // ---------------------------------------------------------------- small pieces
  function ringSvg(score, size) {
    var sw = Math.round(size * 0.075), r = (size - sw) / 2, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, (score || 0) / 10)), ticks = "";
    [3.5, 5, 6.5, 8].forEach(function (v) {
      var a = -Math.PI / 2 + v / 10 * 2 * Math.PI, r1 = r - sw / 2 - 5, r2 = r - sw / 2 - 1;
      ticks += '<line x1="' + (size / 2 + Math.cos(a) * r1).toFixed(1) + '" y1="' + (size / 2 + Math.sin(a) * r1).toFixed(1) + '" x2="' + (size / 2 + Math.cos(a) * r2).toFixed(1) +
        '" y2="' + (size / 2 + Math.sin(a) * r2).toFixed(1) + '" stroke="#3a4456" stroke-width="1.5" stroke-linecap="round"/>';
    });
    return '<svg viewBox="0 0 ' + size + " " + size + '" aria-hidden="true">' + ticks + '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke="' + C.track + '" stroke-width="' + sw + '"/>' +
      '<circle class="arc" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke="' + TONE_INK[tone(score)] + '" stroke-width="' + sw + '" stroke-linecap="round"' +
      ' stroke-dasharray="' + c.toFixed(2) + '" stroke-dashoffset="' + c.toFixed(2) + '" data-off="' + (c * (1 - f)).toFixed(2) + '" transform="rotate(-90 ' + size / 2 + " " + size / 2 + ')"/></svg>';
  }
  function ring(score, label, big) {
    return '<div class="ring" role="img" aria-label="' + esc(label || "Score " + num(score) + " out of 10") + '">' + ringSvg(score, 200) +
      '<div class="in"><span class="num">' + (score == null ? "–" : score.toFixed(2)) + "<small>/10</small></span>" + (big ? '<span class="of">Overall</span>' : "") + "</div></div>";
  }
  var GRADE_BANDS = [["F", 0, 3.5], ["D", 3.5, 5], ["C", 5, 6.5], ["B", 6.5, 8], ["A", 8, 10]];
  function gradeScale(s) {
    return '<div class="scale" style="color:' + TONE_INK[tone(s.overall)] + '" aria-hidden="true">' + GRADE_BANDS.map(function (g) {
      return '<span class="' + (g[0] === s.grade ? "on" : "") + '"></span>'; }).join("") + '</div><div class="scalel" aria-hidden="true">' +
      GRADE_BANDS.map(function (g) { return "<span" + (g[0] === s.grade ? ' style="color:var(--ink)"' : "") + ">" + g[0] + "</span>"; }).join("") + "</div>";
  }
  function animate() {
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      $$(".fill[data-w]", out).forEach(function (el) { el.style.width = el.getAttribute("data-w"); });
      $$(".arc[data-off]", out).forEach(function (el) { el.style.strokeDashoffset = el.getAttribute("data-off"); });
    }); });
  }
  function shareButtons(path) {
    return '<button class="btn" type="button" id="share">' + ICON_LINK + "<span>Copy link</span></button>" +
      '<a class="btn" href="' + esc("/api/og?" + path) + '" target="_blank" rel="noopener">' + ICON_IMG + "<span>Share image</span></a>";
  }
  function hookShare() {
    var b = $("#share"); if (!b) return;
    b.addEventListener("click", function () {
      var url = location.origin + location.pathname, done = function () {
        b.classList.add("ok"); b.innerHTML = ICON_OK + "<span>Link copied</span>";
        clearTimeout(b._t); b._t = setTimeout(function () { b.classList.remove("ok"); b.innerHTML = ICON_LINK + "<span>Copy link</span>"; }, 2200);
      };
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(url).then(done, function () { if (fallbackCopy(url)) done(); else toast(url); });
      else if (fallbackCopy(url)) done(); else toast(url);
    });
  }
  function fallbackCopy(text) {
    var ta = document.createElement("textarea"); ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select(); var ok = false; try { ok = document.execCommand("copy"); } catch (e) { /* no copy */ } ta.remove(); return ok;
  }
  function toast(msg) {
    $$(".toast").forEach(function (t) { t.remove(); });
    var t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg; document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2200);
  }
  function starBtn(t, cls) {
    var on = watching(t);
    return '<button type="button" class="' + (cls || "star") + (on ? " on" : "") + '" data-star="' + esc(t) + '" aria-pressed="' + on + '" aria-label="' + (on ? "Remove " : "Add ") + esc(t) + (on ? " from" : " to") + ' your watchlist" title="Watchlist">' +
      (cls ? (on ? "★ Watching" : "☆ Watch") : on ? "★" : "☆") + "</button>";
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-star]");
    if (!b) return;
    e.stopPropagation(); e.preventDefault();
    var t = b.getAttribute("data-star"), on = toggleWatch(t), big = b.classList.contains("btn");
    $$('[data-star="' + t + '"]').forEach(function (x) {
      x.classList.toggle("on", on); x.setAttribute("aria-pressed", String(on));
      x.textContent = x.classList.contains("btn") ? (on ? "★ Watching" : "☆ Watch") : on ? "★" : "☆";
    });
    if (VIEW && VIEW.kind === "watchlist" && !big) watchPage(seq);
  }, true);

  // radar: one polygon per series, 0–10 on every axis
  function radar(names, series, size) {
    var cx = size / 2, cy = size / 2, R = size / 2 - 34, n = names.length, g = "";
    var pt = function (i, v) { var a = -Math.PI / 2 + i * 2 * Math.PI / n; return [cx + Math.cos(a) * R * v / 10, cy + Math.sin(a) * R * v / 10]; };
    [2.5, 5, 7.5, 10].forEach(function (lv) {
      g += '<polygon points="' + names.map(function (_, i) { return pt(i, lv).map(function (x) { return x.toFixed(1); }).join(","); }).join(" ") +
        '" fill="none" stroke="' + (lv === 10 ? "#2c3442" : "#1d222c") + '" stroke-width="1"/>';
    });
    var one = series.length === 1 && !series[0].color;
    names.forEach(function (nm, i) {
      var e = pt(i, 10), l = pt(i, 12.2), ang = -Math.PI / 2 + i * 2 * Math.PI / n, a = Math.cos(ang), up = Math.sin(ang) < -0.5;
      var ty = l[1] + (one ? (up ? -12 : Math.sin(ang) > 0.5 ? 8 : -2) : 4);
      g += '<line x1="' + cx + '" y1="' + cy + '" x2="' + e[0].toFixed(1) + '" y2="' + e[1].toFixed(1) + '" stroke="#1d222c"/>' +
        '<g class="lab" data-i="' + i + '"><text x="' + l[0].toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="' + (Math.abs(a) < 0.2 ? "middle" : a > 0 ? "start" : "end") + '">' + esc(nm) +
        (one ? '<tspan class="rs" x="' + l[0].toFixed(1) + '" dy="15">' + num(series[0].scores[i]) + "</tspan>" : "") + "</text></g>";
    });
    series.forEach(function (s) {
      var ps = s.scores.map(function (v, i) { return pt(i, v == null ? 0 : v); }), col = s.color || C.amber;
      g += '<polygon points="' + ps.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" ") + '" fill="' + col + '" fill-opacity="' + (one ? 0.08 : 0.12) +
        '" stroke="' + col + '" stroke-opacity=".85" stroke-width="1.5" stroke-linejoin="round"/>';
      ps.forEach(function (p, i) {
        g += '<circle class="vx" data-i="' + i + '" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="4" fill="' + (one ? TONE_INK[tone(s.scores[i])] : col) + '" stroke="' + C.panel + '" stroke-width="2"><title>' +
          esc((s.label ? s.label + " · " : "") + names[i] + ": " + num(s.scores[i])) + "</title></circle>";
      });
    });
    return '<svg class="radar" viewBox="-72 -8 ' + (size + 144) + " " + (size + 20) + '" role="img" aria-label="Pillar scores on a radar chart">' + g + "</svg>";
  }

  // ---------------------------------------------------------------- one company
  function render(r, my) {
    var s = r.score, px = r.price, f = r.facts, cur = r.currency;
    document.title = r.ticker + " " + (px ? cash(px.price, px.currency) + " · " : "") + s.overall.toFixed(2) + "/10 (" + s.grade + ") | Stock Scorecard";
    var h = "";
    if (r.ticker === "OPEN") h += '<div class="card"><div class="banner"><span>There’s an in-depth Opendoor scorecard, with Opendoor’s own tracker, debt split and dilution line by line.</span>' +
      '<a class="btn" href="https://opendoor.thisisfed.xyz/">Open it</a></div></div>';
    var chg = px && px.change_1d != null ? px.change_1d : null;
    h += '<div class="thead"><div><div class="who"><span class="tk">' + esc(r.ticker) + "</span><h2>" + esc(r.name) + "</h2></div>" +
      '<div class="meta"><span>' + esc(r.exchange || "US markets") + "</span><span>" + esc(r.sector.label) + "</span><span>Filings to " + esc(date(f.period_end)) + "</span></div>" +
      (px ? '<div class="quote"><span class="px">' + esc(cash(px.price, px.currency)) + "</span>" + (chg != null ? '<span class="chg ' + updn(chg) + '">' + (chg >= 0 ? "▲ " : "▼ ") + spct(chg, 2) + "</span>" : "") +
        '<span class="asof">close ' + esc(date(px.date)) + " · delayed</span></div>" : "") +
      '<form class="cmpform search" id="cmpform" hidden autocomplete="off"><div class="box"><span class="pr">vs</span><input id="cq" type="text" autocapitalize="characters" spellcheck="false" placeholder="Compare ' +
      esc(r.ticker) + ' with…" aria-label="Ticker to compare with" aria-autocomplete="list" aria-controls="csugg" aria-expanded="false"><button type="submit">Compare</button></div>' +
      '<ul id="csugg" class="sugg" role="listbox" hidden></ul></form></div>' +
      '<div class="actions">' + starBtn(r.ticker, "btn") + '<button class="btn" type="button" id="cmpbtn" aria-expanded="false" aria-controls="cmpform">' + ICON_VS + "<span>Compare</span></button>" +
      shareButtons("t=" + encodeURIComponent(r.ticker)) + '<a class="btn" href="' + esc(r.links.filings) + '" target="_blank" rel="noopener">SEC filings</a></div></div>';

    // left: chart and score history; right: score, pillars, key stats
    h += '<div class="tgrid"><div>' + chartPanel(r) +
      '<div class="card" id="hist"><div class="hd"><div><h2>Score history</h2><p class="sub">The score on every quarter end since 2013, from the filings published by then</p></div>' +
      '<div class="right" id="histr"></div></div><div class="bd" id="histb"><p class="empty">Loading…</p></div></div></div><div>';
    h += '<div class="card"><div class="hd"><h2>Score</h2><div class="right"><span class="badge grey">LIVE</span><span class="sub">scored ' + esc(ago(r.generated)) + "</span></div></div>" +
      '<div class="bd"><div class="scorebox">' + ring(s.overall, r.ticker + " scores " + s.overall.toFixed(2) + " out of 10, grade " + s.grade, true) +
      '<div><div class="gline"><span class="grade xl ' + tone(s.overall) + '" role="img" aria-label="Grade ' + esc(s.grade) + '">' + esc(s.grade) + '</span><p class="vd"><b>' +
      esc(s.verdict.split(":")[0]) + "</b><br>" + esc((s.verdict.split(":")[1] || "").replace(/\.$/, "").trim()) + "</p></div>" + gradeScale(s) + "</div></div>" +
      '<p class="summary">' + esc(s.summary || s.verdict) + '</p><p class="why">' + esc(s.reason) + "</p></div></div>";
    h += '<div class="card"><div class="hd"><h2>Pillars</h2><span class="sub">weight · 0–10</span></div><div class="bd" style="padding-top:8px">' +
      '<div class="phead" aria-hidden="true"><span>Pillar</span><span class="axis"><span>0</span><span>5</span><span>10</span></span><span>Wt</span><span>Score</span></div>' + s.pillars.map(function (p, i) {
        return '<a class="pbar" href="#p' + i + '" data-i="' + i + '"><span class="nm">' + esc(p.name) + '</span><div class="track" role="img" aria-label="' + esc(p.name + " " + num(p.score) + " out of 10, " + p.weight + "% weight") +
          '"><div class="fill ' + tone(p.score) + '" style="width:0" data-w="' + ((p.score || 0) * 10) + '%"></div><span class="tk" style="left:50%"></span></div><span class="wt">' + p.weight + "%</span><b>" + num(p.score) + "</b></a>";
      }).join("") + radar(s.pillars.map(function (p) { return p.name; }), [{scores: s.pillars.map(function (p) { return p.score; })}], 320) + "</div></div>";
    var vc = f.value_currency || cur, rng = px && px.high_52w > px.low_52w ? (px.price - px.low_52w) / (px.high_52w - px.low_52w) : null;
    var stat = function (l, v, sub, cls) { return '<div class="stat"><div class="l">' + esc(l) + '</div><div class="v ' + (cls || "") + '">' + v + '</div><div class="s">' + (sub || "&nbsp;") + "</div></div>"; };
    h += '<div class="card"><div class="hd"><h2>Key stats</h2><span class="sub">last 12 months</span></div><div class="stats">' +
      stat("Market cap", esc(money(f.market_cap, vc)), f.ev != null ? "EV " + esc(money(f.ev, vc)) : "") +
      stat("Revenue", esc(money(f.revenue_ttm, cur)), "op. profit " + esc(money(f.operating_income_ttm, cur))) +
      (r.model === "financial" ? stat("Net income", esc(money(f.net_income_ttm, cur)), "equity " + esc(money(f.equity, cur)))
        : stat("Free cash flow", esc(money(f.fcf_ttm, cur)), "net income " + esc(money(f.net_income_ttm, cur)))) +
      stat("Cash · debt", esc(money(f.cash, cur)), "debt " + esc(f.debt == null ? "not filed" : money(f.debt, cur))) +
      stat("1-year return", esc(px ? spct(px.return_1y) : "n/a"), px && px.ma200 ? "vs 200-day avg " + esc(spct(px.price / px.ma200 - 1)) : "", px ? updn(px.return_1y) : "") +
      '<div class="stat"><div class="l">52-week range</div><div class="v">' + (px ? esc(cash(px.low_52w, px.currency)) + " – " + esc(cash(px.high_52w, px.currency)) : "n/a") + "</div>" +
      (rng != null ? '<div class="rangebar"><i style="left:calc(' + (rng * 100).toFixed(1) + '% - 1px)"></i></div>' : "") + "</div>" +
      "</div></div></div></div>";

    if (r.warnings && r.warnings.length) h += '<div class="card"><div class="hd"><h2>Good to know</h2></div><div class="bd"><ul class="notes">' +
      r.warnings.map(function (w) { return "<li>" + esc(w) + "</li>"; }).join("") + "</ul></div></div>";

    h += '<p class="section">What drives each score</p><div class="grid">' + s.pillars.map(function (p, pi) {
      var rows = p.metrics.length ? '<div class="mh" aria-hidden="true"><span>Measure</span><span>Value</span><span>0–10</span><span>Pts</span></div>' + p.metrics.map(function (i, mi) {
        var w = i.score == null ? 0 : i.score * 10;
        return '<button type="button" class="m" data-p="' + pi + '" data-i="' + mi + '" aria-describedby="mtip"><span class="lab">' + esc(i.label) + (i.note ? "<small>" + esc(i.note) + "</small>" : "") +
          '</span><span class="val">' + esc(i.text) + '</span><span class="mini' + (i.score == null ? " na" : "") + '" aria-hidden="true">' + (i.score == null ? "" : '<i class="' + tone(i.score) + '" style="width:' + Math.max(4, w) + '%"></i>') +
          '</span><span class="pts">' + (i.score == null ? "–" : i.score.toFixed(1)) + "</span></button>";
      }).join("") : '<p class="empty">No data for this pillar.</p>';
      return '<div class="card" id="p' + pi + '"><div class="hd"><div><h2>' + esc(p.name) + ' <span class="sub" style="text-transform:none;letter-spacing:0">· ' + p.weight + '%</span></h2><p class="sub">' + esc(p.question) + '</p></div>' +
        '<span class="badge ' + tone(p.score) + '">' + num(p.score) + '</span></div><div class="bd" style="padding-top:6px;padding-bottom:6px">' + rows + "</div></div>";
    }).join("") + "</div>";

    if (r.quarters && r.quarters.length) h += quarters(r);

    var tagText = Object.keys(r.tags || {}).map(function (k) { return k.replace(/_/g, " ") + ": " + r.tags[k].join(" + "); }).join("; ");
    h += '<div class="card"><div class="hd"><h2>Where the numbers come from</h2></div><div class="bd" style="font-size:13px;color:var(--muted2)">' +
      '<p style="margin-top:0">Financial statements to ' + esc(date(f.period_end)) + ", balance sheet at " + esc(date(f.balance_sheet_date)) + ", from SEC EDGAR (company " + esc(r.cik) + "). " +
      "Industry: " + esc(r.sector.sic_label || "not given") + " (SIC " + esc(r.sector.sic || "–") + "), scored against " + esc(r.sector.label.toLowerCase()) + " norms. " +
      "Shares: " + esc(f.shares ? (f.shares / 1e6).toFixed(1) + "M" : "n/a") + ", " + esc(f.shares_source) + ". " +
      (px ? "Price: " + esc(px.source) + ", close on " + esc(date(px.date)) + ". " : "") + "</p>" +
      "<details><summary>Which reported items were used</summary><p class=\"tags\">" + esc(tagText) + "</p></details></div></div>";
    out.innerHTML = h; out.classList.add("ready");
    VIEW = {kind: "single", r: r};
    animate(); hookShare(); hookMeasures(r); hookPillars(); hookCompareForm(r.ticker);
    whenCharts(function () { if (my === seq) trading(r); });
    scoreHistory(r, my);
    setMethodSector(r.sector.key, r.model);
  }

  function hookPillars() {
    var sel = function (i) { return $$('.pbar[data-i="' + i + '"], .radar .vx[data-i="' + i + '"], .radar g.lab[data-i="' + i + '"]', out); };
    $$(".pbar, .radar .vx, .radar g.lab", out).forEach(function (el) {
      var i = el.getAttribute("data-i");
      ["mouseenter", "focus"].forEach(function (ev) { el.addEventListener(ev, function () { sel(i).forEach(function (x) { x.classList.add("hl"); }); }); });
      ["mouseleave", "blur"].forEach(function (ev) { el.addEventListener(ev, function () { sel(i).forEach(function (x) { x.classList.remove("hl"); }); }); });
    });
  }
  var tipFor = null, tipAt = 0;
  function hookMeasures(r) {
    $$(".m", out).forEach(function (b) {
      var p = r.score.pillars[+b.getAttribute("data-p")], m = p.metrics[+b.getAttribute("data-i")];
      var open = function () { showTip(b, m, r); };
      b.addEventListener("mouseenter", open);
      b.addEventListener("mouseleave", function (e) { if (e.pointerType !== "touch") hideTip(); });
      b.addEventListener("focus", open);
      b.addEventListener("blur", hideTip);
      b.addEventListener("click", function () { if (tipFor === b && Date.now() - tipAt > 400) hideTip(); else open(); });
    });
  }
  function showTip(b, m, r) {
    if (tipFor) tipFor.classList.remove("on");
    if (tipFor !== b) tipAt = Date.now();
    tipFor = b; b.classList.add("on");
    var lowerBetter = m.bad > m.good, pos = m.score == null ? null : m.score * 10;
    mtip.innerHTML = '<div class="t">' + esc(m.label) + '</div><div class="v">Value <b>' + esc(m.text) + "</b> · " + (m.score == null ? "no data, left out of the pillar" : "<b>" + m.score.toFixed(1) + "</b> of 10 points") + "</div>" +
      '<div class="sc">' + (pos == null ? "" : '<span class="pin" style="left:' + pos + '%"></span><span class="mk" style="left:' + Math.max(8, Math.min(92, pos)) + '%">' + esc(m.text) + "</span>") + "</div>" +
      '<div class="ends"><span>0 points at<b>' + esc(fmtRule(m.bad, m.fmt)) + "</b></span><span>10 points at<b>" + esc(fmtRule(m.good, m.fmt)) + "</b></span></div>" +
      '<div class="ft">' + (lowerBetter ? "Lower is better. " : "Higher is better. ") + "Straight line in between, capped at 0 and 10. Set for " + esc(r.sector.label.toLowerCase()) + ".</div>";
    mtip.hidden = false;
    var rc = b.getBoundingClientRect(), tw = mtip.offsetWidth, th = mtip.offsetHeight, sx = window.scrollX, sy = window.scrollY;
    var left = Math.min(Math.max(12, rc.left + rc.width - tw), document.documentElement.clientWidth - tw - 12);
    var top = rc.bottom + 8 + th > window.innerHeight && rc.top - th - 8 > 0 ? rc.top - th - 8 : rc.bottom + 8;
    mtip.style.left = (left + sx) + "px"; mtip.style.top = (top + sy) + "px";
  }
  function hideTip() { if (tipFor) tipFor.classList.remove("on"); tipFor = null; mtip.hidden = true; }
  document.addEventListener("scroll", function () { if (tipFor && !tipFor.matches(":focus") && Date.now() - tipAt > 400) hideTip(); }, {passive: true});
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") hideTip(); });
  function hookCompareForm(t) {
    var btn = $("#cmpbtn"), f = $("#cmpform"), ci = $("#cq");
    if (!btn) return;
    var sug = suggester(ci, $("#csugg"), function (v) { return v; }, function (b) { goCompare(t, b); });
    btn.addEventListener("click", function () { f.hidden = !f.hidden; btn.setAttribute("aria-expanded", String(!f.hidden)); if (!f.hidden) ci.focus(); });
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var v = ci.value.trim(); if (!v) { ci.focus(); return; }
      if (TICKERS && !/^[A-Za-z0-9.\-]{1,6}$/.test(v) && sug.best()) v = sug.best();
      sug.hide(); goCompare(t, v);
    });
  }

  // ---------------------------------------------------------------- the trading chart (TradingView Lightweight Charts)
  function whenCharts(fn) {
    if (window.LightweightCharts) return fn();
    var n = 0, iv = setInterval(function () { if (window.LightweightCharts || ++n > 100) { clearInterval(iv); if (window.LightweightCharts) fn(); } }, 50);
  }
  function lwOpts(extra) {
    var o = {autoSize: true,
      layout: {background: {type: "solid", color: C.panel}, textColor: C.muted, fontFamily: "JetBrains Mono, ui-monospace, monospace", fontSize: 11},
      grid: {vertLines: {color: C.grid}, horzLines: {color: C.grid}},
      rightPriceScale: {borderColor: C.line}, leftPriceScale: {borderColor: C.line},
      timeScale: {borderColor: C.line, rightOffset: 3, minBarSpacing: 0.5},
      crosshair: {mode: 0, vertLine: {color: "#3a4456", labelBackgroundColor: "#2c3442"}, horzLine: {color: "#3a4456", labelBackgroundColor: "#2c3442"}},
      localization: {dateFormat: "dd MMM 'yy"}};
    Object.keys(extra || {}).forEach(function (k) { o[k] = Object.assign({}, o[k] || {}, extra[k]); });
    return o;
  }
  function chartPanel(r) {
    if (!(r.bars && r.bars.length > 20) && !(r.history && r.history.length > 20)) return "";
    var P = store(PKEY, {}), on = function (k, d) { return P[k] == null ? d : P[k]; };
    var tog = function (k, label, d, color) { return '<button type="button" class="tog" data-tog="' + k + '" aria-pressed="' + on(k, d) + '">' + (color ? '<i style="background:' + color + '"></i>' : "") + label + "</button>"; };
    return '<div class="card"><div class="hd"><div class="tools"><h2 style="margin-right:6px">Price</h2><div class="seg" role="group" aria-label="Time range">' +
      [["1M", 21], ["3M", 63], ["6M", 126], ["1Y", 252], ["2Y", 504]].map(function (x) { return '<button type="button" data-days="' + x[1] + '" aria-pressed="false">' + x[0] + "</button>"; }).join("") +
      '</div><div class="seg" role="group" aria-label="Chart type"><button type="button" data-type="candles" aria-pressed="false">Candles</button><button type="button" data-type="line" aria-pressed="false">Line</button></div></div>' +
      '<div class="tools">' + tog("ma50", "MA 50", true, C.amber) + tog("ma200", "MA 200", true, C.purple) + tog("vol", "Volume", true) + tog("rsi", "RSI 14", false) + tog("ev", "Results", true, C.blue) + "</div></div>" +
      '<div class="tchart"><div class="ohlc" id="ohlc"></div><div class="main" id="tvmain"></div><div class="sub2" id="tvrsi" hidden><span class="rsil" id="rsil"></span></div></div>' +
      '<div class="chartnote"><span>Daily bars, ' + esc((r.price || {}).source || "") + ", delayed. <b style=\"color:" + C.blue + '">R</b> marks a results filing (10-Q or 10-K).</span><span>Scroll to zoom, drag to pan</span></div></div>';
  }
  function sma(bars, n) {
    var o = [], s = 0;
    bars.forEach(function (b, i) { s += b[4]; if (i >= n) s -= bars[i - n][4]; o.push(i >= n - 1 ? {time: b[0], value: s / n} : {time: b[0]}); });
    return o;
  }
  function rsi(bars, n) {
    var o = [], g = 0, l = 0;
    bars.forEach(function (b, i) {
      if (i === 0) { o.push({time: b[0]}); return; }
      var d = b[4] - bars[i - 1][4], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
      o.push(i >= n ? {time: b[0], value: l === 0 ? 100 : 100 - 100 / (1 + g / l)} : {time: b[0]});
    });
    return o;
  }
  function trading(r) {
    var el = $("#tvmain", out); if (!el) return;
    var LW = window.LightweightCharts, P = store(PKEY, {}), opt = function (k, d) { return P[k] == null ? d : P[k]; };
    var full = r.bars && r.bars.length > 20;
    var bars = full ? r.bars : r.history.map(function (h) { return [h[0], h[1], h[1], h[1], h[1], 0]; });
    var chart = LW.createChart(el, lwOpts({rightPriceScale: {scaleMargins: {top: 0.08, bottom: 0.24}}}));
    CHARTS.push(chart);
    var candles = chart.addCandlestickSeries({upColor: C.green, downColor: C.red, borderVisible: false, wickUpColor: C.green, wickDownColor: C.red, priceLineColor: "#3a4456"});
    var line = chart.addAreaSeries({lineColor: C.blue, topColor: "rgba(91,157,255,.18)", bottomColor: "rgba(91,157,255,0)", lineWidth: 2, priceLineColor: "#3a4456"});
    candles.setData(bars.map(function (b) { return {time: b[0], open: b[1], high: b[2], low: b[3], close: b[4]}; }));
    line.setData(bars.map(function (b) { return {time: b[0], value: b[4]}; }));
    var vol = chart.addHistogramSeries({priceScaleId: "vol", priceFormat: {type: "volume"}, lastValueVisible: false, priceLineVisible: false});
    chart.priceScale("vol").applyOptions({scaleMargins: {top: 0.82, bottom: 0}});
    vol.setData(bars.map(function (b) { return {time: b[0], value: b[5], color: b[4] >= b[1] ? "rgba(47,210,122,.32)" : "rgba(255,93,93,.32)"}; }));
    var lopt = {lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false};
    var ma50 = chart.addLineSeries(Object.assign({color: C.amber}, lopt)), ma200 = chart.addLineSeries(Object.assign({color: C.purple}, lopt));
    ma50.setData(sma(bars, 50)); ma200.setData(sma(bars, 200));
    var times = bars.map(function (b) { return b[0]; });
    var marks = (r.events || []).slice().reverse().map(function (e) {
      var i = times.findIndex(function (t) { return t >= e.date; });
      return i < 0 ? null : {time: times[i], position: "belowBar", color: C.blue, shape: "arrowUp", text: "R",
        id: e.form + " for the period to " + date(e.period) + ", filed " + date(e.date)};
    }).filter(Boolean);

    // RSI in its own pane below, time-locked to the main chart
    var rel = $("#tvrsi", out), rchart = LW.createChart(rel, lwOpts({rightPriceScale: {scaleMargins: {top: 0.1, bottom: 0.1}}}));
    CHARTS.push(rchart);
    var rs = rchart.addLineSeries({color: C.purple, lineWidth: 1.5, priceLineVisible: false, autoscaleInfoProvider: function () { return {priceRange: {minValue: 0, maxValue: 100}}; }});
    var rdata = rsi(bars, 14);
    rs.setData(rdata);
    [70, 30].forEach(function (v) { rs.createPriceLine({price: v, color: "#3a4456", lineWidth: 1, lineStyle: 2, axisLabelVisible: true}); });
    var syncing = false;
    chart.timeScale().subscribeVisibleLogicalRangeChange(function (rg) { if (!syncing && rg) { syncing = true; rchart.timeScale().setVisibleLogicalRange(rg); syncing = false; } });
    rchart.timeScale().subscribeVisibleLogicalRangeChange(function (rg) { if (!syncing && rg) { syncing = true; chart.timeScale().setVisibleLogicalRange(rg); syncing = false; } });

    function apply() {
      var type = opt("type", full ? "candles" : "line");
      candles.applyOptions({visible: type === "candles"}); line.applyOptions({visible: type !== "candles"});
      ma50.applyOptions({visible: opt("ma50", true)}); ma200.applyOptions({visible: opt("ma200", true)}); vol.applyOptions({visible: opt("vol", true) && full});
      var withR = opt("ev", true) ? marks : [];
      candles.setMarkers(type === "candles" ? withR : []); line.setMarkers(type !== "candles" ? withR : []);
      var showR = opt("rsi", false);
      rel.hidden = !showR;
      chart.applyOptions({timeScale: {visible: !showR}});
      $$("[data-type]", out).forEach(function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-type") === type)); b.disabled = !full && b.getAttribute("data-type") === "candles"; });
      $$("[data-tog]", out).forEach(function (b) { var k = b.getAttribute("data-tog"); b.setAttribute("aria-pressed", String(opt(k, k === "rsi" ? false : true))); });
    }
    function range(n) {
      P.days = n; keep(PKEY, P);
      var from = times[Math.max(0, times.length - 1 - n)];
      chart.timeScale().setVisibleRange({from: from, to: times[times.length - 1]});
      $$("[data-days]", out).forEach(function (b) { b.setAttribute("aria-pressed", String(+b.getAttribute("data-days") === n)); });
    }
    $$("[data-days]", out).forEach(function (b) { b.addEventListener("click", function () { range(+b.getAttribute("data-days")); }); });
    $$("[data-type]", out).forEach(function (b) { b.addEventListener("click", function () { P.type = b.getAttribute("data-type"); keep(PKEY, P); apply(); }); });
    $$("[data-tog]", out).forEach(function (b) { b.addEventListener("click", function () { var k = b.getAttribute("data-tog"); P[k] = !opt(k, k !== "rsi"); keep(PKEY, P); apply(); }); });

    // legend: open, high, low, close, change and volume under the cursor (the last bar otherwise)
    var lg = $("#ohlc", out), rl = $("#rsil", out), byTime = {}, ma50d = sma(bars, 50), ma200d = sma(bars, 200);
    bars.forEach(function (b, i) { byTime[b[0]] = i; });
    function legend(i) {
      var b = bars[i], p = i > 0 ? bars[i - 1][4] : b[1], d = b[4] / p - 1, cur = (r.price || {}).currency;
      var k = function (l, v, cls) { return "<span>" + l + ' <b class="' + (cls || "") + '">' + v + "</b></span>"; };
      lg.innerHTML = "<span>" + esc(date(b[0])) + "</span>" + (full ? k("O", b[1].toFixed(2)) + k("H", b[2].toFixed(2)) + k("L", b[3].toFixed(2)) : "") + k("C", b[4].toFixed(2), updn(d)) +
        '<span class="' + updn(d) + '">' + spct(d, 2) + "</span>" + (full && b[5] ? k("Vol", (b[5] / 1e6).toFixed(2) + "M") : "") +
        (opt("ma50", true) && ma50d[i].value ? '<span class="k"><i style="background:' + C.amber + '"></i>' + ma50d[i].value.toFixed(2) + "</span>" : "") +
        (opt("ma200", true) && ma200d[i].value ? '<span class="k"><i style="background:' + C.purple + '"></i>' + ma200d[i].value.toFixed(2) + "</span>" : "");
      rl.textContent = rdata[i] && rdata[i].value != null ? "RSI 14  " + rdata[i].value.toFixed(1) : "RSI 14";
      void cur;
    }
    var onMove = function (param) {
      var t = param && param.time, i = t != null && byTime[t] != null ? byTime[t] : bars.length - 1;
      legend(i);
      if (param && param.hoveredObjectId) lg.innerHTML += '<span style="color:' + C.blue + '">' + esc(param.hoveredObjectId) + "</span>";
    };
    chart.subscribeCrosshairMove(onMove); rchart.subscribeCrosshairMove(onMove);
    legend(bars.length - 1);
    apply();
    range(P.days && [21, 63, 126, 252, 504].indexOf(P.days) >= 0 ? Math.min(P.days, bars.length - 1) : Math.min(252, bars.length - 1));
  }

  // ---------------------------------------------------------------- score history (from the weekly back-test)
  function scoreHistory(r, my) {
    Promise.all([file("/data/scores/" + r.ticker + ".json"), file("/data/backtest.json")]).then(function (x) {
      if (my !== seq) return;
      var hd = x[0], bt = x[1], body = $("#histb", out);
      if (!body) return;
      var g = bt && bt.grades ? bt.grades.filter(function (y) { return y.grade === r.score.grade; })[0] : null;
      var gtxt = g && g.excess_12m != null ? '<div class="banner" style="padding:10px 0 0;border-top:1px solid var(--line);margin-top:12px"><span>Since ' + esc(bt.first.slice(0, 4)) +
        ", stocks graded <b>" + esc(g.grade) + "</b> went on to " + (g.excess_12m >= 0 ? "beat" : "trail") + ' the average large company by <b class="' + updn(g.excess_12m) + '">' +
        esc(Math.abs(g.excess_12m * 100).toFixed(1)) + " percentage points</b> over the next 12 months, and beat the median " +
        esc(pct(g.beat_median_12m, 0)) + ' of the time.</span><a class="btn" href="/backtest" data-nav-link="backtest">Back-test</a></div>' : "";
      if (!hd || !hd.rows || hd.rows.length < 2) {
        body.innerHTML = '<p class="empty">' + esc(r.ticker) + " isn’t in the back-test, which covers the 1,000 largest US-listed companies by public float. Its live score is above.</p>" + gtxt;
        return;
      }
      var rows = hd.rows, last = rows[rows.length - 1], first = rows[0];
      $("#histr", out).innerHTML = '<span class="sub">' + esc(date(first[0])) + " → " + esc(date(last[0])) + "</span>";
      body.innerHTML = '<div class="lwbox sm" id="hchart"></div><div class="legend"><span><i style="background:' + C.amber + '"></i>Score (left)</span><span><i style="background:' + C.blue + '"></i>Share price (right)</span></div>' + gtxt;
      whenCharts(function () {
        if (my !== seq) return;
        var el = $("#hchart", out), LW = window.LightweightCharts;
        var ch = LW.createChart(el, lwOpts({leftPriceScale: {visible: true, scaleMargins: {top: 0.08, bottom: 0.06}}, rightPriceScale: {visible: true, scaleMargins: {top: 0.08, bottom: 0.06}},
          timeScale: {rightOffset: 1}}));
        CHARTS.push(ch);
        var ci = hd.cols.indexOf("c"), pi = hd.cols.indexOf("price");
        var pr = ch.addAreaSeries({priceScaleId: "right", lineColor: C.blue, topColor: "rgba(91,157,255,.14)", bottomColor: "rgba(91,157,255,0)", lineWidth: 1, priceLineVisible: false});
        pr.setData(rows.map(function (x) { return {time: x[0], value: x[ci >= 0 ? ci : pi]}; }));
        var sc = ch.addLineSeries({priceScaleId: "left", color: C.amber, lineWidth: 2, lineType: 1, priceLineVisible: false,
          autoscaleInfoProvider: function () { return {priceRange: {minValue: 0, maxValue: 10}}; }});
        sc.setData(rows.map(function (x) { return {time: x[0], value: x[1]}; }));
        [[8, "A"], [6.5, "B"], [5, "C"], [3.5, "D"]].forEach(function (b) { sc.createPriceLine({price: b[0], color: "#2c3442", lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: b[1]}); });
        sc.setMarkers(rows.map(function (x, i) { return i && x[2] !== rows[i - 1][2] ? {time: x[0], position: "aboveBar", color: TONE_INK[gtone(x[2])], shape: "circle", text: x[2]} : null; }).filter(Boolean));
        ch.timeScale().fitContent();
      });
    });
  }

  // ---------------------------------------------------------------- SVG line chart (compare, home)
  function niceTicks(lo, hi, n) {
    var span = hi - lo || Math.abs(hi) || 1, step = Math.pow(10, Math.floor(Math.log10(span / n))), err = span / n / step;
    step *= err >= 7.5 ? 10 : err >= 3 ? 5 : err >= 1.5 ? 2 : 1;
    var o = [], v = Math.ceil(lo / step) * step;
    for (; v <= hi + step * 1e-9; v += step) o.push(+v.toFixed(10));
    return o;
  }
  function lineChart(box, c) {
    var W = Math.max(260, box.clientWidth), small = W < 560, H = c.height || (small ? 200 : 260), n = c.dates.length;
    var R = 14, T = 10, B = 24;
    var all = [].concat.apply([], c.series.map(function (s) { return s.values; })).filter(function (v) { return v != null; });
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all);
    if (c.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    var pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    var ticks = niceTicks(lo, hi, small ? 3 : 4);
    var L = Math.max(34, Math.max.apply(null, ticks.map(function (v) { return c.fmt(v).length; })) * 7 + 12), g = "";
    var x = function (i) { return L + i * (W - L - R) / Math.max(1, n - 1); }, y = function (v) { return T + (1 - (v - lo) / (hi - lo)) * (H - T - B); };
    ticks.forEach(function (v) {
      var yy = y(v).toFixed(1), base = c.zero && Math.abs(v) < 1e-12;
      g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '" stroke="' + (base ? "#2c3442" : C.grid) + '"/>' +
        '<text x="' + (L - 8) + '" y="' + (+yy + 4) + '" text-anchor="end" class="tick">' + esc(c.fmt(v)) + "</text>";
    });
    var marks = [], lastK = "";
    c.dates.forEach(function (d, i) { var k = c.yearly ? d.slice(0, 4) : d.slice(0, 7); if (k !== lastK) { lastK = k; if (i) marks.push(i); } });
    var every = Math.max(1, Math.ceil(marks.length / Math.floor((W - L - R) / (small ? 60 : 76))));
    marks.forEach(function (i, k) {
      if (k % every || x(i) > W - R - 16) return;
      g += '<text x="' + x(i).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle" class="tick">' + esc(c.yearly ? c.dates[i].slice(0, 4) : mon(c.dates[i])) + "</text>";
    });
    c.series.forEach(function (s) {
      var d = "", pen = false;
      s.values.forEach(function (v, i) { if (v == null) { pen = false; return; } d += (pen ? " L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1); pen = true; });
      g += '<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="' + (s.width || 1.6) + '"' + (s.dash ? ' stroke-dasharray="4 3"' : "") + ' stroke-linejoin="round"/>';
    });
    var hover = '<line class="vline" y1="' + T + '" y2="' + (H - B) + '" stroke="#3a4456" stroke-dasharray="3 3" style="display:none"/>';
    box.innerHTML = '<svg class="pchart" tabindex="0" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(c.aria) + '">' + g + hover +
      '<rect x="' + L + '" y="0" width="' + (W - L - R) + '" height="' + H + '" fill="transparent"/></svg><div class="tip" hidden></div>' +
      (c.series.length > 1 && !c.noLegend ? '<div class="legend">' + c.series.map(function (s) { return '<span><i style="background:' + s.color + '"></i>' + esc(s.label) + "</span>"; }).join("") + "</div>" : "");
    var svg = $("svg", box), tip = $(".tip", box), vl = $(".vline", svg);
    function show(i) {
      i = Math.max(0, Math.min(n - 1, i));
      var px = x(i); vl.setAttribute("x1", px); vl.setAttribute("x2", px); vl.style.display = "";
      tip.innerHTML = '<div class="d">' + esc(date(c.dates[i])) + "</div>" + c.series.map(function (s) {
        return s.values[i] == null ? "" : '<div class="r"><i style="background:' + s.color + '"></i><b>' + esc(c.fmt(s.values[i], true)) + "</b><span>" + esc(s.label) + "</span></div>"; }).join("");
      tip.hidden = false;
      var left = px + 12; if (left + tip.offsetWidth > box.clientWidth - 4) left = px - tip.offsetWidth - 12;
      tip.style.left = Math.max(4, left) + "px"; tip.style.top = "8px";
    }
    svg.addEventListener("pointermove", function (e) { var rc = svg.getBoundingClientRect(); show(Math.round((e.clientX - rc.left - L) / ((W - L - R) / Math.max(1, n - 1)))); });
    svg.addEventListener("pointerleave", function () { tip.hidden = true; vl.style.display = "none"; });
  }
  var rw = 0;
  window.addEventListener("resize", function () { clearTimeout(rw); rw = setTimeout(function () { hideTip(); if (VIEW && VIEW.redraw) VIEW.redraw(); }, 120); });

  // ---------------------------------------------------------------- quarterly results
  function spark(vals, kind, color) {
    var W = 200, H = 38, n = vals.length, ok = vals.filter(function (v) { return v != null; });
    if (ok.length < 2) return '<svg viewBox="0 0 200 38"></svg>';
    var lo = Math.min(0, Math.min.apply(null, ok)), hi = Math.max(0, Math.max.apply(null, ok));
    if (kind === "line") { lo = Math.min.apply(null, ok); hi = Math.max.apply(null, ok); var p = (hi - lo) * 0.15 || 0.01; lo -= p; hi += p; }
    var y = function (v) { return 2 + (1 - (v - lo) / (hi - lo || 1)) * (H - 4); }, g = "";
    if (kind === "bars") {
      var bw = W / n, y0 = y(0);
      vals.forEach(function (v, i) {
        if (v == null) return;
        var yy = y(v), top = Math.min(yy, y0), h = Math.max(1.5, Math.abs(yy - y0));
        g += '<rect x="' + (i * bw + 2).toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + (bw - 4).toFixed(1) + '" height="' + h.toFixed(1) + '" rx="1" fill="' + (v < 0 ? C.red : color) + '" fill-opacity="' + (i === n - 1 ? 1 : 0.5) + '"/>';
      });
    } else {
      var pts = [];
      vals.forEach(function (v, i) { if (v != null) pts.push([(i + 0.5) * W / n, y(v)]); });
      g += '<path d="M' + pts.map(function (q2) { return q2[0].toFixed(1) + "," + q2[1].toFixed(1); }).join(" L") + '" fill="none" stroke="' + color + '" stroke-width="2" vector-effect="non-scaling-stroke"/>';
    }
    return '<svg viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" aria-hidden="true">' + g + "</svg>";
  }
  function quarters(r) {
    var cur = r.currency, Q = r.quarters, bank = r.model === "financial";
    var chron = Q.slice().reverse(), lab = function (x) { return mon(x.end); };
    var yoy = function (i, k) {
      var a = Q[i] && Q[i][k], b = Q[i + 4] && Q[i + 4][k];
      if (a == null || b == null) return null;
      return k === "revenue" || k === "fcf" || k === "net_income" ? (b ? (a - b) / Math.abs(b) : null) : a - b;
    };
    var arrow = function (d, k) {
      if (d == null) return '<span class="ar"></span>';
      var rel = k === "revenue" || k === "fcf";
      if (rel ? Math.abs(d) < 0.005 : Math.abs(d) < 0.002) return '<span class="ar" style="color:var(--muted)" title="About level with a year earlier">→</span>';
      var t = rel ? spct(d) : (d >= 0 ? "+" : "−") + Math.abs(d * 100).toFixed(1) + " pts";
      return '<span class="ar ' + (d > 0 ? "up" : "dn") + '" title="' + esc(t + " vs a year earlier") + '">' + (d > 0 ? "▲" : "▼") + "</span>";
    };
    var cell = function (i, k, txt, v) { return '<td class="' + (v != null && v < 0 ? "neg" : "") + '">' + txt + arrow(yoy(i, k), k) + "</td>"; };
    var latest = Q[0], sp = [["Revenue", "bars", chron.map(function (x) { return x.revenue; }), money(latest.revenue, cur), yoy(0, "revenue"), "revenue"],
      ["Operating margin", "line", chron.map(function (x) { return x.op_margin; }), pct(latest.op_margin), yoy(0, "op_margin"), "op_margin"]];
    sp.push(bank ? ["Net income", "bars", chron.map(function (x) { return x.net_income; }), money(latest.net_income, cur), yoy(0, "net_income"), "revenue"]
                 : ["Free cash flow", "bars", chron.map(function (x) { return x.fcf; }), money(latest.fcf, cur), yoy(0, "fcf"), "fcf"]);
    var sparks = '<div class="sparks">' + sp.map(function (s) {
      var d = s[4], dtxt = d == null ? "" : '<small class="' + updn(d) + '">' + (s[5] === "op_margin" ? (d >= 0 ? "+" : "−") + Math.abs(d * 100).toFixed(1) + " pts" : spct(d)) + " y/y</small>";
      return '<div class="spark"><div class="l">' + esc(s[0]) + '</div><div class="v">' + esc(s[3]) + dtxt + "</div>" + spark(s[2], s[1], C.blue) +
        '<div class="ax"><span>' + esc(lab(chron[0])) + "</span><span>" + esc(lab(chron[chron.length - 1])) + "</span></div></div>";
    }).join("") + "</div>";
    return '<p class="section">Quarterly results</p><div class="card"><div class="hd"><h2>Last ' + Q.length + ' quarters</h2><span class="sub">From 10-Q and 10-K filings' + (cur !== "USD" ? ", in " + esc(cur) : "") +
      "; arrows compare with the same quarter a year earlier</span></div><div class=\"bd\">" + sparks +
      '<div class="scroll"><table class="qt"><tr><th>Quarter ended</th><th>Revenue</th><th>Gross margin</th><th>Operating margin</th><th>Net income</th>' + (bank ? "" : "<th>Free cash flow</th>") + "</tr>" +
      Q.map(function (x, i) {
        return '<tr class="' + (i ? "" : "latest") + '"><td>' + esc(date(x.end)) + (i ? "" : '<span class="new">Latest</span>') + "</td>" + cell(i, "revenue", money(x.revenue, cur), null) + cell(i, "gross_margin", pct(x.gross_margin), x.gross_margin) +
          cell(i, "op_margin", pct(x.op_margin), x.op_margin) + '<td class="' + (x.net_income != null && x.net_income < 0 ? "neg" : "") + '">' + money(x.net_income, cur) + '<span class="ar"></span></td>' +
          (bank ? "" : cell(i, "fcf", money(x.fcf, cur), x.fcf)) + "</tr>";
      }).join("") + "</table></div></div></div>";
  }

  // ---------------------------------------------------------------- two companies
  function renderCompare(A, B) {
    var sa = A.score, sb = B.score;
    document.title = A.ticker + " vs " + B.ticker + " (" + sa.overall.toFixed(1) + " vs " + sb.overall.toFixed(1) + ") | Stock Scorecard";
    var path = "t=" + encodeURIComponent(A.ticker) + "&vs=" + encodeURIComponent(B.ticker);
    var h = '<div class="thead"><div><div class="who"><span class="tk">' + esc(A.ticker) + '</span><h2 style="color:var(--muted)">vs</h2><span class="tk" style="color:' + COLORS.a + '">' + esc(B.ticker) + "</span></div>" +
      '<div class="meta"><span>' + esc(A.name) + "</span><span>" + esc(B.name) + '</span></div></div><div class="actions"><a class="btn" href="/' + esc(B.ticker) + "/vs/" + esc(A.ticker) + '" id="swap">⇄ <span>Swap</span></a>' +
      shareButtons(path) + "</div></div>";
    var side = function (r, color) {
      var s = r.score;
      return '<div class="card side"><div class="bd"><div class="who2"><i style="background:' + color + '"></i>' + esc(r.sector.label) + "</div>" +
        "<h3>" + esc(r.name) + " <span>" + esc(r.ticker) + '</span></h3><div class="top2">' + ring(s.overall, r.ticker + " scores " + s.overall.toFixed(2) + " out of 10, grade " + s.grade) +
        '<div><div class="gline"><span class="grade ' + tone(s.overall) + '">' + esc(s.grade) + '</span><p class="vd"><b>' + esc(s.verdict.split(":")[0]) + "</b><br>" + esc((s.verdict.split(":")[1] || "").trim()) +
        '</p></div></div></div><p class="summary">' + esc(s.summary || s.verdict) + '</p><a class="btn" href="/' + esc(r.ticker) + '" data-go="' + esc(r.ticker) + '">Full scorecard →</a></div></div>';
    };
    h += '<div class="cmp2">' + side(A, COLORS.b) + side(B, COLORS.a) + "</div>";
    var names = sa.pillars.map(function (p) { return p.name; }), pb = {};
    sb.pillars.forEach(function (p) { pb[p.name] = p; });
    var wins = [0, 0];
    var rows = sa.pillars.map(function (p) {
      var o = pb[p.name] || {score: null}, a = p.score, b = o.score, wa = a != null && (b == null || a > b), wb = b != null && (a == null || b > a);
      if (wa) wins[0]++; if (wb) wins[1]++;
      var one = function (r, v, w, color) {
        return '<div class="one"><span>' + esc(r.ticker) + '</span><div class="track"><div class="fill" style="width:0;background:' + color + '" data-w="' + ((v || 0) * 10) + '%"></div></div><b class="' + (w ? "win" : "") + '">' + num(v) + "</b></div>";
      };
      return '<div class="cbar"><div class="nm">' + esc(p.name) + "<small>" + p.weight + "% weight</small></div><div class=\"two\">" + one(A, a, wa, COLORS.b) + one(B, b, wb, COLORS.a) + "</div></div>";
    }).join("");
    h += '<div class="card"><div class="hd"><h2>Pillar by pillar</h2><span class="sub">' + esc(A.ticker) + " leads on " + wins[0] + ", " + esc(B.ticker) + " on " + wins[1] +
      (A.model !== B.model ? " · one is scored as a bank or insurer" : "") + '</span></div><div class="bd"><div class="pillars2"><div>' + rows + "</div><div>" +
      radar(names, [{label: A.ticker, color: COLORS.b, scores: sa.pillars.map(function (p) { return p.score; })}, {label: B.ticker, color: COLORS.a, scores: names.map(function (n) { return pb[n] ? pb[n].score : null; })}], 320) +
      '<div class="legend"><span><i style="background:' + COLORS.b + '"></i>' + esc(A.ticker) + '</span><span><i style="background:' + COLORS.a + '"></i>' + esc(B.ticker) + "</span></div></div></div></div></div>";
    var kv = function (r) {
      var f = r.facts, px = r.price;
      return {score: r.score.overall, grade: r.score.grade, price: px ? cash(px.price, px.currency) : "n/a", mcap: money(f.market_cap, f.value_currency || r.currency),
        rev: money(f.revenue_ttm, r.currency), fcf: r.model === "financial" ? money(f.net_income_ttm, r.currency) : money(f.fcf_ttm, r.currency),
        ret: px && px.return_1y != null ? spct(px.return_1y) : "n/a", rt: px && px.return_1y, sector: r.sector.label};
    };
    var ka = kv(A), kb = kv(B), tr = function (lab, a, b, wa, wb) { return "<tr><td>" + esc(lab) + '</td><td class="' + (wa ? "win" : "") + '">' + esc(a) + '</td><td class="' + (wb ? "win" : "") + '">' + esc(b) + "</td></tr>"; };
    var th = '<tr><th></th><th><i style="background:' + COLORS.b + '"></i>' + esc(A.ticker) + '</th><th><i style="background:' + COLORS.a + '"></i>' + esc(B.ticker) + "</th></tr>";
    h += '<div class="cmp2"><div class="card"><div class="hd"><h2>Key numbers</h2><span class="sub">last 12 months</span></div><div class="scroll"><table class="ctable">' + th +
      tr("Overall score", ka.score.toFixed(2), kb.score.toFixed(2), ka.score > kb.score, kb.score > ka.score) + tr("Grade", ka.grade, kb.grade) + tr("Share price", ka.price, kb.price) +
      tr("Market cap", ka.mcap, kb.mcap) + tr("Revenue", ka.rev, kb.rev) + tr(A.model === "financial" || B.model === "financial" ? "Free cash flow (net income for banks)" : "Free cash flow", ka.fcf, kb.fcf) +
      tr("Share price, 1 year", ka.ret, kb.ret, ka.rt != null && kb.rt != null && ka.rt > kb.rt, ka.rt != null && kb.rt != null && kb.rt > ka.rt) + tr("Industry", ka.sector, kb.sector) + "</table></div></div>";
    var both = A.history && B.history && A.history.length > 20 && B.history.length > 20;
    h += both ? '<div class="card"><div class="hd"><h2>Share price</h2><div class="seg" role="group" aria-label="Time range">' + [[252, "1Y"], [126, "6M"], [63, "3M"]].map(function (x) {
      return '<button type="button" data-r="' + x[0] + '" aria-pressed="false">' + x[1] + "</button>"; }).join("") + '</div></div><div class="bd"><div class="chd" id="chd"></div><div class="chartbox" id="chart"></div></div></div>' : "<div></div>";
    h += "</div>";
    var mb = {}; sb.pillars.forEach(function (p) { p.metrics.forEach(function (m) { mb[m.key] = m; }); });
    h += '<p class="section">Measure by measure</p><div class="card"><div class="scroll"><table class="ctable"><tr><th>Measure</th><th><i style="background:' + COLORS.b + '"></i>' + esc(A.ticker) +
      '</th><th><i style="background:' + COLORS.a + '"></i>' + esc(B.ticker) + "</th></tr>" + sa.pillars.map(function (p) {
        return '<tr><td colspan="3" style="font-weight:600;color:var(--ink);background:var(--panel2)">' + esc(p.name) + "</td></tr>" + p.metrics.map(function (m) {
          var o = mb[m.key], a = m.score, b = o && o.score;
          var c = function (x, s) { return x ? esc(x.text) + ' <span class="pt">' + (s == null ? "–" : s.toFixed(1) + " pts") + "</span>" : "–"; };
          return "<tr><td>" + esc(m.label) + '</td><td class="' + (a != null && b != null && a > b ? "win" : "") + '">' + c(m, a) + '</td><td class="' + (a != null && b != null && b > a ? "win" : "") + '">' + c(o, b) + "</td></tr>";
        }).join("");
      }).join("") + "</table></div></div>";
    out.innerHTML = h; out.classList.add("ready");
    var rangeN = 252;
    function draw() {
      var box = $("#chart", out); if (!box) return;
      $$(".seg button[data-r]", out).forEach(function (b) { b.setAttribute("aria-pressed", String(+b.getAttribute("data-r") === rangeN)); });
      var m2 = {}, dates = [], va = [], vb = [];
      B.history.forEach(function (p) { m2[p[0]] = p[1]; });
      var ha = A.history.filter(function (p) { return m2[p[0]] != null; });
      ha.slice(Math.max(0, ha.length - rangeN - 1)).forEach(function (p) { dates.push(p[0]); va.push(p[1]); vb.push(m2[p[0]]); });
      if (dates.length < 10) { box.innerHTML = '<p class="empty">Not enough overlapping prices to compare.</p>'; return; }
      var ra = va.map(function (v) { return v / va[0] - 1; }), rb = vb.map(function (v) { return v / vb[0] - 1; });
      $("#chd", out).innerHTML = '<span style="display:flex;gap:8px;flex-wrap:wrap">' + [[A, ra, COLORS.b], [B, rb, COLORS.a]].map(function (x) {
        var c = x[1][x[1].length - 1];
        return '<span class="badge ' + (c >= 0 ? "green" : "red") + '">' + esc(x[0].ticker) + " " + spct(c) + "</span>";
      }).join("") + '</span><span class="sub">change since ' + esc(date(dates[0])) + "</span>";
      lineChart(box, {dates: dates, series: [{label: A.ticker, color: COLORS.b, values: ra}, {label: B.ticker, color: COLORS.a, values: rb}],
        fmt: function (v) { return spct(v, 0); }, zero: true, aria: "Share price change, " + A.ticker + " and " + B.ticker});
    }
    VIEW = {kind: "compare", redraw: draw};
    $$(".seg button[data-r]", out).forEach(function (b) { b.addEventListener("click", function () { rangeN = +b.getAttribute("data-r"); draw(); }); });
    animate(); hookShare(); draw();
    $("#swap").addEventListener("click", function (e) { e.preventDefault(); goCompare(B.ticker, A.ticker); });
    setMethodSector(A.sector.key, A.model);
  }

  // ---------------------------------------------------------------- shared table pieces
  function heat(v) { return v == null ? '<span class="heat" style="color:var(--muted)">–</span>' : '<span class="heat" style="color:' + TONE_INK[tone(v)] + ";background:" +
    (tone(v) === "green" ? "rgba(47,210,122," : tone(v) === "amber" ? "rgba(245,165,36," : "rgba(255,93,93,") + (0.05 + Math.abs(v - 5) / 5 * 0.13).toFixed(2) + ')">' + v.toFixed(1) + "</span>"; }
  function scell(v) { return v == null ? "–" : '<span class="scell"><span class="bar"><i style="width:' + v * 10 + "%;background:" + TONE_INK[tone(v)] + '"></i></span>' + v.toFixed(2) + "</span>"; }
  function gcell(g) { return g ? '<span class="gcell ' + gtone(g) + '">' + esc(g) + "</span>" : "–"; }
  function sortRows(rows, key, dir) {
    return rows.slice().sort(function (a, b) {
      var x = key(a), y = key(b);
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir;
    });
  }
  function headers(cols, st) {
    return "<tr>" + cols.map(function (c, i) {
      return "<th" + (c.left ? ' style="text-align:left"' : "") + (c.key ? ' data-col="' + i + '"' + (st.col === i ? ' aria-sort="' + (st.dir > 0 ? "ascending" : "descending") + '"' : "") : ' class="nosort"') +
        (c.title ? ' title="' + esc(c.title) + '"' : "") + ">" + c.h + "</th>";
    }).join("") + "</tr>";
  }

  // ---------------------------------------------------------------- screener
  var SCR = {text: "", sector: "", grades: {A: 1, B: 1, C: 1, D: 1, F: 1}, min: "", cap: 0, watch: false, col: 4, dir: -1, limit: 100};
  function screener(my) {
    document.title = "Screener | Stock Scorecard";
    out.innerHTML = '<div class="thead"><div><div class="who"><span class="tk">SCREENER</span><h2>The 1,000 largest US-listed companies, scored</h2></div><div class="meta" id="smeta"><span>Loading…</span></div></div></div>' +
      '<div class="card" id="scard"><div class="loading"><span class="spin"></span>Loading the latest scores…</div></div>';
    file("/data/screener.json").then(function (d) {
      if (my !== seq) return;
      if (!d || !d.rows) { $("#scard").innerHTML = '<div class="error"><b>The screener isn’t built yet</b>It’s rebuilt every Saturday from the back-test run. Try again later.</div>'; return; }
      var rows = d.rows.map(function (x) { return {t: x[0], name: x[1], sector: x[2], s: x[3], g: x[4], p: x[5], price: x[6], mcap: x[7], ret: x[8], sum: x[9]}; });
      var sectors = Array.from(new Set(rows.map(function (r) { return r.sector; }))).sort();
      $("#smeta").innerHTML = "<span>" + rows.length + " companies</span><span>Scored on " + esc(date(d.date)) + " closing prices</span><span>Rebuilt every Saturday; open a company for its live score</span>";
      var cols = [{h: "", key: null}, {h: "Ticker", key: function (r) { return r.t; }, left: 1}, {h: "Company", key: function (r) { return r.name; }, left: 1}, {h: "Industry", key: function (r) { return r.sector; }, left: 1},
        {h: "Score", key: function (r) { return r.s; }}, {h: "Grade", key: function (r) { return r.s; }}]
        .concat(PILLARS.map(function (n, k) { return {h: PSHORT[k], title: n, key: function (r) { return r.p[k]; }}; }))
        .concat([{h: "Price", key: function (r) { return r.price; }}, {h: "Mkt cap", key: function (r) { return r.mcap; }}, {h: "1Y", key: function (r) { return r.ret; }}]);
      $("#scard").innerHTML = '<div class="toolbar"><input type="text" id="sf" placeholder="Filter ticker or name" value="' + esc(SCR.text) + '" aria-label="Filter by ticker or company">' +
        '<select id="ss" aria-label="Industry"><option value="">All industries</option>' + sectors.map(function (s) { return '<option' + (s === SCR.sector ? " selected" : "") + ">" + esc(s) + "</option>"; }).join("") + "</select>" +
        '<span class="gt" role="group" aria-label="Grades">' + ["A", "B", "C", "D", "F"].map(function (g) { return '<button type="button" class="' + gtone(g) + '" data-g="' + g + '" aria-pressed="' + !!SCR.grades[g] + '">' + g + "</button>"; }).join("") + "</span>" +
        '<label>Score ≥ <input type="number" id="smin" min="0" max="10" step="0.5" value="' + esc(SCR.min) + '"></label>' +
        '<select id="scap" aria-label="Market cap"><option value="0">Any size</option>' + [[2e9, "Over $2bn"], [1e10, "Over $10bn"], [5e10, "Over $50bn"], [2e11, "Over $200bn"]].map(function (c) {
          return '<option value="' + c[0] + '"' + (SCR.cap === c[0] ? " selected" : "") + ">" + c[1] + "</option>"; }).join("") + "</select>" +
        '<button type="button" class="tog" id="sw" aria-pressed="' + SCR.watch + '">★ Watchlist only</button><span class="sp"></span><span class="sub" id="scount"></span>' +
        '<button type="button" class="btn" id="scsv">Export CSV</button></div><div class="scroll tablewrap"><table class="dtable" id="stab"></table></div><div class="more" id="smore"></div>';
      var shown = [];
      function draw() {
        var txt = SCR.text.trim().toUpperCase(), min = parseFloat(SCR.min), wl = watchlist();
        var f = rows.filter(function (r) {
          return SCR.grades[r.g] && (!SCR.sector || r.sector === SCR.sector) && (isNaN(min) || r.s >= min) && (!SCR.cap || (r.mcap || 0) >= SCR.cap) &&
            (!SCR.watch || wl.indexOf(r.t) >= 0) && (!txt || r.t.indexOf(txt) === 0 || r.name.toUpperCase().indexOf(txt) >= 0);
        });
        shown = sortRows(f, cols[SCR.col].key, SCR.dir);
        $("#scount").textContent = shown.length + " of " + rows.length;
        $("#stab").innerHTML = "<thead>" + headers(cols, SCR) + "</thead><tbody>" + shown.slice(0, SCR.limit).map(function (r) {
          return '<tr data-t="' + esc(r.t) + '" title="' + esc(r.sum || "") + '"><td>' + starBtn(r.t) + '</td><td class="t" style="text-align:left">' + esc(r.t) + '</td><td class="nm" style="text-align:left">' + esc(r.name) +
            '</td><td class="sec" style="text-align:left">' + esc(r.sector) + "</td><td>" + scell(r.s) + "</td><td>" + gcell(r.g) + "</td>" + r.p.map(function (v) { return "<td>" + heat(v) + "</td>"; }).join("") +
            "<td>" + esc(cash(r.price)) + "</td><td>" + esc(money(r.mcap)) + '</td><td class="' + updn(r.ret) + '">' + esc(spct(r.ret)) + "</td></tr>";
        }).join("") + "</tbody>";
        $("#smore").innerHTML = shown.length > SCR.limit ? '<button type="button" class="btn" id="smorebtn">Show ' + Math.min(100, shown.length - SCR.limit) + " more</button>" : "";
        if (shown.length > SCR.limit) $("#smorebtn").addEventListener("click", function () { SCR.limit += 100; draw(); });
      }
      VIEW = {kind: "screener"};
      $("#sf").addEventListener("input", function (e) { SCR.text = e.target.value; SCR.limit = 100; draw(); });
      $("#ss").addEventListener("change", function (e) { SCR.sector = e.target.value; SCR.limit = 100; draw(); });
      $("#smin").addEventListener("input", function (e) { SCR.min = e.target.value; draw(); });
      $("#scap").addEventListener("change", function (e) { SCR.cap = +e.target.value; draw(); });
      $("#sw").addEventListener("click", function (e) { SCR.watch = !SCR.watch; e.currentTarget.setAttribute("aria-pressed", String(SCR.watch)); draw(); });
      $$("[data-g]", out).forEach(function (b) { b.addEventListener("click", function () { var g = b.getAttribute("data-g"); SCR.grades[g] = !SCR.grades[g]; b.setAttribute("aria-pressed", String(!!SCR.grades[g])); draw(); }); });
      $("#stab").addEventListener("click", function (e) {
        var th = e.target.closest("th[data-col]");
        if (th) { var c = +th.getAttribute("data-col"); SCR.dir = SCR.col === c ? -SCR.dir : (cols[c].left ? 1 : -1); SCR.col = c; draw(); return; }
        var tr = e.target.closest("tr[data-t]"); if (tr) go(tr.getAttribute("data-t"));
      });
      $("#scsv").addEventListener("click", function () {
        var lines = [["Ticker", "Company", "Industry", "Score", "Grade"].concat(PILLARS, ["Price", "Market cap", "1Y return"]).join(",")].concat(shown.map(function (r) {
          return [r.t, '"' + r.name.replace(/"/g, '""') + '"', '"' + r.sector + '"', r.s, r.g].concat(r.p.map(function (v) { return v == null ? "" : v; }), [r.price, r.mcap, r.ret == null ? "" : r.ret]).join(",");
        }));
        var a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([lines.join("\n")], {type: "text/csv"}));
        a.download = "stock-scorecard-screener-" + d.date + ".csv"; document.body.appendChild(a); a.click(); a.remove();
      });
      draw();
    });
  }

  // ---------------------------------------------------------------- watchlist
  var WST = {col: 7, dir: -1};
  function watchPage(my) {
    document.title = "Watchlist | Stock Scorecard";
    var wl = watchlist();
    out.innerHTML = '<div class="thead"><div><div class="who"><span class="tk">WATCHLIST</span><h2>Your stocks, live scores</h2></div><div class="meta"><span>Kept in this browser only</span>' +
      "<span>Prices are the latest close, delayed</span></div></div>" +
      '<form class="addw search" id="addw" autocomplete="off"><div class="box"><span class="pr">+</span><input id="wq" type="text" autocapitalize="characters" spellcheck="false" placeholder="Add a ticker" aria-label="Add a ticker to your watchlist" aria-autocomplete="list" aria-controls="wsugg" aria-expanded="false"><button type="submit">Add</button></div><ul id="wsugg" class="sugg" role="listbox" hidden></ul></form></div>' +
      '<div class="card" id="wcard"></div>';
    var add = function (t) { t = norm(t); if (!t) return; if (!watching(t)) toggleWatch(t); $("#wq").value = ""; watchPage(seq); };
    var sug = suggester($("#wq"), $("#wsugg"), function (v) { return v; }, add);
    $("#addw").addEventListener("submit", function (e) { e.preventDefault(); var v = $("#wq").value.trim(); if (TICKERS && !/^[A-Za-z0-9.\-]{1,6}$/.test(v) && sug.best()) v = sug.best(); sug.hide(); add(v); });
    VIEW = {kind: "watchlist"};
    if (!wl.length) {
      $("#wcard").innerHTML = '<div class="wl-empty"><p style="color:var(--ink);font-size:15px">Your watchlist is empty.</p><p>Add tickers above, star them in the <a href="/screener" data-nav-link="screener">screener</a>, or press ☆ Watch on any company page.</p>' +
        '<p style="margin-top:14px"><button type="button" class="btn" id="wdemo">Start with AAPL, MSFT, NVDA, KO and JPM</button></p></div>';
      $("#wdemo").addEventListener("click", function () { keep(WKEY, ["AAPL", "MSFT", "NVDA", "KO", "JPM"]); countWatch(); watchPage(seq); });
      return;
    }
    var data = {}, err = {};
    var cols = [{h: "", key: null}, {h: "Ticker", key: function (t) { return t; }, left: 1}, {h: "Company", key: function (t) { return data[t] && data[t].name; }, left: 1},
      {h: "Price", key: function (t) { return data[t] && data[t].price && data[t].price.price; }}, {h: "1D", key: function (t) { return data[t] && data[t].price && data[t].price.change_1d; }},
      {h: "1Y", key: function (t) { return data[t] && data[t].price && data[t].price.return_1y; }}, {h: "3 months", key: null},
      {h: "Score", key: function (t) { return data[t] && data[t].score.overall; }}, {h: "Grade", key: function (t) { return data[t] && data[t].score.overall; }}]
      .concat(PILLARS.map(function (n, k) { return {h: PSHORT[k], title: n, key: function (t) { var p = data[t] && data[t].score.pillars.filter(function (x) { return x.name === n; })[0]; return p && p.score; }}; }));
    function mini(hist) {
      if (!hist || hist.length < 10) return "";
      var v = hist.slice(-64).map(function (x) { return x[1]; }), lo = Math.min.apply(null, v), hi = Math.max.apply(null, v), up = v[v.length - 1] >= v[0];
      return '<svg class="spk" viewBox="0 0 90 24" preserveAspectRatio="none"><path d="M' + v.map(function (x, i) { return (i * 90 / (v.length - 1)).toFixed(1) + "," + (22 - (x - lo) / (hi - lo || 1) * 20).toFixed(1); }).join(" L") +
        '" fill="none" stroke="' + (up ? C.green : C.red) + '" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg>';
    }
    function draw() {
      var ts = sortRows(watchlist(), cols[WST.col].key, WST.dir);
      $("#wcard").innerHTML = '<div class="scroll"><table class="dtable" id="wtab"><thead>' + headers(cols, WST) + "</thead><tbody>" + ts.map(function (t) {
        var r = data[t];
        if (!r) return '<tr data-t="' + esc(t) + '"><td>' + starBtn(t) + '</td><td class="t" style="text-align:left">' + esc(t) + '</td><td class="nm" colspan="' + (cols.length - 2) + '" style="text-align:left">' +
          (err[t] ? esc(err[t]) : '<span class="spin" style="display:inline-block;width:12px;height:12px;vertical-align:-2px;margin-right:8px"></span>Scoring…') + "</td></tr>";
        var px = r.price || {}, pm = {};
        r.score.pillars.forEach(function (p) { pm[p.name] = p.score; });
        return '<tr data-t="' + esc(t) + '" title="' + esc(r.score.summary || "") + '"><td>' + starBtn(t) + '</td><td class="t" style="text-align:left">' + esc(t) + '</td><td class="nm" style="text-align:left">' + esc(r.name) + "</td>" +
          "<td>" + esc(cash(px.price, px.currency)) + '</td><td class="' + updn(px.change_1d) + '">' + esc(spct(px.change_1d, 2)) + '</td><td class="' + updn(px.return_1y) + '">' + esc(spct(px.return_1y)) + "</td>" +
          "<td>" + mini(r.history) + "</td><td>" + scell(r.score.overall) + "</td><td>" + gcell(r.score.grade) + "</td>" + PILLARS.map(function (n) { return "<td>" + heat(pm[n]) + "</td>"; }).join("") + "</tr>";
      }).join("") + "</tbody></table></div>";
    }
    $("#wcard").addEventListener("click", function (e) {
      var th = e.target.closest("th[data-col]");
      if (th) { var c = +th.getAttribute("data-col"); WST.dir = WST.col === c ? -WST.dir : (cols[c].left ? 1 : -1); WST.col = c; draw(); return; }
      var tr = e.target.closest("tr[data-t]"); if (tr) go(tr.getAttribute("data-t"));
    });
    draw();
    var queue = wl.slice(), running = 0;
    function next() {
      if (my !== seq) return;
      while (running < 3 && queue.length) {
        var t = queue.shift(); running++;
        (function (t) {
          fetchScore(t).then(function (r) { data[t] = r; }, function (e) { err[t] = e.message; }).then(function () { running--; if (my === seq) { draw(); next(); } });
        })(t);
      }
    }
    next();
  }

  // ---------------------------------------------------------------- back-test
  function evidence(t) {
    if (t == null) return "not enough data to say";
    var a = Math.abs(t);
    return a >= 3 ? "strong evidence" : a >= 2 ? "statistically meaningful" : a >= 1 ? "weak evidence, could be chance" : "no reliable evidence";
  }
  function backtestPage(my) {
    document.title = "Back-test | Stock Scorecard";
    out.innerHTML = '<div class="thead"><div><div class="who"><span class="tk">BACK-TEST</span><h2>Has a high score meant better returns?</h2></div><div class="meta" id="bmeta"><span>Loading…</span></div></div></div>' +
      '<div id="bbody"><div class="card"><div class="loading"><span class="spin"></span>Loading the results…</div></div></div>';
    file("/data/backtest.json").then(function (b) {
      if (my !== seq) return;
      if (!b || !b.quintiles) { $("#bbody").innerHTML = '<div class="card"><div class="error"><b>No results yet</b>The back-test runs every Saturday on GitHub Actions. Check back soon.</div></div>'; return; }
      var q = b.quintiles, q5 = q[4], q1 = q[0], ic = b.ic, ls = b.long_short, bench = b.benchmark;
      var spread = q5.cagr != null && q1.cagr != null ? q5.cagr - q1.cagr : null;
      $("#bmeta").innerHTML = "<span>" + esc(date(b.first)) + " → " + esc(date(b.last)) + "</span><span>" + b.tested_dates + " quarterly test dates</span><span>" + Math.round(b.scored_per_date) +
        " companies a date</span><span>Rebuilt " + esc(date(b.generated.slice(0, 10))) + "</span>";
      var h = '<div class="card"><div class="bd"><p class="verdict">Bought every quarter and held for three months, the fifth of large companies with the <b>highest scores</b> returned <b>' + esc(spct(q5.cagr)) +
        " a year</b>, against " + esc(spct(q1.cagr)) + " for the lowest-scored fifth" + (bench ? " and " + esc(spct(bench.cagr)) + " for the S&P 500" : "") + ". The gap between the top and bottom fifths was positive in " +
        esc(pct(ls.positive, 0)) + " of quarters (t = " + (ls.t == null ? "n/a" : ls.t.toFixed(2)) + "): " + esc(evidence(ls.t)) + ".</p></div>" +
        '<div class="kgrid"><div><div class="l">Top vs bottom fifth</div><div class="v ' + updn(spread) + '">' + esc(spread == null ? "n/a" : (spread >= 0 ? "+" : "−") + Math.abs(spread * 100).toFixed(1) + " pts") + '</div><div class="s">a year, compound</div></div>' +
        '<div><div class="l">Rank correlation (IC)</div><div class="v">' + (ic.mean_3m == null ? "n/a" : ic.mean_3m.toFixed(3)) + '</div><div class="s">score vs next 3 months, t = ' + (ic.t_3m == null ? "n/a" : ic.t_3m.toFixed(2)) + "</div></div>" +
        '<div><div class="l">Quarters IC above zero</div><div class="v">' + esc(pct(ic.positive_3m, 0)) + '</div><div class="s">12-month IC ' + (ic.mean_12m == null ? "n/a" : ic.mean_12m.toFixed(3)) + "</div></div>" +
        '<div><div class="l">Coverage</div><div class="v">' + esc(pct(b.coverage, 0)) + '</div><div class="s">of each date’s top ' + b.top.toLocaleString("en-GB") + " still trade and are scored</div></div></div></div>";
      h += '<div class="card"><div class="hd"><div><h2>Growth of $1, by score fifth</h2><p class="sub">Equal weight, rebought each quarter end, total return before costs and taxes</p></div>' +
        '<div class="seg" role="group" aria-label="Scale"><button type="button" data-scale="1" aria-pressed="true">Log</button><button type="button" data-scale="0" aria-pressed="false">Linear</button></div></div>' +
        '<div class="lwbox" id="bchart"></div><div class="legend" id="blegend" style="padding:8px 0 10px"></div></div>';
      h += '<div class="bt2"><div class="card"><div class="hd"><h2>By score fifth</h2><span class="sub">Q5 = highest scores</span></div><div class="scroll"><table><tr><th>Fifth</th><th>Avg 3 months</th><th>A year</th><th>Volatility</th><th>Return / risk</th><th>Worst fall</th></tr>' +
        q.slice().reverse().map(function (x) {
          return "<tr><td>Q" + x.q + (x.q === 5 ? " · top" : x.q === 1 ? " · bottom" : "") + '</td><td class="' + updn(x.return_3m) + '">' + esc(spct(x.return_3m, 2)) + '</td><td class="' + updn(x.cagr) + '">' + esc(spct(x.cagr)) + "</td><td>" + esc(pct(x.vol)) +
            "</td><td>" + (x.sharpe == null ? "–" : x.sharpe.toFixed(2)) + '</td><td class="dn">' + esc(spct(x.max_drawdown)) + "</td></tr>";
        }).join("") + (b.universe ? '<tr><td style="color:var(--muted2)">All</td><td></td><td class="' + updn(b.universe.cagr) + '">' + esc(spct(b.universe.cagr)) + "</td><td>" + esc(pct(b.universe.vol)) + "</td><td>" + (b.universe.sharpe == null ? "–" : b.universe.sharpe.toFixed(2)) + '</td><td class="dn">' + esc(spct(b.universe.max_drawdown)) + "</td></tr>" : "") +
        (bench ? '<tr><td style="color:var(--muted2)">S&amp;P 500 (SPY)</td><td></td><td class="' + updn(bench.cagr) + '">' + esc(spct(bench.cagr)) + "</td><td>" + esc(pct(bench.vol)) + "</td><td>" + (bench.sharpe == null ? "–" : bench.sharpe.toFixed(2)) + '</td><td class="dn">' + esc(spct(bench.max_drawdown)) + "</td></tr>" : "") +
        "</table></div></div>";
      h += '<div class="card"><div class="hd"><h2>By grade</h2><span class="sub">next 12 months, vs the average company on the same date</span></div><div class="scroll"><table><tr><th>Grade</th><th>Companies a date</th><th>Return</th><th>vs average</th><th>Beat the median</th><th>3 months vs avg</th></tr>' +
        b.grades.map(function (g) {
          return "<tr><td>" + gcell(g.grade) + "</td><td>" + (g.avg_count == null ? "–" : Math.round(g.avg_count)) + '</td><td class="' + updn(g.return_12m) + '">' + esc(spct(g.return_12m)) + '</td><td class="' + updn(g.excess_12m) + '">' + esc(spct(g.excess_12m)) +
            "</td><td>" + esc(pct(g.beat_median_12m, 0)) + '</td><td class="' + updn(g.excess_3m) + '">' + esc(spct(g.excess_3m, 2)) + "</td></tr>";
        }).join("") + "</table></div></div></div>";
      var maxIc = Math.max.apply(null, b.pillars.map(function (p) { return Math.abs(p.ic_3m || 0); }).concat([0.02]));
      h += '<div class="bt2"><div class="card"><div class="hd"><h2>Which pillars carried the signal</h2><span class="sub">rank correlation with the next 3 months</span></div><div class="bd">' + b.pillars.map(function (p) {
        var v = p.ic_3m || 0, w = Math.abs(v) / maxIc * 50;
        return '<div class="hbar" title="' + esc(p.name + ": t = " + (p.t == null ? "n/a" : p.t.toFixed(2)) + ", " + evidence(p.t)) + '"><span>' + esc(p.name) + '</span><div class="z"><i style="' + (v >= 0 ? "left:50%" : "right:50%") + ";width:" + w.toFixed(1) + "%;background:" + (v >= 0 ? C.green : C.red) + '"></i></div><b class="' + updn(v) + '">' +
          (p.ic_3m == null ? "n/a" : (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(3)) + "</b></div>";
      }).join("") + '<p class="sub" style="margin-top:10px">Above zero: companies scoring higher on that pillar tended to do better over the next quarter. Hover for how sure that is.</p></div></div>' +
        '<div class="card"><div class="hd"><h2>Rank correlation, quarter by quarter</h2><span class="sub">score vs next 3 months</span></div><div class="lwbox sm" id="icchart"></div></div></div>';
      h += '<div class="card"><div class="hd"><h2>How the test works, and its limits</h2></div><div class="bd prose">' +
        "<p><b>Point in time.</b> On each quarter end (the ends of February, May, August and November, when most companies have reported the quarter before), every company is scored with exactly the same engine as the live site, using only the figures it had filed with the SEC by that day and that day's share price. Later restatements are ignored, and share prices are put back into the share units the company used at the time, so splits don't distort market values.</p>" +
        "<p><b>No hindsight in the universe.</b> On each date the universe is the " + b.top.toLocaleString("en-GB") + " largest companies by public float in annual reports already published by then, not today's largest.</p>" +
        "<p><b>Returns</b> are total returns with dividends, from that day's close to the close three (or twelve) months later, equal weight, before trading costs and taxes. The rank correlation (IC) compares the order of the scores with the order of the returns on each date: 0 means no link, 0.05 is typical of a useful factor.</p>" +
        "<p><b>Limits.</b> Companies that were later taken over or went bust have no free price history and drop out (" + esc(pct(1 - b.coverage, 0)) + " of each date's universe, on average): this flatters the low scores more than the high ones, because failures cluster there. The thresholds were set by judgement before this test was run, and haven't been tuned to it. Industry codes are today's. Past results don't predict future returns, and none of this is investment advice.</p>" +
        '<p>The code is in <a href="https://github.com/thisisfed/stock-scorecard/blob/main/tools/backtest.py" target="_blank" rel="noopener">tools/backtest.py</a>, and the run is on GitHub Actions every Saturday.</p></div></div>';
      $("#bbody").innerHTML = h;
      out.classList.add("ready");
      VIEW = {kind: "backtest"};
      whenCharts(function () {
        if (my !== seq) return;
        var LW = window.LightweightCharts;
        var ch = LW.createChart($("#bchart"), lwOpts({rightPriceScale: {mode: 1}, timeScale: {rightOffset: 1}}));
        CHARTS.push(ch);
        var pal = {Q5: C.green, Q4: "#8fdcae", Q3: "#8a93a3", Q2: "#f3a79d", Q1: C.red, All: "#d0d5de", "S&P 500 (SPY)": C.blue};
        var lab = {Q5: "Q5 top fifth", Q4: "Q4", Q3: "Q3", Q2: "Q2", Q1: "Q1 bottom fifth", All: "All, equal weight", "S&P 500 (SPY)": "S&P 500 (SPY)"};
        Object.keys(pal).forEach(function (k) {
          if (!b.curves[k]) return;
          var s = ch.addLineSeries({color: pal[k], lineWidth: k === "Q5" || k === "Q1" ? 2 : 1, lineStyle: k === "All" ? 2 : 0, priceLineVisible: false, title: k.replace("S&P 500 (SPY)", "SPY")});
          s.setData(b.curves[k].map(function (x) { return {time: x[0], value: x[1]}; }));
        });
        $("#blegend").innerHTML = Object.keys(pal).filter(function (k) { return b.curves[k]; }).map(function (k) { return '<span><i style="background:' + pal[k] + '"></i>' + esc(lab[k]) + "</span>"; }).join("");
        ch.timeScale().fitContent();
        $$("[data-scale]", out).forEach(function (btn) { btn.addEventListener("click", function () {
          ch.applyOptions({rightPriceScale: {mode: +btn.getAttribute("data-scale")}});
          $$("[data-scale]", out).forEach(function (x) { x.setAttribute("aria-pressed", String(x === btn)); });
        }); });
        var ic2 = LW.createChart($("#icchart"), lwOpts({timeScale: {rightOffset: 1}}));
        CHARTS.push(ic2);
        var hs = ic2.addHistogramSeries({priceLineVisible: false, priceFormat: {type: "price", precision: 2, minMove: 0.01}});
        hs.setData(b.per_date.filter(function (x) { return x.ic3 != null; }).map(function (x) { return {time: x.d, value: x.ic3, color: x.ic3 >= 0 ? "rgba(47,210,122,.75)" : "rgba(255,93,93,.75)"}; }));
        ic2.timeScale().fitContent();
      });
    });
  }

  // ---------------------------------------------------------------- home
  function showRecent() {
    var el = $("#recent"), l = getRecent().slice(0, 10);
    if (!l.length) { el.hidden = true; el.innerHTML = ""; return; }
    el.innerHTML = '<div class="rh"><span>Your recent scores</span><button type="button" id="rclear">Clear</button></div><div class="strip">' + l.map(function (x) {
      return '<button type="button" class="rc" data-t="' + esc(x.t) + '"><span class="g ' + tone(x.s) + '">' + esc(x.g) + "</span><b>" + esc(x.t) + '</b><span class="sc">' + (+x.s).toFixed(1) + "</span><small>" + esc(x.n) + "</small></button>";
    }).join("") + "</div>";
    el.hidden = false;
    $$(".rc", el).forEach(function (b) { b.addEventListener("click", function () { go(b.getAttribute("data-t")); }); });
    $("#rclear").addEventListener("click", function () { try { localStorage.removeItem(RKEY); } catch (e) { /* fine */ } showRecent(); });
  }
  function homeExtras() {
    var my = seq, el = $("#homegrid");
    Promise.all([file("/data/screener.json"), file("/data/backtest.json")]).then(function (x) {
      if (my !== seq) return;
      var s = x[0], b = x[1], h = "";
      if (s && s.rows && s.rows.length) {
        var top = s.rows.filter(function (r) { return (r[7] || 0) >= 1e10; }).sort(function (a, c) { return c[3] - a[3]; }).slice(0, 10);
        h += '<div class="card"><div class="hd"><h2>Highest scores, companies over $10bn</h2><a class="btn" href="/screener" data-nav-link="screener">Screener →</a></div><table class="minitable">' + top.map(function (r) {
          return '<tr data-t="' + esc(r[0]) + '"><td class="t" style="color:var(--accent);font-weight:600">' + esc(r[0]) + '</td><td class="nmc" style="font-family:Inter,sans-serif;color:var(--muted2);text-align:left;max-width:240px;overflow:hidden;text-overflow:ellipsis">' + esc(r[1]) + "</td><td>" + scell(r[3]) + "</td><td>" + gcell(r[4]) +
            '</td><td class="' + updn(r[8]) + '">' + esc(spct(r[8])) + "</td></tr>";
        }).join("") + '</table><div class="chartnote"><span>Scored on ' + esc(date(s.date)) + " closing prices</span><span>Rebuilt every Saturday</span></div></div>";
      }
      if (b && b.quintiles) {
        var q5 = b.quintiles[4], q1 = b.quintiles[0];
        h += '<div class="card"><div class="hd"><h2>Back-test since ' + esc(b.first.slice(0, 4)) + '</h2><a class="btn" href="/backtest" data-nav-link="backtest">Details →</a></div><div class="teaser">' +
          '<div><div class="l">Top fifth</div><div class="v ' + updn(q5.cagr) + '">' + esc(spct(q5.cagr)) + '</div><div class="sub">a year</div></div><div><div class="l">Bottom fifth</div><div class="v ' + updn(q1.cagr) + '">' + esc(spct(q1.cagr)) +
          '</div><div class="sub">a year</div></div><div><div class="l">Rank correlation</div><div class="v">' + (b.ic.mean_3m == null ? "n/a" : b.ic.mean_3m.toFixed(3)) + '</div><div class="sub">t = ' + (b.ic.t_3m == null ? "n/a" : b.ic.t_3m.toFixed(2)) + "</div></div></div>" +
          '<div class="bd"><div class="chartbox" id="hchart2" style="min-height:0"></div></div></div>';
      }
      el.innerHTML = h;
      $$("tr[data-t]", el).forEach(function (tr) { tr.addEventListener("click", function () { go(tr.getAttribute("data-t")); }); });
      if (b && b.curves && $("#hchart2")) {
        var draw = function () {
          var box = $("#hchart2"); if (!box) return;
          var c5 = b.curves.Q5, c1 = b.curves.Q1, ca = b.curves.All;
          lineChart(box, {dates: c5.map(function (p) { return p[0]; }), height: 190, yearly: true, fmt: function (v, tip) { return tip ? "$" + v.toFixed(2) : "$" + v.toFixed(v < 10 ? 1 : 0); },
            series: [{label: "Top fifth", color: C.green, values: c5.map(function (p) { return p[1]; }), width: 2}, {label: "All", color: "#8a93a3", values: ca.map(function (p) { return p[1]; }), dash: true},
              {label: "Bottom fifth", color: C.red, values: c1.map(function (p) { return p[1]; }), width: 2}], aria: "Growth of one dollar, top and bottom fifths by score"});
        };
        draw();
        VIEW = {kind: "home", redraw: draw};
      }
    });
  }

  // ---------------------------------------------------------------- method block
  var RULES = null, METHOD = {sector: "other", model: "operating"};
  function loadMethod() { fetch("/api/rules").then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j) { RULES = j; drawMethod(); } }).catch(function () {}); }
  function setMethodSector(sector, model) { METHOD.sector = sector || "other"; METHOD.model = model || "operating"; if (RULES) drawMethod(); }
  function drawMethod() {
    var R = RULES, el = $("#methodBody"), model = METHOD.model, ps = R.models[model] || R.models.operating;
    var h = '<div class="mrow" style="margin-top:0"><h3>Six pillars, weighted</h3><div class="seg" role="group" aria-label="Scoring model">' +
      [["operating", "Most companies"], ["financial", "Banks and insurers"]].map(function (m) { return '<button type="button" data-model="' + m[0] + '" aria-pressed="' + (m[0] === model) + '">' + m[1] + "</button>"; }).join("") + "</div></div>";
    h += '<div class="wbar" style="margin-top:12px">' + ps.map(function (p) { return '<div style="flex:' + p.weight + ' 1 0" title="' + esc(p.name + ": " + p.weight + "% of the overall score") + '"><b>' + esc(p.name) + "</b><span>" + p.weight + "%</span></div>"; }).join("") + "</div>";
    h += '<div class="ptiles">' + ps.map(function (p) {
      return '<div class="ptile"><div class="h"><b>' + esc(p.name) + "</b><span>" + p.weight + "%</span></div><p>" + esc(p.question) + "</p><ul>" + p.measures.map(function (k) { return "<li>" + esc(R.measures[k].label) + "</li>"; }).join("") + "</ul></div>";
    }).join("") + "</div>";
    var gs = R.grades.slice().reverse();
    h += '<div class="mrow"><h3>Grades</h3></div><div class="gscale">' + gs.map(function (g, i) {
      var hiT = i + 1 < gs.length ? gs[i + 1].min : 10, t = tone((g.min + hiT) / 2);
      return '<div class="gcell ' + t + '" style="flex:' + (hiT - g.min) + ' 1 0" title="' + esc(g.verdict) + '"><b>' + esc(g.grade) + "</b><span>" + (i ? g.min + "+" : "below " + hiT) + "</span></div>";
    }).join("") + "</div>";
    h += '<details id="thr" style="margin-top:22px"' + (METHOD.open ? " open" : "") + '><summary>Exact 0- and 10-point values for every measure</summary>' +
      '<div class="mrow" style="margin-top:10px"><span class="sub">Thresholds depend on the industry.</span><label class="sub">Industry ' +
      '<select id="sect">' + R.sectors.map(function (s) { return '<option value="' + esc(s.key) + '"' + (s.key === METHOD.sector ? " selected" : "") + ">" + esc(s.label) + "</option>"; }).join("") +
      '</select></label></div><div class="card"><div class="scroll"><table class="thr"><tr><th>Measure</th><th>0 points</th><th class="g">10 points</th><th>Direction</th></tr>' +
      ps.map(function (p) {
        return '<tr class="grp"><td colspan="4">' + esc(p.name) + " · " + p.weight + "%</td></tr>" + p.measures.map(function (k) {
          var m = R.measures[k], t = R.thresholds[METHOD.sector][k];
          return "<tr><td>" + esc(m.label) + '<small class="dirm">' + (t[0] > t[1] ? "lower is better" : "higher is better") + "</small></td><td>" + esc(fmtRule(t[0], m.fmt)) + '</td><td class="g">' + esc(fmtRule(t[1], m.fmt)) + '</td><td class="dir">' +
            (t[0] > t[1] ? "lower is better" : "higher is better") + "</td></tr>";
        }).join("");
      }).join("") + "</table></div></div></details>";
    el.innerHTML = h;
    $$("[data-model]", el).forEach(function (b) { b.addEventListener("click", function () { METHOD.model = b.getAttribute("data-model"); drawMethod(); }); });
    $("#sect").addEventListener("change", function (e) { METHOD.sector = e.target.value; METHOD.open = true; drawMethod(); });
    $("#thr").addEventListener("toggle", function (e) { METHOD.open = e.target.open; });
  }

  // ---------------------------------------------------------------- start
  countWatch();
  route(true);
  var idle = window.requestIdleCallback || function (f) { setTimeout(f, 800); };
  idle(function () { loadMethod(); loadTickers(); });
})();
