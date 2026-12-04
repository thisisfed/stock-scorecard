"""Back-test the score: would the companies it rated highly have done better afterwards?

  SEC_UA="Your Name you@example.com" python3 tools/backtest.py            # full run, writes data/
  python3 tools/backtest.py --max 40                                     # a quick run on the 40 largest companies

How it stays honest:
  * Point in time. On each test date a company is scored only from the filings it had published by then (the SEC's
    data records when every figure was filed), with the share price of that day. Later restatements are ignored.
  * The universe is picked in advance. On each date it is the 1,000 largest companies by public float, as reported
    in annual reports already published by then, not today's biggest companies.
  * Splits are undone. Past share prices are put back into the share units the company's filings used then, so past
    market values, valuation multiples and momentum are what an investor would have seen.
  * Returns are total returns (dividends reinvested) from the test date's close.

What it can't fix: companies that have since been taken over or gone bust have no free price history, so they drop
out. The share of each date's universe that could be scored is reported alongside the results.

Writes:
  data/backtest.json        results: grade and quintile returns, rank correlations, equity curves
  data/screener.json        today's scores for the current universe (the screener page)
  data/scores/<T>.json      each company's score on every test date (the score history chart)
"""
import argparse
import bisect
import datetime as dt
import gzip
import json
import math
import os
import random
import statistics as st
import sys
import threading
import time
import traceback
import urllib.error
from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor, as_completed

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, os.path.join(ROOT, "api"))
import _engine as E  # noqa: E402

START = "2013-05-31"
HISTORY_FROM = "2011-06-01"
FWD = {"3m": 91, "12m": 365}
LISTED = {"Nasdaq", "NYSE", "NYSE American", "NYSE Arca", "CBOE", "BATS"}
PILLAR_NAMES = ["Growth", "Profitability", "Balance sheet", "Dilution", "Valuation", "Momentum"]
GRADES = ["A", "B", "C", "D", "F"]
STALE_DAYS = 200          # skip a company whose latest statements are older than this on the test date
STALE_DAYS_FOREIGN = 520  # annual (20-F) filers

# ---------------------------------------------------------------- the facts the engine reads (everything else is dropped)
NEEDED = set(sum(E.FLOW_TAGS.values(), [])) | set(E.PRETAX_TAGS) | set(E.DEBT_ACTIVITY_TAGS) | \
    set(sum(E.INSTANT_TAGS.values(), [])) | {t for req, opt in E.DEBT_WAYS for t in req + opt} | \
    {"Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "Revenue", "Assets", "NetIncomeLoss", "ProfitLoss",
     "WeightedAverageNumberOfSharesOutstandingBasic", "WeightedAverageShares",
     "WeightedAverageNumberOfDilutedSharesOutstanding", "AdjustedWeightedAverageShares",
     "EarningsPerShareBasic", "BasicEarningsLossPerShare",
     "AntidilutiveSecuritiesExcludedFromComputationOfEarningsPerShareAmount", "EntityCommonStockSharesOutstanding"}


def slim(cf):
    """Only the tags the engine uses, each unit's facts sorted by filing date (for fast point-in-time cuts)."""
    out = {}
    for ns, tags in (cf.get("facts") or {}).items():
        if ns not in ("us-gaap", "ifrs-full", "dei"):
            continue
        for tag, node in tags.items():
            if tag not in NEEDED:
                continue
            units = {}
            for u, items in (node.get("units") or {}).items():
                keep = [{k: it[k] for k in ("start", "end", "val", "form", "filed", "accn") if k in it}
                        for it in items if E._ok_form(it.get("form")) and it.get("filed")]
                if keep:
                    keep.sort(key=lambda it: it["filed"])
                    units[u] = keep
            if units:
                out.setdefault(ns, {})[tag] = {"units": units}
    return {"facts": out}


class PointInTime:
    """Cuts a company's facts down to what had been filed by a given date."""
    def __init__(self, cf):
        self.cf = cf
        self.idx = {(ns, tag, u): [it["filed"] for it in items]
                    for ns, tags in cf["facts"].items() for tag, node in tags.items() for u, items in node["units"].items()}

    def asof(self, day):
        out = {}
        for ns, tags in self.cf["facts"].items():
            for tag, node in tags.items():
                units = {}
                for u, items in node["units"].items():
                    n = bisect.bisect_right(self.idx[(ns, tag, u)], day)
                    if n:
                        units[u] = items[:n]
                if units:
                    out.setdefault(ns, {})[tag] = {"units": units}
        return {"facts": out}


