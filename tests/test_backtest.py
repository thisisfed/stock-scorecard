"""The back-test's point-in-time logic, with made-up data and no network: python3 tests/test_backtest.py"""
import contextlib
import copy
import io
import os
import runpy
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "tools"))
with contextlib.redirect_stdout(io.StringIO()):
    g = runpy.run_path(os.path.join(HERE, "test_engine.py"))
cf = copy.deepcopy(g["cf"])
import backtest as B  # noqa: E402
E = B.E

# --- quarter-end test dates
d = B.test_dates("2014-06-15", start="2013-05-31")
assert d == ["2013-05-31", "2013-08-31", "2013-11-30", "2014-02-28", "2014-05-31"], d
assert B.test_dates("2016-03-01", start="2016-02-01") == ["2016-02-29"]
assert B.float_year("2020-03-31") == 2018 and B.float_year("2020-05-31") == 2019
print("test dates and float years OK")

# --- point in time: a figure filed later is invisible earlier, and a restatement only counts from its filing date
s = B.slim(cf)
assert "us-gaap" in s["facts"] and "GrossProfit" in s["facts"]["us-gaap"]
pit = B.PointInTime(s)
early = pit.asof("2024-12-31")
ends = [it["end"] for it in early["facts"]["us-gaap"]["RevenueFromContractWithCustomerExcludingAssessedTax"]["units"]["USD"]]
assert max(ends) <= "2024-12-31" and "2024-09-30" in ends
assert "2025-03-31" not in ends
rest = copy.deepcopy(cf)
rest["facts"]["us-gaap"]["OperatingIncomeLoss"]["units"]["USD"].append(
    {"start": "2024-07-01", "end": "2024-09-30", "val": -999.0, "form": "10-Q", "filed": "2025-11-01", "accn": "r"})
pr = B.PointInTime(B.slim(rest))
old = E.series(pr.asof("2025-06-30"), ["OperatingIncomeLoss"], "USD")[0][("2024-07-01", "2024-09-30")]
new = E.series(pr.asof("2025-12-31"), ["OperatingIncomeLoss"], "USD")[0][("2024-07-01", "2024-09-30")]
assert old > 0 and new == -999.0, (old, new)
print("point-in-time cuts and restatements OK")

# --- prices: a 4-for-1 split in 2026; on a date before it, the price goes back into old share units
dates = []
day = E._date("2024-01-02")
while day.isoformat() <= "2026-12-31":
    if day.weekday() < 5:
        dates.append(day.isoformat())
    day += B.dt.timedelta(days=1)
close = [10.0 * (1 + 0.0005) ** i for i in range(len(dates))]   # split-adjusted, as Yahoo gives it
adj = [c * (1 + 0.0001) ** i for i, c in enumerate(close)]       # with dividends reinvested
h = {"dates": dates, "close": close, "adj": adj, "splits": [("2026-06-15", 4.0)], "currency": "USD"}
pb = B.price_block(h, "2026-05-29", "2026-03-31")
i = dates.index("2026-05-29")
assert abs(pb["price"] - close[i] * 4) < 1e-9 and abs(pb["ma200"] / pb["price"] - sum(close[i - 199:i + 1]) / 200 / close[i]) < 1e-12
pa = B.price_block(h, "2026-08-31", "2026-06-30")
assert abs(pa["price"] - close[dates.index("2026-08-31")]) < 1e-9      # after the split, statements already in new units
assert B.price_block(h, "2023-06-30", "2023-03-31") is None
f3 = B.forward(h, "2025-05-30", 91)
assert f3 is not None and abs(f3 - (adj[B.at_or_before(dates, "2025-08-29")] / adj[dates.index("2025-05-30")] - 1)) < 1e-12
assert B.forward(h, "2026-12-15", 91) is None
print("split undoing, forward total returns OK")

# --- statistics
assert B.ranks([3, 1, 2, 2]) == [4.0, 1.0, 2.5, 2.5]
assert abs(B.spearman(list(range(20)), [x * x for x in range(20)]) - 1) < 1e-12
assert abs(B.spearman(list(range(20)), [-x for x in range(20)]) + 1) < 1e-12
cs = B.curve_stats([["2020-01-01", 1.0], ["2021-01-01", 1.1], ["2022-01-01", 0.99], ["2023-01-01", 1.21]], per_year=1)
assert abs(cs["max_drawdown"] - (0.99 / 1.1 - 1)) < 1e-12 and abs(cs["total"] - 0.21) < 1e-12

# a world where the score works: higher scores earn more, so Q5 beats Q1 and the rank correlation is positive
import random  # noqa: E402
rnd = random.Random(4)
tdates = B.test_dates("2016-12-31", start="2013-05-31")
rows = []
for dd in tdates:
    for k in range(200):
        sc = rnd.uniform(1, 9)
        gr = next(x for t, x in ((8, "A"), (6.5, "B"), (5, "C"), (3.5, "D"), (0, "F")) if sc >= t)
        f3 = 0.01 * (sc - 5) + rnd.gauss(0, 0.05)
        rows.append({"d": dd, "s": sc, "g": gr, "p": [sc, None, rnd.uniform(0, 10), sc, sc, sc], "f3": f3,
                     "f12": 4 * f3 + rnd.gauss(0, 0.05)})
res = B.analyse(rows, tdates, {dd: 0.02 for dd in tdates})
q = res["quintiles"]
assert q[4]["return_3m"] > q[2]["return_3m"] > q[0]["return_3m"] and res["ic"]["mean_3m"] > 0.3 and res["long_short"]["t"] > 5
gr = {x["grade"]: x for x in res["grades"]}
assert gr["A"]["excess_12m"] > 0 > gr["F"]["excess_12m"] and gr["A"]["beat_median_12m"] > 0.6
pil = {p["name"]: p for p in res["pillars"]}
assert pil["Growth"]["ic_3m"] > 0.3 and abs(pil["Balance sheet"]["ic_3m"]) < 0.1 and pil["Profitability"]["ic_3m"] is None
assert len(res["curves"]["Q5"]) == len(res["per_date"]) + 1 and "S&P 500 (SPY)" in res["curves"]
print("grades, quintiles, rank correlation and pillars OK")

# --- one whole company through the worker, from a cache on disk
with tempfile.TemporaryDirectory() as tmp:
    B.save(tmp, "facts", 1, B.slim(cf))
    B.save(tmp, "sub", 1, {"sic": "7372", "sicDescription": "x", "filings": {"recent": {"form": ["10-K", "10-Q"]}}})
    B.save(tmp, "px", "TEST", h)
    days = ["2024-11-30", "2025-02-28", "2025-05-31", "2025-08-31", "2025-11-30", "2026-02-28", "2026-05-31", "2026-08-31"]
    t, rs, err = B.score_company((tmp, 1, "TEST", "Test Co", "Nasdaq", days, "2026-08-31"))
    assert err is None and rs, err
    got = {r["d"]: r for r in rs}
    # the test company's statements are filed on their period end, so every date has a score
    assert set(got) == set(days) - {"2024-11-30"} or set(got) == set(days), sorted(got)
    assert got["2026-05-31"]["end"] == "2026-03-31" and got["2026-08-31"]["end"] == "2026-06-30"
    assert got["2026-08-31"]["f3"] is not None and got["2026-08-31"]["f12"] is None
    assert all(0 <= r["s"] <= 10 and r["g"] in "ABCDF" for r in rs)
    m26 = got["2026-05-31"]["mcap"]
    assert abs(m26 - got["2026-05-31"]["price"] * 99e6) / m26 < 0.02, m26   # pre-split price x pre-split shares
print("whole company, point in time OK\nALL OK")
