"""THE BASE MUST BE TRUSTWORTHY FOR ITS BUCKET (2026-12-15; bars_fetch._derive_guard, part of BARS_DERIVE_FROM_BASE's
rule and of bars_15m_from_5m). bars-api's first `[derive-backfill] (dry)` (2026-12-15 06:19Z, tickers A..ABNB, 400 days)
planned 208,507 rewrites whose largest changes cut both ways: REMOVALS of a native bar's print its own base never had
(the rule's point) and IMPORTS of a stray print a stored 5m / 15m carried into a thin extended-hours bucket. Each case
below is built from that line: the import cases are refused (and the same fixture WITHOUT the guard plans the import:
never vacuous), the removal cases are kept, the regular session and the ordinary rows are as before.
A real bars.db; prices shaped on the dry line's rows."""
import json
import logging
from datetime import datetime

import pytest

from api.services import bars_derive_backfill as bf, bars_fetch, bars_sqlite as bs
from tests.test_bars_derive_from_base import ENV, TFS, sq  # noqa: F401 -- fixture
from tests.test_bars_night_fill import AT, ET, NIGHT, env, stored  # noqa: F401 -- fixture

NOW = AT.timestamp()


def at(day, h, m):
    return int(datetime(*day, h, m, tzinfo=ET).timestamp())


def bar(t, o, h, l, c, v):
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}


def walk(day, h, m, n, p, rng, v, step=300):
    """`n` quiet bars from h:m ET at `p` (open p, high p + rng, low p - rng, close p), every `step` seconds."""
    t0 = at(day, h, m)
    return [bar(t0 + i * step, p, round(p + rng, 4), round(p - rng, 4), p, v) for i in range(n)]


def put(sym, tf, rows):
    bs.put_bars(sym, tf, rows)                  # the switch is off here: stored exactly as given


def natives(sym, clean15, tfs=("30", "60")):
    """The vendor's own 30m / 60m: made of the 15m WITHOUT the print (the native bar never had it)."""
    for tf in tfs:
        put(sym, tf, bars_fetch._resample_derived(tf, clean15))


def with_print(rows, t, **px):
    return [{**b, **px} if b["t"] == t else dict(b) for b in rows]


# ---- the dry line's cases ------------------------------------------------------------------------------------------

AAON_D, AAON60_D, ABG_D, AAOI_D = (2026, 5, 7), (2026, 9, 22), (2026, 7, 29), (2026, 2, 20)
ABM_D, AAOZ_D, AAOG_D = (2026, 6, 5), (2026, 11, 6), (2026, 11, 9)


def aaon_15m():
    """AAON 15m 2026-05-07 07:15 ET: stored [110, 120, 110, 120, 3718]; its 07:20 5m carries a print at 143 (and
    105,756 shares) the native 15m never had, so the rule would make [110, 143, 110, 120, 109474]."""
    d = AAON_D
    q = at(d, 7, 15)
    clean = (walk(d, 6, 15, 12, 110.0, 0.3, 150)
             + [bar(q, 110.0, 112.0, 110.0, 111.0, 1200), bar(q + 300, 111.0, 118.0, 111.0, 117.0, 1300),
                bar(q + 600, 117.0, 120.0, 116.0, 120.0, 1218)]
             + walk(d, 7, 30, 12, 120.0, 0.3, 200))
    put("AAON", "5", with_print(clean, q + 300, h=143.0, v=1300 + 105_756))
    f15 = bars_fetch._resample_derived("15", clean)
    put("AAON", "15", f15)
    natives("AAON", f15)
    assert stored(bs, "AAON", "15")[q] == (110.0, 120.0, 110.0, 120.0, 3718)
    return q


def aaon_60m():
    """AAON 60m 2026-09-22 08:00 ET: stored high 78.034; a day of 15m only (no 5m), one of whose 15m (08:30) carries a
    print at 93.81 the native 30m / 60m never had."""
    d = AAON60_D
    clean = walk(d, 7, 0, 10, 77.8, 0.15, 300, step=900)
    clean = with_print(clean, at(d, 8, 15), h=78.034)
    put("AAON", "15", with_print(clean, at(d, 8, 30), h=93.81))
    natives("AAON", clean)
    assert stored(bs, "AAON", "60")[at(d, 8, 0)][1] == 78.034
    return at(d, 8, 0)


