"""⭐ THE MINUTE PATH IS THE ONE THE DAILY CANDLE WAS FOLDED FROM (owner 2026-12-07: intraday breadth history).

`tools/breadth_exch/path_capture.py` records, while the PINNED `session_ohlc` runs, the per-minute metric dicts the
engine returned. These tests run the real pinned `session_ohlc` / `aggregate_day` (tools/breadth_exch/pinned, overlaid
first on `api.services` in a fresh interpreter, exactly as `run_overlay.py` does on the runner) with a stand-in
engine whose per-minute answer is known, and prove:

  * the path has one value per regular-session minute (the calendar window: pre-market and the closing-auction
    minute are not in it), composites included (`net_new_high_low` is added by `aggregate_day`, not the engine)
  * each value is the engine's answer for that minute's carried-forward cross-section
  * the roll-up invariant: open = first, high/low = the path's extremes widened by the close, close = the close
  * a recording that does not match the buckets is discarded, never stored
  * the daily output is untouched by the capture (the same dict the unwrapped call returns)
"""
import json
import os
import subprocess
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools", "breadth_exch"))

import path_capture as pc  # noqa: E402

_SCRIPT = r'''
import json, sys, datetime as dt
from zoneinfo import ZoneInfo
sys.path.insert(0, ROOT)
import api.services
api.services.__path__.insert(0, ROOT + "/tools/breadth_exch/pinned")
sys.path.insert(0, ROOT + "/tools/breadth_exch")
import numpy as np
from api.services import breadth_wick_recon as wr, breadth_live as bl, breadth_calendar as bcal, breadth_session as bsess
import path_capture as pc
PATH_RULE = eval(PATH_RULE_EXPR)
assert wr.__file__.replace("\\", "/").endswith("tools/breadth_exch/pinned/breadth_wick_recon.py"), wr.__file__

def engine(levels, prices, vols=None):
    pv = dict(zip(levels["tickers"], levels["prev_close"]))
    adv = sum(1 for t, p in prices.items() if p > pv[t]); dec = sum(1 for t, p in prices.items() if p < pv[t])
    return {"advancing": adv, "declining": dec, "adv_decline": adv - dec, "universe_count": len(prices),
            "new_52w_highs": sum(1 for t, p in prices.items() if p > pv[t] * 1.02),
            "new_52w_lows": sum(1 for t, p in prices.items() if p < pv[t] * 0.98), "_private": 1}
bl.compute_metrics = engine

D = "2025-06-10"
ET = ZoneInfo("America/New_York")
tickers = ["T%02d" % i for i in range(60)]
prev = np.array([100.0] * 60)
def ts(h, m): return int(dt.datetime(2025, 6, 10, h, m, tzinfo=ET).timestamp())
minutes = [ts(9, 0), ts(9, 15)] + [ts(9, 30) + 60 * k for k in range(390)] + [ts(16, 0), ts(16, 5)]
def px(i, k): return 100.0 + ((i * 7 + k * 3) % 11 - 5) * 0.5 + (k % 50) * 0.01 * (1 if i % 2 else -1)
per = {t: [{"t": m, "o": px(i, k), "h": px(i, k), "l": px(i, k), "c": px(i, k), "v": 100} for k, m in enumerate(minutes)]
       for i, t in enumerate(tickers)}
levels = {"tickers": tickers, "prev_close": prev}
eod = {t: px(i, 999) for i, t in enumerate(tickers)}

plain = wr.session_ohlc(D, per, levels, 1, members=set(tickers), eod_prices=eod, path_rule=PATH_RULE, calendar_window=True)
got = []
cap = pc.Capture(wr, bl, bcal, bsess, lambda d, u, rec, out: got.append((u, rec))).install()
cap.note_universes(D, {"us": tickers, "nyse": tickers[:30]})
out = wr.session_ohlc(D, per, levels, 1, members=set(tickers), eod_prices=eod, path_rule=PATH_RULE, calendar_window=True)
cap.note_universes(D, {"us": tickers})
cap.note_universes("2025-06-11", {"us": tickers})
out2 = wr.session_ohlc(D, per, levels, 1, members=set(tickers), eod_prices=eod, path_rule=PATH_RULE, calendar_window=True)
cap.uninstall()
# an engine answer per minute, from the carried-forward cross-section at that minute
want = [engine(levels, {t: px(i, k) for i, t in enumerate(tickers)})["adv_decline"] for k in range(2, 392)]
print(json.dumps({"same_out": json.dumps(plain, sort_keys=True, default=str) == json.dumps(out, sort_keys=True, default=str),
                  "engine_restored": bl.compute_metrics is engine, "unwrapped": wr.session_ohlc.__name__ == "session_ohlc",
                  "records": [[u, r] for u, r in got], "out": {k: v for k, v in out.items() if not k.startswith("_")},
                  "want_ad": want, "stats": cap.stats}))
'''


def _run(path_rule: str) -> dict:
    code = "ROOT = %r\nPATH_RULE_EXPR = %r\n" % (ROOT, path_rule) + _SCRIPT
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=ROOT, timeout=300)
    assert r.returncode == 0, r.stderr[-3000:]
    return json.loads(r.stdout.strip().splitlines()[-1])


def test_the_path_is_every_session_minute_and_rolls_up_to_the_daily_candle():
    res = _run("None")
    assert res["same_out"] and res["engine_restored"] and res["unwrapped"]
    recs = res["records"]
    assert [u for u, _ in recs] == ["us"]            # nyse's population differs; the second call had no universes
    assert res["stats"]["captured"] == 1 and res["stats"]["unattributed"] == 1
    rec = recs[0][1]
    assert len(rec["t"]) == 390 and rec["t"][1] - rec["t"][0] == 60
    assert "_private" not in rec["series"]
    assert rec["series"]["adv_decline"] == [float(x) for x in res["want_ad"]]
    assert "net_new_high_low" in rec["series"]        # the composite aggregate_day adds in place
    for m, q in rec["quality"].items():
        o = res["out"][m]
        if q == "ok":
            assert pc.rollup(rec["series"][m], rec["close"][m]) == (o["o"], o["h"], o["l"], o["c"])
        else:
            assert q.startswith("rejected:") and o["source"] != "intraday_recon"
    assert any(q == "ok" for q in rec["quality"].values())
    assert min(rec["series"]["adv_decline"]) < 0 < max(rec["series"]["adv_decline"])


def test_the_runner_rule_still_captures():
    res = _run("wr.PATH_RULE")
    assert res["same_out"] and res["stats"]["captured"] == 1 and res["stats"]["misaligned"] == 0


def test_a_misaligned_recording_is_never_stored():
    out = {"adv_decline": {"o": 1, "h": 2, "l": 0, "c": 1, "source": "intraday_recon"}}
    assert pc.build_record("2025-06-10", [1, 2, 3], [{}, {"adv_decline": 1}, {"adv_decline": 2}], out) is None


def test_encode_round_trips_and_keeps_signed_values():
    rec = {"date": "2025-06-10", "t": [1000, 1060, 1120],
           "series": {"adv_decline": [-120.0, None, 35.5]}, "close": {"adv_decline": -40.0},
           "quality": {"adv_decline": "ok"}}
    assert pc.decode(pc.encode(rec)) == rec


def test_rollup_is_aggregate_days_fold():
    assert pc.rollup([5.0, None, -3.0, 2.0], 7.0) == (5.0, 7.0, -3.0, 7.0)
    assert pc.rollup([None], 1.0) is None
