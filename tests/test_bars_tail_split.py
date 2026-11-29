"""The `/api/bars` answer in two halves (api/services/bars_tail_split.py, zero-network F, 2026-11-29).

THE PROPERTY THAT MATTERS: for any two instants t1 <= t2 on one series whose history does not change, the closed half
of the answer at t1 stitched to the tail half of the answer at t2 IS the answer at t2, field for field, including at
the exact instant a bar closes, across a session's close and overnight, on intraday and daily series. A stitch that
cannot prove that refuses (None), and a refusal is the old full read: never a short, stale or jumped chart.

The same cases are written to edge/bars-edge-router/__fixtures__/tail_split.json, which the Worker's JS copy is railed
against (tail_split.test.mjs); `test_the_JS_fixture_is_current` fails when the two drift.
"""
from __future__ import annotations

import json
import pathlib
import random
from datetime import date, timedelta

import pytest

from api.services import bars_tail_split as S
from api.services.bar_contract import bucket_bounds

ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "edge" / "bars-edge-router" / "__fixtures__" / "tail_split.json"

# ── a synthetic series and the answer the tier would give at an instant ───────────────────────────────────────────

D0 = date(2026, 11, 23)                     # a Monday


def _et_ts(d: date, hh: int, mm: int) -> int:
    # 2026-11 is EST (UTC-5)
    import calendar
    return calendar.timegm((d.year, d.month, d.day, hh + 5, mm, 0))


def _intraday_rows(days=3, step=300):
    """5m eth-clock rows 04:00-20:00 ET over `days` sessions, deterministic values."""
    rows = []
    rng = random.Random(7)
    px = 100.0
    for i in range(days):
        d = D0 + timedelta(days=i)
        t = _et_ts(d, 4, 0)
        end = _et_ts(d, 20, 0)
        while t < end:
            px = round(px + rng.uniform(-0.5, 0.5), 2)
            rows.append({"t": t, "o": px, "h": round(px + 0.3, 2), "l": round(px - 0.3, 2), "c": px, "v": rng.randint(1, 9000)})
            t += step
    return rows


def _daily_rows(n=40):
    rows, d, px = [], date(2026, 9, 1), 50.0
    rng = random.Random(11)
    while len(rows) < n:
        if d.weekday() < 5:
            px = round(px + rng.uniform(-1, 1), 2)
            rows.append({"t": d.isoformat(), "o": px, "h": px + 1, "l": px - 1, "c": px, "v": rng.randint(1, 10 ** 6)})
        d += timedelta(days=1)
    return rows


def _answer(tf, grid, series, now, n, *, history_rev=1000, adj_basis="s0", forming_seed=0):
    """The full answer at `now`: the last `n` rows that have started, the forming row's values moving with time,
    `complete_through` = end of the newest row that has ended (the store's seal = now)."""
    started = [dict(r) for r in series if bucket_bounds(tf, r["t"], grid)[0] <= now]
    started = started[-n:]
    dev = None
    if started:
        b = bucket_bounds(tf, started[-1]["t"], grid)
        if b[0] <= now < b[1]:
            # a forming bar: its values are a function of `now` (it moves until it closes)
            r = started[-1]
            r["c"] = round(r["o"] + ((now - b[0]) % 97) / 100.0 + forming_seed, 2)
            r["h"] = max(r["h"], r["c"])
            r["l"] = min(r["l"], r["c"])
            dev = {**r, "rev": int(now * 1000)}
    ct = None
    for r in reversed(started):
        b = bucket_bounds(tf, r["t"], grid)
        if b[1] <= now:
            ct = int(b[1])
            break
    return {
        "ticker": "SYNT", "tf": tf, "bars": started, "count": len(started),
        "contract": 1, "grid": grid, "session": "rth" if grid == "eth-clock" else None,
        "cache_key": f"b1:SYNT:{tf}:{grid}", "series_rev": int(now * 1000), "history_rev": history_rev,
        "verified_through": float(now), "sealed_through": float(now), "complete_through": ct,
        "developing": dev, "adj_basis": adj_basis, "tail_status": "current",
    }