def abg():
    """ABG 15m / 30m / 60m 2026-07-29 16:00 ET: stored low 248.26; its 16:05 5m carries a print at 213.33. NOT thin
    (the closing cross's 60,000 shares at 16:00): only the spike test can refuse it."""
    d = ABG_D
    clean = walk(d, 15, 0, 12, 248.6, 0.3, 2000) + walk(d, 16, 0, 24, 248.6, 0.3, 2000)
    clean = with_print(with_print(clean, at(d, 16, 0), v=60_000), at(d, 16, 5), l=248.26)
    put("ABG", "5", with_print(clean, at(d, 16, 5), l=213.33))
    f15 = bars_fetch._resample_derived("15", clean)
    put("ABG", "15", f15)
    natives("ABG", f15)
    return at(d, 16, 0)


def aaoi():
    """AAOI 60m 2026-02-20 06:00 ET: stored high 46.9; the 5m and the 15m both carry a two-bar burst (53.12, 53.0), so
    no ONE row is isolated: the thin bucket's rule refuses it."""
    d = AAOI_D
    clean = with_print(walk(d, 5, 0, 36, 46.7, 0.1, 100), at(d, 6, 40), h=46.9)
    dirty = with_print(with_print(clean, at(d, 6, 25), h=53.12), at(d, 6, 30), h=53.0)
    put("AAOI", "5", dirty)
    put("AAOI", "15", bars_fetch._resample_derived("15", dirty))
    natives("AAOI", bars_fetch._resample_derived("15", clean))
    return at(d, 6, 0)


def abm():
    """ABM 60m 2026-06-05 06:00 ET: the native 60m holds a print at 46.07 that its 15m and 5m (highs to 40.52) never
    had: REMOVED (the stored extreme is itself an isolated outlier)."""
    d = ABM_D
    clean = with_print(walk(d, 5, 0, 36, 40.4, 0.08, 200), at(d, 6, 35), h=40.52)
    put("ABM", "5", clean)
    f15 = bars_fetch._resample_derived("15", clean)
    put("ABM", "15", f15)
    natives("ABM", f15, ("30",))
    put("ABM", "60", [{**b, "h": 46.07} if b["t"] == at(d, 6, 0) else b for b in bars_fetch._resample_derived("60", f15)])
    return at(d, 6, 0)


def aaoz():
    """AAOZ 15m 2026-11-06 10:00 ET (the regular session): the native 15m's high 39.735 over its 5m's 35.17: REMOVED."""
    d = AAOZ_D
    clean = with_print(walk(d, 9, 30, 30, 35.0, 0.1, 5000), at(d, 10, 5), h=35.17)
    put("AAOZ", "5", clean)
    f15 = bars_fetch._resample_derived("15", clean)
    put("AAOZ", "15", [{**b, "h": 39.735} if b["t"] == at(d, 10, 0) else b for b in f15])
    natives("AAOZ", f15)
    return at(d, 10, 0)


def aaog():
    """AAOG 15m 2026-11-09 07:45 ET: the native 15m's low 0.36 under its 5m's 0.3914: REMOVED."""
    d = AAOG_D
    clean = with_print(walk(d, 6, 30, 30, 0.395, 0.002, 3000), at(d, 7, 50), l=0.3914)
    put("AAOG", "5", clean)
    f15 = bars_fetch._resample_derived("15", clean)
    put("AAOG", "15", [{**b, "l": 0.36} if b["t"] == at(d, 7, 45) else b for b in f15])
    natives("AAOG", f15)
    return at(d, 7, 45)


IMPORTS = {"AAON": (aaon_15m, aaon_60m), "ABG": (abg,), "AAOI": (aaoi,)}
REMOVALS = {"ABM": abm, "AAOZ": aaoz, "AAOG": aaog}


