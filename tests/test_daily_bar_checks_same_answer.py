"""The two per-row daily checks answer exactly as before, for a fraction of the work (2026-12-23: both stood in the
thread stacks of web's event-loop freezes). The reference functions below are the code they replaced."""
import math
import random

from api.services import bars_daily_phantom, bars_fillers, daily_tail_proof as dtp

ODD = [None, 0, 0.0, -0.0, 1, 1200, 3.5, True, False, "0", "7", "", math.nan, math.inf]


def _old_is_filler(bar):
    try:
        o, h, l, c = (bars_fillers._num(bar.get(k)) for k in ("o", "h", "l", "c"))
        v = bar.get("v")
        if None in (o, h, l, c) or v is None or bars_fillers._num(v) != 0:
            return False
        tol = 1e-9 * max(1.0, abs(c))
        return abs(o - c) <= tol and abs(h - c) <= tol and abs(l - c) <= tol
    except Exception:  # noqa: BLE001
        return False


def _old_same_bars(grouped, y):
    return {t for t, b in grouped.items() if dtp.same_bar(b, y)}


def test_the_filler_rule_is_unchanged():
    rng = random.Random(1223)
    bars = [{"o": 5.0, "h": 5.0, "l": 5.0, "c": 5.0, "v": v} for v in ODD]
    bars += [{k: rng.choice([5.0, 5.0, 5.0, 5.1, None, "5"]) for k in "ohlc"} | {"v": rng.choice(ODD)}
             for _ in range(4000)] + [{}, {"v": 0}, {"v": 9}, None, 7]
    got = [bars_fillers.is_filler(b) for b in bars]
    assert got == [_old_is_filler(b) for b in bars] and 0 < sum(got) < len(got)


def _session(rng, n):
    out = {}
    for i in range(n):
        o = round(rng.choice([10.0, 10.0, rng.uniform(1, 400)]), 2)
        out[f"T{i}"] = (o, round(o * rng.choice([1, 1, 1.01]), 2), o, round(o * rng.choice([1, 1, 1.004]), 2),
                        rng.choice([0, 100, 150, 5000, None]))
    out["SHORT"], out["TEXT"], out["NONE"], out["NAN"] = (10.0,), ("10", "10", "10", "10", "100"), (None,) * 5, (math.nan,) * 5
    return out


def test_the_whole_session_search_finds_the_same_tickers():
    rng = random.Random(23)
    g, found = _session(rng, 1500), 0
    rows = [dict(zip("ohlcv", b)) for b in list(g.values())[:400] if len(b) == 5]
    rows += [{"o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0, "v": v} for v in (0, 100, None)]
    rows += [{"o": None, "h": 1, "l": 1, "c": 1, "v": 1}, {"o": "x", "h": 1, "l": 1, "c": 1, "v": 1},
             {"o": 0.0, "h": 0.0, "l": 0.0, "c": 0.0, "v": 0}]
    for y in rows:
        want = _old_same_bars(g, y)
        assert dtp.same_bars(g, y) == want
        found += len(want)
    assert found > 400
    row = (20261221, 10.0, 10.0, 10.0, 10.0, 100)
    assert bars_daily_phantom._equals(g, row) == frozenset(_old_same_bars(g, dict(zip("ohlcv", row[1:6]))))


def test_the_full_comparison_is_asked_only_where_the_open_matches(monkeypatch):
    asked, real = [], dtp.same_bar
    monkeypatch.setattr(dtp, "same_bar", lambda b, y: asked.append(b) or real(b, y))
    g = {f"T{i}": (float(i), float(i), float(i), float(i), 100) for i in range(1, 1001)}
    got = dtp.same_bars(g, {"o": 500.0, "h": 500.0, "l": 500.0, "c": 500.0, "v": 100})
    assert "T500" in got and len(got) <= len(asked) <= 10, "1,000 bars, and only the neighbours of 500 compared in full"