# ---------------------------------------------------------------- prices with splits and dividends
try:  # Yahoo turns away plain HTTP clients from data centres; yfinance connects like a browser. Only the weekly job needs it.
    import yfinance as yf
except ImportError:
    yf = None


def from_frame(df):
    """yfinance's table (auto_adjust off, actions on) in this file's format, or None if it holds no prices."""
    if df is None or len(df) == 0 or "Close" not in df:
        return None
    df = df[df["Close"].notna() & (df["Close"] > 0)]
    if len(df) == 0:
        return None
    dates = [d.strftime("%Y-%m-%d") for d in df.index]
    close = [float(x) for x in df["Close"]]
    adj = [float(x) if x == x and x > 0 else c for x, c in zip(df["Adj Close"] if "Adj Close" in df else df["Close"], close)]
    splits = []
    if "Stock Splits" in df:
        splits = [(d, float(r)) for d, r in zip(dates, df["Stock Splits"]) if r == r and r > 0 and r != 1]
    keep = [i for i in range(len(dates)) if i == 0 or dates[i] > dates[i - 1]]
    return {"dates": [dates[i] for i in keep], "close": [close[i] for i in keep], "adj": [adj[i] for i in keep],
            "splits": splits, "currency": "USD"}


def yf_batch(symbols, start=HISTORY_FROM):
    """{symbol: history} for many symbols in one request."""
    df = yf.download(symbols, start=start, auto_adjust=False, actions=True, group_by="ticker", threads=True,
                     progress=False, timeout=60)
    out = {}
    for s in symbols:
        try:
            h = from_frame(df[s] if getattr(df.columns, "nlevels", 1) > 1 else df)
        except Exception:  # noqa: BLE001
            h = None
        if h and len(h["dates"]) >= 30:
            out[s] = h
    return out


def yahoo_history(sym, start=HISTORY_FROM, tries=4):
    """{dates, close (split-adjusted), adj (dividends too), splits [(date, ratio)], currency}"""
    if yf is not None:
        for attempt in range(tries):
            h = yf_batch([sym], start).get(sym)
            if h:
                return h
            time.sleep(5 + attempt * 10)
        raise RuntimeError(f"{sym}: no prices from Yahoo")
    p1 = int(dt.datetime.fromisoformat(start).replace(tzinfo=dt.timezone.utc).timestamp())
    p2 = int(time.time()) + 86400
    last = None
    for attempt in range(4):
        host = ("query1", "query2")[attempt % 2]
        try:
            j = json.loads(E.get(f"https://{host}.finance.yahoo.com/v8/finance/chart/{sym}?period1={p1}&period2={p2}"
                                 "&interval=1d&events=div%7Csplit&includeAdjustedClose=true", timeout=30))
            r = j["chart"]["result"][0]
            q, a = r["indicators"]["quote"][0], (r["indicators"].get("adjclose") or [{}])[0].get("adjclose")
            dates, close, adj = [], [], []
            for i, t in enumerate(r.get("timestamp") or []):
                c = q["close"][i]
                ac = a[i] if a else c
                if c is None or ac is None or c <= 0:
                    continue
                d = dt.datetime.fromtimestamp(t, dt.timezone.utc).date().isoformat()
                if dates and d <= dates[-1]:
                    continue
                dates.append(d), close.append(float(c)), adj.append(float(ac))
            splits = []
            for s in ((r.get("events") or {}).get("splits") or {}).values():
                num, den = s.get("numerator"), s.get("denominator")
                if num and den and num > 0 and den > 0:
                    splits.append((dt.datetime.fromtimestamp(s["date"], dt.timezone.utc).date().isoformat(), num / den))
            return {"dates": dates, "close": close, "adj": adj, "splits": sorted(splits),
                    "currency": (r.get("meta") or {}).get("currency") or "USD"}
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 404:
                break
            time.sleep(2 + attempt * 4 + random.random())
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1 + attempt * 2)
    raise RuntimeError(f"{sym}: {str(last)[:80]}")