def planned(sym, refused=None):
    """{tf: {start: (stored, rebuilt (o, h, l, c, v))}} and the counts of the backfill's planner over 400 days."""
    changes, counts = bars_fetch.plan_rederive(sym, lo=int(NOW) - 400 * 86400, hi=int(NOW), insert=False, now=NOW,
                                               refused_out=refused)
    return ({tf: {t: (old, (n["o"], n["h"], n["l"], n["c"], n["v"])) for t, old, n in changes[tf]} for tf in TFS},
            counts)


def unguarded(monkeypatch):
    """The rule as it was before the guard: no bucket is of the extended hours."""
    monkeypatch.setattr(bars_fetch, "_derive_eth", lambda b0: False)


# ---- imports: refused --------------------------------------------------------------------------------------------

def test_aaon_15m_a_one_print_5m_is_never_the_bucket_s_high(sq, monkeypatch):
    q = aaon_15m()
    refused = []
    got, counts = planned("AAON", refused)
    assert got == {"15": {}, "30": {}, "60": {}}, "nothing moves: the stored 15m (and the 30m / 60m over it) stay"
    assert counts["15"]["spike_base"] == 1, "an isolated print in the base, whatever the bucket's volume"
    (tf, t, old, new, why), = refused
    assert (tf, t, old, why) == ("15", q, (110.0, 120.0, 110.0, 120.0, 3718), "spike_base")
    assert (new["h"], new["v"]) == (143.0, 109474), "what the rule would have imported"
    unguarded(monkeypatch)
    was, _c = planned("AAON")
    assert was["15"][q] == ((110.0, 120.0, 110.0, 120.0, 3718), (110.0, 143.0, 110.0, 120.0, 109474)), "not vacuous"
    assert {tf for tf in TFS if was[tf]} == set(TFS)


def test_aaon_60m_a_15m_print_is_never_the_hour_s_high(sq, monkeypatch):
    h = aaon_60m()
    got, counts = planned("AAON")
    assert got == {"15": {}, "30": {}, "60": {}}
    assert counts["60"]["spike_base"] == 1 and counts["30"]["spike_base"] == 1
    unguarded(monkeypatch)
    was, _c = planned("AAON")
    assert was["60"][h][0][1] == 78.034 and was["60"][h][1][1] == 93.81, "not vacuous"


def test_abg_a_stray_low_is_refused_on_a_bucket_that_is_not_thin(sq, monkeypatch):
    q = abg()
    assert min(stored(sq, "ABG", "15")[q][4], 60_000) >= bars_fetch.derive_thin_vol(), "the thin rule is not what holds"
    got, counts = planned("ABG")
    assert got == {"15": {}, "30": {}, "60": {}}
    assert counts["15"]["spike_base"] == 1 and counts["15"]["thin_widen"] == 0
    unguarded(monkeypatch)
    was, _c = planned("ABG")
    assert all(was[tf][q][0][2] == 248.26 and was[tf][q][1][2] == 213.33 for tf in TFS), "not vacuous: 15m / 30m / 60m"


def test_aaoi_a_burst_no_one_row_isolates_is_refused_by_the_thin_rule(sq, monkeypatch):
    h = aaoi()
    got, counts = planned("AAOI")
    assert got == {"15": {}, "30": {}, "60": {}}
    assert counts["60"]["thin_widen"] == 1 and counts["60"]["spike_base"] == 0, "two rows reach it: not isolated"
    unguarded(monkeypatch)
    was, _c = planned("AAOI")
    assert was["60"][h][0][1] == 46.9 and was["60"][h][1][1] == 53.12, "not vacuous"


# ---- removals: since 2026-12-17 a derive never LOSES prints, so the native print STAYS (`base_short`) -----------------

REMOVED = {"ABM": ("60", 1, 46.07, 40.52), "AAOZ": ("15", 1, 39.735, 35.17), "AAOG": ("15", 2, 0.36, 0.3914)}


@pytest.mark.parametrize("sym", sorted(REMOVALS))
def test_a_native_print_its_base_never_had_now_stays(sq, monkeypatch, sym):
    t = REMOVALS[sym]()
    tf, i, old, new = REMOVED[sym]
    got, counts = planned(sym)
    assert t not in got[tf] and counts[tf]["base_short"] == 1, (got, counts)
    assert all(counts[tf][k] == 0 for k in bars_fetch.DERIVE_GUARD_COUNTS), counts
    monkeypatch.setattr(bars_fetch, "_base_short", lambda *a: False)       # the rule as it was: the removal
    was, _c = planned(sym)
    assert was[tf][t][0][i] == old and was[tf][t][1][i] == new, "not vacuous"