def _cases():
    """(name, tf, grid, series, t1, t2, n) — random instants plus every hard edge."""
    out = []
    intr = _intraday_rows()
    rng = random.Random(2026)
    lo, hi = intr[0]["t"], intr[-1]["t"] + 300
    for i in range(30):
        t1 = rng.randint(lo + 3600, hi)
        t2 = t1 + rng.choice([0, 1, 59, 299, 300, 301, 900, 1800, 3600, 86400])
        out.append((f"5m-random-{i}", "5", "eth-clock", intr, t1, t2, 24))
    # exactly at a close, one second before, one after
    b = bucket_bounds("5", intr[200]["t"], "eth-clock")
    for k, dt in (("close-minus-1", -1), ("close-exact", 0), ("close-plus-1", 1)):
        out.append((f"5m-{k}", "5", "eth-clock", intr, b[0] + 10, b[1] + dt, 24))
    # across the session's close (20:00) and overnight into the next pre-market
    last = _et_ts(D0, 19, 57)
    out.append(("5m-over-close", "5", "eth-clock", intr, last, _et_ts(D0, 20, 0), 24))
    out.append(("5m-overnight", "5", "eth-clock", intr, last, _et_ts(D0 + timedelta(days=1), 4, 3), 24))
    daily = _daily_rows()
    for i in range(10):
        d1 = daily[rng.randint(20, 35)]["t"]
        t1 = bucket_bounds("D", d1, "plain")[0] + rng.randint(0, 86399)
        t2 = t1 + rng.choice([0, 60, 3600, 86400, 3 * 86400])
        out.append((f"D-random-{i}", "D", "plain", daily, t1, t2, 12))
    return out


def _run(name, tf, grid, series, t1, t2, n):
    a1 = _answer(tf, grid, series, t1, n)
    a2 = _answer(tf, grid, series, t2, n, forming_seed=0.01)
    closed = S.closed_half(S.with_complete_t(a1, tf))
    tail = S.strip_after(a2, closed["complete_t"], tf) if closed else None
    got = S.stitch(closed, tail) if closed else None
    return a2, closed, tail, got


@pytest.mark.parametrize("case", _cases(), ids=lambda c: c[0])
def test_a_stitched_answer_IS_the_full_answer_or_refuses(case):
    a2, closed, tail, got = _run(*case)
    if got is None:
        # a refusal is allowed only when nothing was final at t1, or the closed half cannot reach back to the
        # window's first row (the window slid past it: more rows closed than the closed half's depth covers)
        assert closed is None or S._key(tail["window_start"]) < S._key(closed["rows"][0]["t"]), case[0]
        return
    assert got == a2, case[0]
    assert json.dumps(got) == json.dumps(a2), "same keys in the same order"
    assert not any(k in got for k in S.SPLIT_FIELDS)


def test_most_cases_actually_STITCH():
    """A stitch that always refused would pass the property above vacuously."""
    stitched = sum(1 for c in _cases() if _run(*c)[3] is not None)
    assert stitched >= len(_cases()) * 0.8, stitched


def test_the_key_moves_EXACTLY_at_a_close():
    """The closed half's `complete_t` (the tail's `after=`) is the last bucket that has ENDED: one second before a close
    it is the previous bar, at the close it is the bar that just closed."""
    intr = _intraday_rows()
    b = bucket_bounds("5", intr[200]["t"], "eth-clock")
    before = S.complete_t(_answer("5", "eth-clock", intr, b[1] - 1, 96), "5")
    at = S.complete_t(_answer("5", "eth-clock", intr, b[1], 96), "5")
    assert before == intr[199]["t"] and at == intr[200]["t"]


@pytest.mark.parametrize("field,value", [("history_rev", 1001), ("adj_basis", "s1:abcdef012345"),
                                          ("cache_key", "b1:SYNT:5:rth-tv"), ("grid", "rth-tv")])
def test_a_changed_identity_REFUSES(field, value):
    intr = _intraday_rows()
    t1 = intr[300]["t"] + 10
    a1, a2 = _answer("5", "eth-clock", intr, t1, 96), _answer("5", "eth-clock", intr, t1 + 900, 96)
    a2[field] = value
    closed = S.closed_half(S.with_complete_t(a1, "5"))
    assert S.stitch(closed, S.strip_after(a2, closed["complete_t"])) is None