def at_or_before(dates, day):
    return bisect.bisect_right(dates, day) - 1


def price_block(h, day, end):
    """The engine's price input on `day`, in the share units of statements ending `end` (splits since then undone)."""
    i = at_or_before(h["dates"], day)
    if i < 0 or E.days(h["dates"][i], day) > 7:
        return None
    f = 1.0
    for sd, ratio in h["splits"]:
        if sd > end:
            f *= ratio
    closes = h["close"][max(0, i - 260):i + 1]
    yr = closes[-252:]
    return {"date": h["dates"][i], "price": closes[-1] * f, "high_52w": max(yr) * f, "low_52w": min(yr) * f,
            "return_1y": closes[-1] / closes[-253] - 1 if len(closes) >= 253 else None,
            "ma200": sum(closes[-200:]) / 200 * f if len(closes) >= 200 else None,
            "currency": h["currency"], "source": "Yahoo Finance", "close": closes[-1]}


def forward(h, day, days):
    """Total return from the close on `day` to the close `days` later, or None if that hasn't happened yet."""
    i = at_or_before(h["dates"], day)
    target = (E._date(day) + dt.timedelta(days=days)).isoformat()
    if i < 0 or target > h["dates"][-1]:
        return None
    j = at_or_before(h["dates"], target)
    if j <= i or E.days(h["dates"][j], target) > 7:
        return None
    return h["adj"][j] / h["adj"][i] - 1


# ---------------------------------------------------------------- dates and the universe
def month_end(y, m):
    return dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)


def test_dates(last_day, start=START):
    """The ends of Feb, May, Aug and Nov from `start`: by then most companies have filed the quarter before."""
    out, y, m = [], int(start[:4]), 2
    while True:
        d = month_end(y, m).isoformat()
        if d > last_day:
            return out
        if d >= start:
            out.append(d)
        m += 3
        if m > 12:
            m, y = m - 12, y + 1


def float_year(day):
    """Whose annual reports are out by `day`: public float measured mid-year Y is in annual reports filed by March Y+1."""
    d = E._date(day)
    return d.year - 1 if d.month >= 4 else d.year - 2


def public_float(year):
    """{cik: public float in USD} from the cover pages of annual reports for fiscal years around `year`."""
    best = {}
    for q in (1, 2, 3, 4):
        try:
            j = E.sec_json(f"https://data.sec.gov/api/xbrl/frames/dei/EntityPublicFloat/USD/CY{year}Q{q}I.json")
        except Exception as e:  # noqa: BLE001
            print(f"  float frame CY{year}Q{q}I: {str(e)[:60]}", flush=True)
            continue
        for row in j.get("data", []):
            if row.get("val") and row["val"] > 0:
                c = int(row["cik"])
                best[c] = max(best.get(c, 0), float(row["val"]))
        time.sleep(0.15)
    return best


# ---------------------------------------------------------------- downloading, politely
class Limiter:
    def __init__(self, per_second):
        self.gap, self.next, self.lock = 1.0 / per_second, 0.0, threading.Lock()

    def wait(self):
        with self.lock:
            now = time.time()
            t = max(now, self.next)
            self.next = t + self.gap
        time.sleep(max(0.0, t - now))


SEC_RATE, YAHOO_RATE = Limiter(8), Limiter(3)


def cache_path(cache, kind, key):
    return os.path.join(cache, kind, f"{key}.json.gz")


def load(cache, kind, key):
    p = cache_path(cache, kind, key)
    if os.path.exists(p):
        with gzip.open(p, "rt") as fh:
            return json.load(fh)
    return None


def save(cache, kind, key, obj):
    p = cache_path(cache, kind, key)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with gzip.open(p, "wt") as fh:
        json.dump(obj, fh, separators=(",", ":"))