# ---- as before: the regular session, ordinary rows -----------------------------------------------------------------

def test_the_regular_session_follows_the_rule_as_before(sq):
    """A regular-session bucket the base WIDENS (a thin one, an isolated row) is rebuilt as before the guard."""
    d = AAOZ_D
    clean = walk(d, 9, 30, 30, 35.0, 0.1, 100)
    put("RTH", "5", with_print(clean, at(d, 11, 5), h=36.4))
    f15 = bars_fetch._resample_derived("15", clean)
    put("RTH", "15", f15)
    natives("RTH", f15)
    got, counts = planned("RTH")
    assert got["15"][at(d, 11, 0)][1][1] == 36.4 and got["60"][at(d, 10, 30)][1][1] == 36.4
    assert all(counts[x][k] == 0 for x in TFS for k in bars_fetch.DERIVE_GUARD_COUNTS)


def move():
    """After the close, not thin: 16:00-16:25 ET at 248.6, then 16:30 on at 252.0. Returns the 16:15 15m's start and the
    16:25 5m that reaches 252.3 (the level the next bars trade at) with its close back at 248.6."""
    d = ABG_D
    rows = walk(d, 16, 0, 6, 248.6, 0.3, 20_000) + walk(d, 16, 30, 12, 252.0, 0.3, 20_000)
    put("MOVE", "5", rows)
    f15 = bars_fetch._resample_derived("15", rows)
    put("MOVE", "15", f15)
    natives("MOVE", f15)
    q = at(d, 16, 15)
    return q, bar(q + 600, 248.6, 252.3, 248.3, 248.6, 20_000)


def test_an_extended_hours_high_its_neighbours_trade_at_is_rebuilt(sq):
    """Not thin, and the base row's high is where the next bars trade: rebuilt (the native bar was short of it)."""
    q, b = move()
    put("MOVE", "5", [b])
    got, counts = planned("MOVE")
    assert got["15"][q][0][1] == 248.9 and got["15"][q][1][1] == 252.3
    assert all(counts[x][k] == 0 for x in TFS for k in bars_fetch.DERIVE_GUARD_COUNTS), counts


def test_a_thin_extended_bucket_still_takes_its_base_s_volume_and_open_close(sq):
    d = AAOI_D
    rows = walk(d, 5, 0, 24, 46.7, 0.1, 100)
    put("VOL", "5", rows)
    f15 = bars_fetch._resample_derived("15", rows)
    q = at(d, 5, 30)
    put("VOL", "15", [{**b, "v": b["v"] - 40} if b["t"] == q else b for b in f15])
    natives("VOL", f15)
    got, counts = planned("VOL")
    assert got["15"] == {q: ((46.7, 46.8, 46.6, 46.7, 260), (46.7, 46.8, 46.6, 46.7, 300))}
    assert all(counts[x][k] == 0 for x in TFS for k in bars_fetch.DERIVE_GUARD_COUNTS)


def test_a_thin_extended_bucket_keeps_a_stored_extreme_that_is_no_outlier(sq, monkeypatch):
    """(b) narrows a thin bucket only where its stored extreme is itself an outlier: the 16:00 close price in a 19:00
    hour, 0.22% over its own 5m, stays (`thin_narrow`); its volume still follows the base."""
    d = ABG_D
    rows = walk(d, 19, 0, 12, 3154.0, 1.0, 40)
    put("LATE", "5", rows)
    f15 = bars_fetch._resample_derived("15", rows)
    q = at(d, 19, 0)
    put("LATE", "15", [{**b, "h": 3162.05, "v": b["v"] + 7} if b["t"] == q else b for b in f15])
    natives("LATE", f15)
    got, counts = planned("LATE")
    assert q not in got["15"] and counts["15"]["base_short"] == 1, "(2026-12-17) a stored bar is never narrowed"
    monkeypatch.setattr(bars_fetch, "_base_short", lambda *a: False)       # (b) as it was, under `base_short`
    got, counts = planned("LATE")
    assert got["15"] == {q: ((3154.0, 3162.05, 3153.0, 3154.0, 127), (3154.0, 3162.05, 3153.0, 3154.0, 120))}
    assert counts["15"]["thin_narrow"] == 1
    unguarded(monkeypatch)
    assert planned("LATE")[0]["15"][q][1][1] == 3155.0, "not vacuous: the rule alone narrows it"


