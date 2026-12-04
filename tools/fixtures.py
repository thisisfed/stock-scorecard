"""Made-up results for previewing the page offline: python3 tools/fixtures.py, then python3 tools/dev_server.py
Writes out/DEMO.json, out/SHOP2.json and out/BANKX.json from the synthetic company in tests/test_engine.py."""
import contextlib
import datetime as dt
import io
import json
import math
import os
import random
import runpy

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
with contextlib.redirect_stdout(io.StringIO()):
    g = runpy.run_path(os.path.join(ROOT, "tests", "test_engine.py"))
E, cf = g["E"], g["cf"]


def history(seed, start, drift, vol):
    rnd, v, rows, d = random.Random(seed), start, [], dt.date(2024, 11, 4)
    while len(rows) < 505:
        d += dt.timedelta(days=1)
        if d.weekday() < 5:
            v *= math.exp(drift / 252 + vol / math.sqrt(252) * rnd.gauss(0, 1))
            rows.append([d.isoformat(), round(v, 4)])
    return rows


def px(hist, seed):
    rnd, rows, prev = random.Random(seed + 100), [], hist[0][1]
    for d, c in hist:
        o = prev * math.exp(rnd.gauss(0, 0.004))
        hi, lo = max(o, c) * (1 + abs(rnd.gauss(0, 0.008))), min(o, c) * (1 - abs(rnd.gauss(0, 0.008)))
        rows.append((d, o, hi, lo, c, int(rnd.uniform(2e6, 9e6))))
        prev = c
    return E.summarise_prices(rows, "USD", "Made-up data")


os.makedirs(os.path.join(ROOT, "out"), exist_ok=True)
for t, name, sic, h in (("DEMO", "Demo Software Inc.", "7372", history(1, 38, 0.35, 0.45)),
                        ("SHOP2", "Second Shop Corp.", "5331", history(7, 64, -0.25, 0.3)),
                        ("BANKX", "Bank Example Co", "6021", history(3, 50, 0.1, 0.25))):
    sub = {"sic": sic, "sicDescription": "made up", "filings": {"recent": {
        "form": ["10-Q", "10-Q", "10-K", "10-Q", "10-Q", "10-K"],
        "filingDate": ["2026-11-04", "2026-08-05", "2026-02-20", "2025-11-05", "2025-08-06", "2025-02-21"],
        "reportDate": ["2026-09-30", "2026-06-30", "2025-12-31", "2025-09-30", "2025-06-30", "2024-12-31"]}}}
    r = E.build(t, 1, name, "Nasdaq", sub, cf, px(h, len(t)), [])
    r["generated"] = dt.datetime.now(dt.timezone.utc).isoformat()
    json.dump(r, open(os.path.join(ROOT, "out", t + ".json"), "w"), default=str)
    print(t, r["score"]["overall"], r["score"]["grade"], "-", r["score"]["summary"])