def test_a_complete_through_that_went_BACKWARDS_refuses():
    intr = _intraday_rows()
    t1 = intr[300]["t"] + 10
    a1, a2 = _answer("5", "eth-clock", intr, t1, 96), _answer("5", "eth-clock", intr, t1 + 900, 96)
    closed = S.closed_half(S.with_complete_t(a1, "5"))
    tail = S.strip_after(a2, closed["complete_t"])
    tail["complete_through"] = closed["complete_through"] - 300
    assert S.stitch(closed, tail) is None


def test_a_window_that_starts_BEFORE_the_closed_half_refuses():
    intr = _intraday_rows()
    t1 = intr[300]["t"] + 10
    a1 = _answer("5", "eth-clock", intr, t1, 40)           # a short closed half
    a2 = _answer("5", "eth-clock", intr, t1 + 300, 96)     # a longer window
    closed = S.closed_half(S.with_complete_t(a1, "5"))
    assert S.stitch(closed, S.strip_after(a2, closed["complete_t"])) is None


def test_a_tail_for_ANOTHER_after_refuses():
    intr = _intraday_rows()
    t1 = intr[300]["t"] + 10
    a1, a2 = _answer("5", "eth-clock", intr, t1, 96), _answer("5", "eth-clock", intr, t1 + 900, 96)
    closed = S.closed_half(S.with_complete_t(a1, "5"))
    assert S.stitch(closed, S.strip_after(a2, closed["complete_t"] - 300)) is None


def test_a_missing_row_in_the_closed_half_refuses():
    intr = _intraday_rows()
    t1 = intr[300]["t"] + 10
    a1, a2 = _answer("5", "eth-clock", intr, t1, 96), _answer("5", "eth-clock", intr, t1 + 900, 96)
    closed = S.closed_half(S.with_complete_t(a1, "5"))
    del closed["rows"][40]
    assert S.stitch(closed, S.strip_after(a2, closed["complete_t"])) is None


def test_nothing_final_means_no_closed_half():
    a = _answer("5", "eth-clock", _intraday_rows()[:1], _intraday_rows()[0]["t"] + 5, 96)
    assert S.complete_t(a, "5") is None
    assert S.closed_half(S.with_complete_t(a, "5")) is None


# ── the tier route's post-processing ──────────────────────────────────────────────────────────────────────────────

def _resp(payload, status=200):
    from api.services.bars_payload import PayloadResponse
    r = PayloadResponse(content=payload, status_code=status)
    r.headers["Server-Timing"] = 'bars;desc="mem";dur=1.0'
    r.headers["Cache-Control"] = "no-store, must-revalidate"
    return r


def test_split_adds_ONLY_complete_t_and_keeps_the_headers():
    intr = _intraday_rows()
    a = _answer("5", "eth-clock", intr, intr[300]["t"] + 10, 96)
    out = S.apply_to_response(_resp(a), "5", split=1)
    p = out.payload
    assert {k: v for k, v in p.items() if k != "complete_t"} == a
    assert p["complete_t"] == intr[299]["t"]
    assert out.headers["server-timing"].startswith("bars;")
    assert out.headers["cache-control"] == "no-store, must-revalidate"


def test_after_drops_the_closed_rows_and_states_the_window():
    intr = _intraday_rows()
    a = _answer("5", "eth-clock", intr, intr[300]["t"] + 10, 96)
    c = intr[290]["t"]
    p = S.apply_to_response(_resp(a), "5", after=str(c)).payload
    assert [r["t"] for r in p["bars"]] == [r["t"] for r in a["bars"] if r["t"] > c]
    assert p["window_start"] == a["bars"][0]["t"] and p["window_len"] == len(a["bars"]) and p["after"] == c


@pytest.mark.parametrize("kw", [dict(after="x"), dict(after="1795771499", since="1"), dict(split=1, to="2026-01-02")])
def test_any_doubt_is_the_UNCHANGED_answer(kw):
    intr = _intraday_rows()
    r = _resp(_answer("5", "eth-clock", intr, intr[300]["t"] + 10, 96))
    assert S.apply_to_response(r, "5", **kw) is r


def test_a_non_200_or_a_no_data_answer_is_unchanged():
    r = _resp({"error": "warming"}, status=503)
    assert S.apply_to_response(r, "5", split=1) is r
    r2 = _resp({"no_data": True, "bars": []})
    assert S.apply_to_response(r2, "5", split=1) is r2