# ---- every path of the rule: the write's own hook, both reads, the backfill's dry line ------------------------------

def test_the_write_s_own_hook_judges_with_the_neighbours_it_reads(sq, monkeypatch):
    """A 5m write (`rederive_above`, keys mode) reads the base rows within DERIVE_NEAR_S of an extended-hours bucket:
    the print is refused, and a high the next bars trade at is rebuilt (judged on the bucket's own rows and the stored
    bar alone, it would read as isolated)."""
    q = aaon_15m()
    m, b = move()
    monkeypatch.setenv(ENV, "1")
    was = stored(sq, "AAON", "15")[q]
    bs.put_bars("AAON", "5", [bar(q + 300, 111.0, 143.0, 111.0, 117.0, 107_057)])
    assert stored(sq, "AAON", "15")[q] == was, "the print (and its shares) stay out of the 15m"
    bs.put_bars("MOVE", "5", [b])
    assert stored(sq, "MOVE", "15")[m][1] == 252.3 and stored(sq, "MOVE", "60")[m - 900][1] == 252.3, "rebuilt"


def test_the_one_row_read_and_the_row_by_row_read_judge_alike(sq, monkeypatch):
    for make in [f for fs in IMPORTS.values() for f in fs] + list(REMOVALS.values()):
        make()
    syms = sorted(set(IMPORTS) | set(REMOVALS))
    one = {s: planned(s) for s in syms}
    monkeypatch.setattr(bars_fetch, "_DERIVE_READ", "rows")
    assert {s: planned(s) for s in syms} == one


def test_the_backfill_s_dry_line_shows_the_imports_it_refuses(sq, monkeypatch, caplog):
    for make in [f for fs in IMPORTS.values() for f in fs] + list(REMOVALS.values()):
        make()
    monkeypatch.setenv(ENV, "dry")
    with caplog.at_level(logging.WARNING, logger="api.services.bars_derive_backfill"):
        out = bf.run(NIGHT, clock=lambda: AT, now_ts=NOW, symbols=sorted(set(IMPORTS) | set(REMOVALS)))
    sk = out["skipped"]
    assert (sk["15"]["base_short"], sk["60"]["base_short"]) == (2, 1), "(2026-12-17) the three removals stay"
    assert not {(x["sym"], x["tf"], x["ts"]) for x in out["top"]} & {
        (s, REMOVED[s][0], at(*{"ABM": (ABM_D, 6, 0), "AAOZ": (AAOZ_D, 10, 0), "AAOG": (AAOG_D, 7, 45)}[s]))
        for s in REMOVED}
    assert sk["15"]["spike_base"] == 2, sk
    # (2026-12-17) at least the imports' own; the 30m / 60m over a kept 15m print (AAOZ, AAOG) may add theirs
    assert sk["30"]["spike_base"] >= 1 and sk["60"]["spike_base"] >= 1, sk
    assert sk["30"]["thin_widen"] >= 2 and sk["60"]["thin_widen"] >= 1, sk
    named = {(x["sym"], x["tf"], x["et"], x["why"]) for x in out["refused_top"]}
    assert {("AAON", "15", "2026-05-07 07:15", "spike_base"), ("AAON", "60", "2026-09-22 08:00", "spike_base"),
            ("ABG", "15", "2026-07-29 16:00", "spike_base"), ("AAOI", "60", "2026-02-20 06:00", "thin_widen")} <= named
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("[derive-backfill] (dry) {"))
    assert json.loads(line.split(" ", 2)[2])["refused_top"] == out["refused_top"]
    assert out["total"]["written"] == 0
