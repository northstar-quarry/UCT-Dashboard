"""HARDENING THE DERIVE RULE BEFORE IT IS SWITCHED ON AGAIN (2026-12-18; BARS_DERIVE_FROM_BASE, bars_fetch).

BARS_DERIVE_FROM_BASE=1 ran 2026-12-17 22:51Z to 12-18 06:02Z; graded against Massive about 3% of its writes got worse
(`bars_derive_regrade`'s module doc). Three of the fixes, each with the fixture that shows the rule as it was:
  (c) a THIN regular-hours bucket keeps its stored bar (`thin_rth`: SLGL 09-14 / 09-15, ABLG 06-22 09:30 were thin
      stray prints): 3,000 shares and a stray high are left, 200,000 are rebuilt; a bucket its base lacks a row of is
      not inserted;
  (d) a half day's 13:00-16:00 ET is never planned (`halfday`), its 12:45 15m and 12:30 60m are;
  (e) every write of the rule is logged (old, new) BEFORE it is written to <DATA_DIR>/bars_derive_hook_log.jsonl, the
      backfill log's shape, and `bars_derive_backfill.undo(path)` puts the store back exactly; a full log (the cap)
      refuses the whole write.
A real bars.db (the `sq` fixture of tests/test_bars_derive_from_base.py); prices synthetic.
"""
import json
import os
from datetime import datetime

from api.services import bars_derive_backfill as bf, bars_fetch, bars_sqlite as bs
from tests.test_bars_derive_from_base import ENV, TFS, late_print, sq  # noqa: F401 -- fixture
from tests.test_bars_night_fill import D0, ET, env, stored, ts  # noqa: F401 -- fixture

FAR = int(datetime(2030, 1, 2, tzinfo=ET).timestamp())   # every bucket below is closed


def at(day, h, m):
    return int(datetime(*day, h, m, tzinfo=ET).timestamp())


def walk(day, h, m, n, p, v):
    """`n` quiet 5m bars from h:m ET at `p` (open = close = p, a 0.05 wick each side), `v` shares each."""
    t0 = at(day, h, m)
    return [{"t": t0 + i * 300, "o": p, "h": round(p + 0.05, 4), "l": round(p - 0.05, 4), "c": p, "v": v}
            for i in range(n)]


def seed(sym, five, fifteen=None):
    """The store with the switch off: the 5m, the vendor's 15m (`fifteen`, else made of the 5m), the 30m / 60m made of
    that 15m."""
    f15 = fifteen if fifteen is not None else bars_fetch._resample_derived("15", five)
    bs.put_bars(sym, "5", five)
    bs.put_bars(sym, "15", f15)
    for tf in ("30", "60"):
        bs.put_bars(sym, tf, bars_fetch._resample_derived(tf, f15))


def drop(sym, tf, t):
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts=?", (sym, tf, t))
    bs._conn().commit()


# ---- (c) a thin regular-hours bucket keeps its stored bar --------------------------------------------------------------

SL = (2026, 9, 14)                                     # SLGL's day (a Monday)


def stray(sym, v5):
    """`sym`'s 5m 09:30-11:30 ET of `v5` shares each, the 15m / 30m / 60m the vendor's (made of them), and then a stray
    high (58.00 over 50.05) in the 10:05 5m: the rule would carry it into the 10:00 15m. The 10:00 bucket's start."""
    clean = walk(SL, 9, 30, 24, 50.0, v5)
    seed(sym, clean)
    q = at(SL, 10, 0)
    bs.put_bars(sym, "5", [{**next(b for b in clean if b["t"] == q + 300), "h": 58.0}])
    return q


def test_a_thin_regular_hours_bucket_keeps_its_stored_bar(sq, monkeypatch):
    monkeypatch.delenv("BARS_DERIVE_RTH_THIN_VOL", raising=False)          # the default
    q = stray("SLGL", 1000)
    was = stored(bs, "SLGL", "15")[q]
    assert was == (50.0, 50.05, 49.95, 50.0, 3000)
    monkeypatch.setenv(ENV, "1")
    got = bars_fetch.rederive_span("SLGL", at(SL, 9, 30), at(SL, 11, 30))
    assert stored(bs, "SLGL", "15")[q] == was, "3,000 shares: the stray high is not carried up"
    assert got["counts"]["15"]["thin_rth"] == 1 and got["n"] == 0
    assert bars_fetch.derive_tally()["skipped"]["15"]["thin_rth"] == 1


def test_a_regular_hours_bucket_of_200k_shares_is_rebuilt(sq, monkeypatch):
    """The control: the same fixture with 200,000 shares is planned and written (the rule as before)."""
    monkeypatch.delenv("BARS_DERIVE_RTH_THIN_VOL", raising=False)
    q = stray("ABLG", 70_000)
    assert stored(bs, "ABLG", "15")[q][4] == 210_000
    monkeypatch.setenv(ENV, "1")
    got = bars_fetch.rederive_span("ABLG", at(SL, 9, 30), at(SL, 11, 30))
    assert stored(bs, "ABLG", "15")[q][1] == 58.0
    assert got["counts"]["15"]["thin_rth"] == 0 and got["written"]["15"] == 1