@pytest.mark.parametrize("tf", ["D", "W", "M"])
def test_D_W_M_are_NEVER_split_at_the_tier(tf):
    """Review of #3161, M1: W/M's newest periods are derived on read from the stored daily rows while their identity
    is W/M's own history_rev, so a daily correction could leave a closed half valid-looking and stale. D/W/M answers
    come back unchanged whatever is asked."""
    daily = _daily_rows()
    a = _answer("D", "plain", daily, bucket_bounds("D", daily[30]["t"], "plain")[0] + 50000, 20)
    r = _resp(a)
    assert S.apply_to_response(r, tf, after=daily[25]["t"]) is r
    assert S.apply_to_response(r, tf, split=1) is r


def test_the_pure_functions_still_handle_a_DATE_key():
    daily = _daily_rows()
    a = _answer("D", "plain", daily, bucket_bounds("D", daily[30]["t"], "plain")[0] + 50000, 20)
    p = S.strip_after(a, daily[25]["t"])
    assert all(r["t"] > daily[25]["t"] for r in p["bars"])


def test_the_tier_route_takes_after_and_split():
    import inspect
    from api import bars_api_main
    src = inspect.getsource(bars_api_main)
    assert "after: str = \"\"" in src and "split: int = 0" in src
    assert "bars_tail_split.apply_to_response(resp, tf, after=after, split=split, since=since, to=to)" in src


# ── the Worker's copy reads these cases ───────────────────────────────────────────────────────────────────────────

def _fixture():
    cases = []
    for c in _cases():
        a2, closed, tail, got = _run(*c)
        cases.append({"name": c[0], "closed": closed, "tail": tail, "expected": got})
    # and the refusals, each with its reason
    intr = _intraday_rows()
    t1 = intr[300]["t"] + 10
    a1, a2 = _answer("5", "eth-clock", intr, t1, 96), _answer("5", "eth-clock", intr, t1 + 900, 96)
    closed = S.closed_half(S.with_complete_t(a1, "5"))
    for name, mut in (("refuse-history_rev", lambda t: t.__setitem__("history_rev", 1001)),
                      ("refuse-adj_basis", lambda t: t.__setitem__("adj_basis", "s1:abcdef012345")),
                      ("refuse-ct-backwards", lambda t: t.__setitem__("complete_through", closed["complete_through"] - 300)),
                      ("refuse-after", lambda t: t.__setitem__("after", closed["complete_t"] - 300)),
                      ("refuse-window-len", lambda t: t.__setitem__("window_len", t["window_len"] + 1))):
        tail = S.strip_after(a2, closed["complete_t"], "5")
        mut(tail)
        assert S.stitch(closed, tail) is None, name
        cases.append({"name": name, "closed": closed, "tail": tail, "expected": None})
    # a closed half whose rows are on ANOTHER grid (the window's first row missing, one off-grid row in its place):
    # the count still matches, so only the first-row check can refuse it
    import copy
    shifted = copy.deepcopy(closed)
    tail = S.strip_after(a2, closed["complete_t"], "5")
    ws = tail["window_start"]
    i = next(k for k, r in enumerate(shifted["rows"]) if r["t"] == ws)
    shifted["rows"][i] = {**shifted["rows"][i], "t": ws + 150}
    assert S.stitch(shifted, tail) is None, "refuse-shifted-first-row"
    cases.append({"name": "refuse-shifted-first-row", "closed": shifted, "tail": tail, "expected": None})
    return {"_comment": "generated by tests/test_bars_tail_split.py; do not edit", "cases": cases}


def test_the_JS_fixture_is_current():
    want = json.dumps(_fixture(), separators=(",", ":")) + "\n"
    have = FIXTURE.read_text(encoding="utf-8") if FIXTURE.exists() else ""
    if have != want:
        import os
        if os.environ.get("UPDATE_TAIL_SPLIT_FIXTURE") == "1":
            FIXTURE.write_text(want, encoding="utf-8", newline="\n")
            return
        pytest.fail("edge/bars-edge-router/__fixtures__/tail_split.json is stale: rerun with UPDATE_TAIL_SPLIT_FIXTURE=1")