def download(cache, cik, ticker):
    """Facts, profile and price history for one company, kept in the cache. Returns an error string or None."""
    try:
        if load(cache, "facts", cik) is None:
            SEC_RATE.wait()
            save(cache, "facts", cik, slim(E.sec_json(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json")))
        if load(cache, "sub", cik) is None:
            SEC_RATE.wait()
            s = E.sec_json(f"https://data.sec.gov/submissions/CIK{cik:010d}.json")
            forms = (s.get("filings") or {}).get("recent", {}).get("form") or []
            save(cache, "sub", cik, {"sic": s.get("sic"), "sicDescription": s.get("sicDescription"),
                                     "filings": {"recent": {"form": sorted(set(forms))}}})
        if load(cache, "px", ticker) is None:
            YAHOO_RATE.wait()
            save(cache, "px", ticker, yahoo_history(ticker, tries=1))
        return None
    except urllib.error.HTTPError as e:
        return f"HTTP {e.code}"
    except Exception as e:  # noqa: BLE001
        return str(e)[:80]


# ---------------------------------------------------------------- scoring one company on every date
def score_company(job):
    """All of one company's point-in-time scores. Runs in a worker process."""
    cache, cik, ticker, name, exchange, days, latest = job
    cf, sub, h = load(cache, "facts", cik), load(cache, "sub", cik), load(cache, "px", ticker)
    if not cf or not sub or not h or len(h["dates"]) < 30:
        return ticker, [], "no data"
    pit = PointInTime(cf)
    foreign = "20-F" in sub["filings"]["recent"]["form"] and "10-K" not in sub["filings"]["recent"]["form"]
    rows, errors = [], 0
    for day in days:
        c = pit.asof(day)
        rev = [it["end"] for ns in c["facts"].values() for tag in E.FLOW_TAGS["revenue"]
               for items in (ns.get(tag, {}).get("units") or {}).values() for it in items]
        if not rev:
            continue
        end = max(rev)
        if E.days(end, day) > (STALE_DAYS_FOREIGN if foreign else STALE_DAYS) and day != latest:
            continue
        if day == latest and E.days(end, day) > (520 if foreign else 400):
            continue
        px = price_block(h, day, end)
        if not px:
            continue
        try:
            r = E.build(ticker, cik, name, exchange, sub, c, px, [])
        except E.ScoreError:
            continue
        except Exception:  # noqa: BLE001
            errors += 1
            if errors <= 2:
                print(f"  BUG {ticker} {day}: {traceback.format_exc().strip().splitlines()[-1]}", flush=True)
            continue
        s = r["score"]
        pil = {p["name"]: p["score"] for p in s["pillars"]}
        rows.append({"d": day, "s": s["overall"], "g": s["grade"], "p": [pil.get(n) for n in PILLAR_NAMES],
                     "sector": r["sector"]["key"], "sector_label": r["sector"]["label"], "model": r["model"],
                     "mcap": r["facts"]["market_cap"], "price": px["price"], "c": px["close"], "ret1y": px["return_1y"],
                     "summary": s["summary"], "end": end,
                     "f3": forward(h, day, FWD["3m"]), "f12": forward(h, day, FWD["12m"])})
    return ticker, rows, None


# ---------------------------------------------------------------- statistics
def ranks(xs):
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    r = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        for k in range(i, j + 1):
            r[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return r


def spearman(a, b):
    if len(a) < 10:
        return None
    ra, rb = ranks(a), ranks(b)
    ma, mb = st.fmean(ra), st.fmean(rb)
    cov = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    va, vb = sum((x - ma) ** 2 for x in ra), sum((y - mb) ** 2 for y in rb)
    return cov / math.sqrt(va * vb) if va and vb else None


def tstat(xs):
    xs = [x for x in xs if x is not None]
    if len(xs) < 3:
        return None
    sd = st.stdev(xs)
    return st.fmean(xs) / (sd / math.sqrt(len(xs))) if sd else None


def curve_stats(curve, per_year=4):
    """CAGR, volatility, return per unit of risk and the worst fall, from a list of [date, value] points."""
    vals = [v for _, v in curve]
    rets = [b / a - 1 for a, b in zip(vals, vals[1:])]
    years = E.days(curve[0][0], curve[-1][0]) / 365.25
    if len(rets) < 2 or years <= 0:
        return {}
    cagr = vals[-1] ** (1 / years) - 1
    vol = st.stdev(rets) * math.sqrt(per_year)
    peak, mdd = vals[0], 0.0
    for v in vals:
        peak = max(peak, v)
        mdd = min(mdd, v / peak - 1)
    return {"cagr": cagr, "vol": vol, "sharpe": (st.fmean(rets) * per_year) / vol if vol else None, "max_drawdown": mdd,
            "total": vals[-1] - 1}


def analyse(rows, dates, bench):
    """Everything the back-test page shows, from all point-in-time scores."""
    by = {}
    for r in rows:
        by.setdefault(r["d"], []).append(r)
    tested = [d for d in dates if len([r for r in by.get(d, []) if r["f3"] is not None]) >= 25]
    grade = {g: {"x12": [], "x3": [], "r12": [], "hit": [], "n": []} for g in GRADES}
    quint = {q: [] for q in range(5)}
    universe, ls, ic3, ic12, per_date = [], [], [], [], []
    pillar_ic = {n: [] for n in PILLAR_NAMES}
    for d in tested:
        rs = [r for r in by[d] if r["f3"] is not None]
        m3 = st.fmean(r["f3"] for r in rs)
        r12 = [r for r in by[d] if r["f12"] is not None]
        m12 = st.fmean(r["f12"] for r in r12) if len(r12) >= 25 else None
        med12 = st.median(r["f12"] for r in r12) if m12 is not None else None
        for g in GRADES:
            gs3 = [r for r in rs if r["g"] == g]
            gs12 = [r for r in r12 if r["g"] == g]
            grade[g]["n"].append(len(gs3))
            if gs3:
                grade[g]["x3"].append(st.fmean(r["f3"] for r in gs3) - m3)
            if gs12 and m12 is not None:
                grade[g]["x12"].append(st.fmean(r["f12"] for r in gs12) - m12)
                grade[g]["r12"].append(st.fmean(r["f12"] for r in gs12))
                grade[g]["hit"].append(sum(r["f12"] > med12 for r in gs12) / len(gs12))
        srt = sorted(rs, key=lambda r: r["s"])
        qr = []
        for q in range(5):
            part = srt[len(srt) * q // 5: len(srt) * (q + 1) // 5]
            qr.append(st.fmean(r["f3"] for r in part))
            quint[q].append(qr[-1])
        universe.append(m3)
        ls.append(qr[4] - qr[0])
        ic3.append(spearman([r["s"] for r in rs], [r["f3"] for r in rs]))
        if len(r12) >= 25:
            ic12.append(spearman([r["s"] for r in r12], [r["f12"] for r in r12]))
        for k, n in enumerate(PILLAR_NAMES):
            ok = [r for r in rs if r["p"][k] is not None]
            pillar_ic[n].append(spearman([r["p"][k] for r in ok], [r["f3"] for r in ok]))
        per_date.append({"d": d, "n": len(by[d]), "ic3": ic3[-1], "q": [round(x, 4) for x in qr], "u": round(m3, 4),
                         "b": bench.get(d)})

    # equity curves: each portfolio bought on a test date and held to the next one
    def chain(rets):
        v, pts = 1.0, [[tested[0], 1.0]]
        for d, r in zip(tested[1:] + [None], rets):
            v *= 1 + r
            pts.append([d or (E._date(tested[-1]) + dt.timedelta(days=FWD["3m"])).isoformat(), round(v, 5)])
        return pts
    curves = {f"Q{q + 1}": chain(quint[q]) for q in range(5)}
    curves["All"] = chain(universe)
    if all(bench.get(d) is not None for d in tested):
        curves["S&P 500 (SPY)"] = chain([bench[d] for d in tested])

    mean = lambda xs: st.fmean([x for x in xs if x is not None]) if [x for x in xs if x is not None] else None
    pos = lambda xs: sum(x > 0 for x in xs if x is not None) / max(1, len([x for x in xs if x is not None]))
    return {
        "tested_dates": len(tested), "first": tested[0] if tested else None, "last": tested[-1] if tested else None,
        "grades": [{"grade": g, "avg_count": mean(grade[g]["n"]), "excess_12m": mean(grade[g]["x12"]),
                    "excess_3m": mean(grade[g]["x3"]), "return_12m": mean(grade[g]["r12"]),
                    "beat_median_12m": mean(grade[g]["hit"]), "dates_12m": len(grade[g]["x12"])} for g in GRADES],
        "quintiles": [{"q": q + 1, "return_3m": mean(quint[q]), **curve_stats(curves[f"Q{q + 1}"])} for q in range(5)],
        "universe": curve_stats(curves["All"]),
        "benchmark": curve_stats(curves["S&P 500 (SPY)"]) if "S&P 500 (SPY)" in curves else None,
        "long_short": {"mean_3m": mean(ls), "t": tstat(ls), "positive": pos(ls),
                       **curve_stats(chain(ls) if ls else [[tested[0], 1]])},
        "ic": {"mean_3m": mean(ic3), "t_3m": tstat(ic3), "positive_3m": pos(ic3), "mean_12m": mean(ic12)},
        "pillars": [{"name": n, "ic_3m": mean(pillar_ic[n]), "t": tstat(pillar_ic[n]), "positive": pos(pillar_ic[n])}
                    for n in PILLAR_NAMES],
        "curves": curves,
        "per_date": per_date,
    }


def rnd(x, n=4):
    if isinstance(x, float):
        return round(x, n) if math.isfinite(x) else None
    if isinstance(x, dict):
        return {k: rnd(v, n) for k, v in x.items()}
    if isinstance(x, list):
        return [rnd(v, n) for v in x]
    return x


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--top", type=int, default=1000, help="companies per date, by public float")
    ap.add_argument("--max", type=int, default=0, help="only the largest N companies overall (quick runs)")
    ap.add_argument("--cache", default=os.path.join(ROOT, ".cache", "backtest"))
    ap.add_argument("--out", default=os.path.join(ROOT, "data"))
    ap.add_argument("--workers", type=int, default=os.cpu_count() or 2)
    a = ap.parse_args()
    t0 = time.time()

    print("SPY for the benchmark and the calendar…", flush=True)
    spy = yahoo_history("SPY")
    latest = spy["dates"][-1]
    dates = test_dates(latest)
    days = dates + ([latest] if latest not in dates else [])
    print(f"  {len(dates)} test dates {dates[0]} … {dates[-1]}, latest prices {latest}", flush=True)

    print("Universe: public float by year…", flush=True)
    directory = E.directory()
    by_cik = {}
    for t, (cik, name, ex) in directory.items():
        if ex in LISTED and cik not in by_cik:
            by_cik[cik] = (t, name, ex)
    years = sorted({float_year(d) for d in days})
    floats = {y: public_float(y) for y in years}
    tops = {y: [c for c, _ in sorted(floats[y].items(), key=lambda kv: -kv[1])[:a.top]] for y in years}
    member = {}  # cik -> the dates it is in the universe
    coverage = {}
    for d in days:
        y = float_year(d)
        top = tops[y]
        coverage[d] = sum(c in by_cik for c in top) / max(1, len(top))
        for c in top:
            if c in by_cik:
                member.setdefault(c, []).append(d)
    ciks = sorted(member, key=lambda c: -max(floats[y].get(c, 0) for y in years))
    if a.max:
        ciks = ciks[:a.max]
    print(f"  {len(ciks)} companies still listed; {st.fmean(coverage.values()):.0%} of each date's top {a.top} on average",
          flush=True)

    print("Downloading facts, profiles and prices…", flush=True)
    failed = {}
    if yf is not None:  # prices in batches first: far fewer requests than one per company
        want = [by_cik[c][0] for c in ciks if load(a.cache, "px", by_cik[c][0]) is None]
        for k in range(0, len(want), 80):
            chunk = want[k:k + 80]
            for attempt in range(3):
                try:
                    got = yf_batch(chunk)
                    break
                except Exception as e:  # noqa: BLE001
                    print(f"  prices batch {k}: {str(e)[:80]}", flush=True)
                    got = {}
                    time.sleep(20 * (attempt + 1))
            for sym, h in got.items():
                save(a.cache, "px", sym, h)
            print(f"  prices {min(k + 80, len(want))}/{len(want)}: {len(got)}/{len(chunk)} {time.time() - t0:.0f}s", flush=True)
            time.sleep(2)
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = {pool.submit(download, a.cache, c, by_cik[c][0]): c for c in ciks}
        for k, f in enumerate(as_completed(futs), 1):
            err = f.result()
            if err:
                failed[futs[f]] = err
            if k % 100 == 0:
                print(f"  {k}/{len(ciks)} ({len(failed)} failed) {time.time() - t0:.0f}s", flush=True)
    if failed:
        print(f"  failed: {len(failed)}, e.g. " + "; ".join(f"{by_cik[c][0]} {e}" for c, e in list(failed.items())[:8]), flush=True)

    print("Scoring every company on every date…", flush=True)
    jobs = [(a.cache, c, *by_cik[c], member[c], latest) for c in ciks if c not in failed]
    rows, per_t = [], {}
    with ProcessPoolExecutor(max_workers=a.workers) as pool:
        for k, (t, rs, err) in enumerate(pool.map(score_company, jobs, chunksize=4), 1):
            for r in rs:
                r["t"] = t
            per_t[t] = rs
            rows += rs
            if k % 100 == 0:
                print(f"  {k}/{len(jobs)} companies, {len(rows)} scores, {time.time() - t0:.0f}s", flush=True)

    bench = {d: forward(spy, d, FWD["3m"]) for d in dates}
    hist_rows = [r for r in rows if r["d"] in dates]
    res = analyse(hist_rows, dates, bench)
    scored = {}
    for r in hist_rows:
        scored[r["d"]] = scored.get(r["d"], 0) + 1
    res.update({
        "generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "version": E.VERSION, "top": a.top, "companies": len(ciks), "scores": len(hist_rows),
        "coverage": st.fmean(coverage[d] for d in dates),
        "scored_per_date": st.fmean(scored.values()) if scored else 0,
        "latest_prices": latest, "test_dates": dates,
    })
    os.makedirs(os.path.join(a.out, "scores"), exist_ok=True)
    with open(os.path.join(a.out, "backtest.json"), "w") as fh:
        json.dump(rnd(res), fh, separators=(",", ":"))

    # the screener: everyone scored on the latest date
    now = sorted((r for r in rows if r["d"] == latest), key=lambda r: -(r["mcap"] or 0))
    names = {v[0]: (v[1], v[2]) for v in by_cik.values()}
    screener = {"date": latest, "generated": res["generated"], "pillars": PILLAR_NAMES,
                "cols": ["t", "name", "sector", "score", "grade", "pillars", "price", "mcap", "ret1y", "summary"],
                "rows": [[r["t"], names[r["t"]][0], r["sector_label"], r["s"], r["g"], r["p"], r["c"], r["mcap"],
                          r["ret1y"], r["summary"]] for r in now]}
    with open(os.path.join(a.out, "screener.json"), "w") as fh:
        json.dump(rnd(screener, 4), fh, separators=(",", ":"))

    # each company's score history
    keep = set()
    for t, rs in per_t.items():
        if not rs:
            continue
        keep.add(t)
        with open(os.path.join(a.out, "scores", f"{t}.json"), "w") as fh:
            json.dump(rnd({"t": t, "pillars": PILLAR_NAMES, "cols": ["d", "s", "g", "p", "price", "c", "f3", "f12"],
                           "rows": [[r["d"], r["s"], r["g"], r["p"], r["price"], r["c"], r["f3"], r["f12"]] for r in rs]}, 4),
                      fh, separators=(",", ":"))
    for fn in os.listdir(os.path.join(a.out, "scores")):
        if fn.endswith(".json") and fn[:-5] not in keep and not a.max:
            os.remove(os.path.join(a.out, "scores", fn))

    q = res["quintiles"]
    print("\n==== RESULTS ====")
    print(f"{res['scores']} scores, {res['tested_dates']} dates, {res['scored_per_date']:.0f} companies a date, "
          f"coverage {res['coverage']:.0%}, {time.time() - t0:.0f}s")
    for g in res["grades"]:
        print(f"  {g['grade']}  n≈{g['avg_count'] or 0:5.0f}  12m excess {100 * (g['excess_12m'] or 0):+6.2f}%  "
              f"3m excess {100 * (g['excess_3m'] or 0):+6.2f}%  beat median {100 * (g['beat_median_12m'] or 0):4.0f}%")
    for x in q:
        print(f"  Q{x['q']}  3m {100 * (x['return_3m'] or 0):+5.2f}%  CAGR {100 * (x.get('cagr') or 0):+5.1f}%  "
              f"maxDD {100 * (x.get('max_drawdown') or 0):5.1f}%")
    print(f"  IC 3m {res['ic']['mean_3m']}  t {res['ic']['t_3m']}  long-short t {res['long_short']['t']}")
    for p in res["pillars"]:
        print(f"  {p['name']:<14} IC {p['ic_3m']}  t {p['t']}")


if __name__ == "__main__":
    main()