def test_a_regular_hours_bucket_its_base_lacks_a_row_of_is_not_inserted(sq, monkeypatch):
    monkeypatch.delenv("BARS_DERIVE_RTH_THIN_VOL", raising=False)
    clean = walk(SL, 9, 30, 24, 50.0, 70_000)
    seed("GAPS", clean)
    q = at(SL, 10, 0)
    drop("GAPS", "15", q)                              # a hole inside the 15m series: the rule inserts it
    lo, hi = at(SL, 9, 30), at(SL, 11, 30)
    changes, _c = bars_fetch.plan_rederive("GAPS", lo=lo, hi=hi, now=FAR)
    assert [t for t, old, _n in changes["15"]] == [q], "three 5m under it: inserted"
    drop("GAPS", "5", q + 600)                         # 10:10: two 5m of three, 140,000 shares (not thin by volume)
    changes, counts = bars_fetch.plan_rederive("GAPS", lo=lo, hi=hi, now=FAR)
    assert q not in [t for t, _o, _n in changes["15"]], "a 5m missing under it: not inserted from the other two"
    assert counts["15"]["thin_rth"] == 1


# ---- (d) a half day's afternoon -----------------------------------------------------------------------------------------

HALF, ORD = (2025, 11, 28), (2025, 11, 26)            # the day after Thanksgiving (13:00 close); an ordinary Wednesday


def afternoon(sym, day):
    """`sym`'s 5m 11:00-15:00 ET (100,000 shares each, never thin), and the vendor's 15m with a late print (+0.5 high)
    at 12:30, 12:45 and 13:00 that its 5m never had: the rule rebuilds each of them, and the 30m / 60m above."""
    clean = walk(day, 11, 0, 48, 20.0, 100_000)
    late = {at(day, 12, 30), at(day, 12, 45), at(day, 13, 0)}
    seed(sym, clean, [{**b, "h": round(b["h"] + 0.5, 4)} if b["t"] in late else b
                      for b in bars_fetch._resample_derived("15", clean)])
    return bars_fetch.plan_rederive(sym, lo=at(day, 11, 0), hi=at(day, 15, 0), now=FAR)


def planned(changes, tf):
    return {t for t, _o, _n in changes[tf]}


def test_a_half_days_1300_buckets_are_never_planned(sq, monkeypatch):
    monkeypatch.delenv("BARS_DERIVE_RTH_THIN_VOL", raising=False)
    changes, counts = afternoon("MRK", HALF)
    d = HALF
    assert at(d, 13, 0) not in planned(changes, "15"), "13:00-16:00 of a half day: rebuilt from trades, never derived"
    assert counts["15"]["halfday"] == 8, "13:00 to 14:45"
    assert {at(d, 12, 30), at(d, 12, 45)} <= planned(changes, "15"), "the session's last 15m is planned as before"
    assert at(d, 12, 30) in planned(changes, "60"), "the 12:30 60m ends at the 13:00 close: planned"
    assert at(d, 12, 30) in planned(changes, "30")
    assert counts["30"]["halfday"] >= 1 and counts["60"]["halfday"] >= 1


def test_an_ordinary_days_1300_bucket_is_planned(sq, monkeypatch):
    """The control: the same afternoon on a full day plans its 13:00 15m (the half-day skip names the half day)."""
    monkeypatch.delenv("BARS_DERIVE_RTH_THIN_VOL", raising=False)
    changes, counts = afternoon("MRK", ORD)
    assert {at(ORD, 12, 30), at(ORD, 12, 45), at(ORD, 13, 0)} <= planned(changes, "15")
    assert all(counts[tf]["halfday"] == 0 for tf in TFS)


# ---- (e) every write of the rule is logged first --------------------------------------------------------------------------

def held():
    return {tf: stored(bs, "AZO", tf) for tf in ("5", *TFS)}


def read_log():
    with open(bars_fetch.derive_hook_log_path(), encoding="utf-8") as f:
        return [json.loads(x) for x in f if x.strip()]


def test_every_write_of_the_rule_is_logged_and_undo_puts_the_store_back(sq, monkeypatch):
    late_print()                                       # 15m / 30m / 60m over their base at 11:00
    gone = ts(10, 0)
    drop("AZO", "15", gone)                            # a hole the rule inserts (logged with no `old`)
    lo, hi = ts(4, 0, D0), ts(20, 0)
    was = held()
    monkeypatch.setenv(ENV, "dry")
    assert bars_fetch.rederive_span("AZO", lo, hi)["n"] == 0
    assert not os.path.exists(bars_fetch.derive_hook_log_path()) and held() == was, "dry writes no line and no row"
    monkeypatch.setenv(ENV, "1")
    got = bars_fetch.rederive_span("AZO", lo, hi)
    now = held()
    changed = {(tf, t) for tf in TFS for t in set(was[tf]) | set(now[tf]) if was[tf].get(t) != now[tf].get(t)}
    assert ("15", gone) in changed and len(changed) >= 4 and got["n"] == len(changed)
    lines = read_log()
    assert {(x[1], x[2]) for x in lines} == changed, "every row written has its line"
    for sym, tf, t, old, new in lines:
        assert sym == "AZO"
        assert (tuple(old) if old is not None else None) == was[tf].get(t), (tf, t)
        assert tuple(new) == now[tf][t], (tf, t)
    assert bf.undo(bars_fetch.derive_hook_log_path()) == len(lines)
    assert held() == was, "undo: the store exactly as it was (the inserted row deleted)"
    assert not os.path.exists(bars_fetch.derive_hook_log_path()), "undone once"


def test_a_full_log_refuses_the_whole_write(sq, monkeypatch):
    late_print()
    was = held()
    monkeypatch.setenv("BARS_DERIVE_HOOK_LOG_MAX_MB", "0")
    monkeypatch.setenv(ENV, "1")
    assert bars_fetch.rederive_span("AZO", ts(4, 0, D0), ts(20, 0)) is None
    assert held() == was, "nothing written without its line"
    assert not os.path.exists(bars_fetch.derive_hook_log_path())
    assert bars_fetch.derive_tally()["log_full"] == 1
