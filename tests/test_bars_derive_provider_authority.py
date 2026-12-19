"""ONE AUTHORITY OVER A REBUILT 15m (2026-12-18; bars_fetch block above `provider_rows_under_rule`). With
BARS_DERIVE_FROM_BASE=1 a provider's 15m answer and the rule's rebuild from the stored 5m took turns at the same row:
the vendor's write, then the hook's write back, on EVERY fetch (57 of 178 vendor rewrites in a 32-ticker, 6-session
sample of production, each back to the very value the row held: sub-dollar names one tick apart, a few shares, a bad
print whose close also differs). Now a provider's replacing 15m write is written as the rule would leave it: a row the
rule would put back is not written, a row the rule rebuilds is written once as the rule's bar, and a row the rule
leaves (base_short, no 5m under it) is the vendor's, as before. A real bars.db; prices synthetic."""
import time

import pytest

from api.services import bars_fetch, bars_sqlite as bs
from tests.test_bars_derive_from_base import ENV, X, as_row, assert_the_rule, raw_set, sq  # noqa: F401 -- fixture
from tests.test_bars_night_fill import env, five, stored, ts  # noqa: F401 -- fixture


def made15(t=X):
    f5 = [{"t": k, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]} for k, r in sorted(stored(bs, "AZO", "5").items())]
    return next(b for b in bars_fetch._resample_derived("15", f5) if b["t"] == t)


def rev(tf="15"):
    return bs.series_meta("AZO", tf)["rev"]


def writes15(monkeypatch):
    """Every committed write of AZO's 15m (each moves the series' revision once)."""
    seen = []
    real = bs.bump_series_revs

    def bump(c, keys, *a, **k):
        seen.extend(k for k in keys if tuple(k) == ("AZO", "15"))
        return real(c, keys, *a, **k)
    monkeypatch.setattr(bs, "bump_series_revs", bump)
    return seen


def provider_put(rows, sym="AZO"):
    """A provider's answer written as every fetch writes it: inside `provider_check`."""
    with bs.provider_check(time.time()):
        return bs.put_bars(sym, "15", [dict(b) for b in rows])


# the vendor's 15m of the same bucket, in each way production's sample disagreed with the rule
DISAGREE = {
    "a tick": lambda b: {**b, "o": round(b["o"] + 0.0001, 4)},                  # URG 0.3923 vs the 5m's 0.3922
    "fewer shares": lambda b: {**b, "v": b["v"] - 9},                           # AAPL 6,790 vs 6,799
    "a bad print, another close": lambda b: {**b, "l": round(b["l"] - 4.0, 4), "c": round(b["c"] - 0.05, 4)},
}


@pytest.mark.parametrize("how", sorted(DISAGREE))
def test_a_provider_15m_the_rule_would_put_back_is_never_written(sq, monkeypatch, how):
    """The ping-pong itself: the stored 15m is its 5m's; the vendor's answer differs. Nothing is written, no revision
    moves (before: the vendor's write and the hook's write back, two revisions, the same value at the end)."""
    monkeypatch.setenv(ENV, "1")
    assert_the_rule()
    vendor = DISAGREE[how](made15())
    was, r0 = stored(sq, "AZO", "15")[X], rev()
    assert as_row(vendor) != was, "the vendor's answer differs from the stored row (not vacuous)"
    bars_fetch._derive_tally.clear()
    assert provider_put([vendor]) == 1, "accepted, as a kept wick or a restatement is"
    assert stored(sq, "AZO", "15")[X] == was
    assert rev() == r0, "no write at all: a member's chart is not told twice of a row that ends as it was"
    p = bars_fetch.derive_tally()["provider"]
    assert (p["writes"], p["planned"], p["kept"], p["ruled"]) == (1, 1, 1, 0), p


def test_the_same_fetch_again_writes_nothing_either(sq, monkeypatch):
    """Every fetch, not only the first: three reads of the same answer move no revision."""
    monkeypatch.setenv(ENV, "1")
    vendor = DISAGREE["a tick"](made15())
    r0 = rev()
    for _ in range(3):
        provider_put([vendor])
    assert rev() == r0
    assert_the_rule()


def test_a_row_the_rule_rebuilds_is_written_once_as_the_rules(sq, monkeypatch):
    """A stale stored 15m (a forming bar's first shares) and the vendor's answer with a bad print: ONE write, the
    rule's bar; the hook after it finds nothing to change (before: the vendor's bar, then the rule's, two revisions)."""
    monkeypatch.setenv(ENV, "1")
    m = made15()
    raw_set("AZO", "15", X, h=round(m["h"] - 0.1, 4), v=m["v"] - 2000)
    vendor = DISAGREE["a bad print, another close"](m)
    seen = writes15(monkeypatch)
    provider_put([vendor])
    assert stored(sq, "AZO", "15")[X] == as_row(m), "the rule's bar, not the vendor's"
    assert len(seen) == 1, "one write"
    p = bars_fetch.derive_tally()["provider"]
    assert p["ruled"] == 1 and p["kept"] == 0, p


def test_where_the_rule_abstains_the_vendor_row_is_written(sq, monkeypatch):
    """`base_short` (the vendor holds 50 shares its 5m lacks: a derive never loses prints) and a 15m with no 5m under
    it: the vendor's rows, exactly as before."""
    monkeypatch.setenv(ENV, "1")
    m = made15()
    short = {**m, "h": round(m["h"] + 3.0, 4), "c": round(m["c"] - 0.01, 4), "v": m["v"] + 50}   # (its close too:
    # a longer wick alone over the same open and close is `bars_sqlite._without_late_wicks`' to hold, as before)
    provider_put([short])
    assert stored(sq, "AZO", "15")[X] == as_row(short)
    deep = bars_fetch._resample_derived("15", five((2026, 12, 8)))         # a day no 5m is stored for
    native = [{**b, "h": round(b["h"] + 1.0, 4)} for b in deep]
    provider_put(native, sym="DEEP")
    assert {t: r for t, r in stored(sq, "DEEP", "15").items()} == {b["t"]: as_row(b) for b in native}


def test_off_dry_and_a_write_that_is_not_a_provider_answer_are_as_before(sq, monkeypatch):
    vendor = DISAGREE["a tick"](made15())
    seen = writes15(monkeypatch)
    for mode in ("0", "dry"):
        monkeypatch.setenv(ENV, mode)
        del seen[:]
        provider_put([vendor])
        assert stored(sq, "AZO", "15")[X] == as_row(vendor) and len(seen) == 1, mode
        raw_set("AZO", "15", X, **{k: made15()[k] for k in "ohlcv"})
    monkeypatch.setenv(ENV, "1")
    calls = []
    real = bars_fetch.provider_rows_under_rule
    monkeypatch.setattr(bars_fetch, "provider_rows_under_rule", lambda *a, **k: calls.append(a) or real(*a, **k))
    bs.put_bars("AZO", "15", [dict(vendor)])                                  # no provider_check: a repair's write
    with bs.provider_check(time.time()):
        bs.put_bars("AZO", "5", [dict(five((2026, 12, 10))[18])])            # a provider's 5m
        bs.put_bars("AZO", "15", [dict(vendor)], on_conflict="ignore")        # add-only
    assert calls == [], "only a provider's replacing 15m write is judged"
    assert_the_rule()


def test_a_fault_writes_the_providers_answer(sq, monkeypatch):
    """Any doubt: the write goes ahead as the provider answered (the hook then judges it, as before)."""
    monkeypatch.setenv(ENV, "1")

    def boom(*a, **k):
        raise RuntimeError("store")
    monkeypatch.setattr(bars_fetch, "_plan_from", boom)
    vendor = DISAGREE["a tick"](made15())
    r0 = rev()
    assert provider_put([vendor]) == 1
    assert rev() > r0, "written"


# ---- (2026-12-18) the rule's rows of a provider's write are undo-logged like every other write of the rule -------------

def stale_and_bad_print():
    """The stored 15m stale (as in the rebuild case above), the vendor's answer with a bad print: the rule's bar m is
    what the provider's write stores. (stale stored row, the vendor's bar, m)."""
    m = made15()
    raw_set("AZO", "15", X, h=round(m["h"] - 0.1, 4), v=m["v"] - 2000)
    return stored(bs, "AZO", "15")[X], DISAGREE["a bad print, another close"](m), m


def hook_lines():
    import json
    import os
    p = bars_fetch.derive_hook_log_path()
    if not os.path.exists(p):
        return []
    with open(p, encoding="utf-8") as f:
        return [json.loads(x) for x in f if x.strip()]


def test_a_rule_row_of_a_providers_write_is_logged_with_old_and_new(sq, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    old, vendor, m = stale_and_bad_print()
    provider_put([vendor])
    assert stored(sq, "AZO", "15")[X] == as_row(m)
    assert [x for x in hook_lines() if x[1] == "15" and x[2] == X] == [["AZO", "15", X, list(old), list(as_row(m))]]


def test_undo_puts_back_a_rule_row_of_a_providers_write(sq, monkeypatch):
    from api.services import bars_derive_backfill as bf
    monkeypatch.setenv(ENV, "1")
    old, vendor, m = stale_and_bad_print()
    was = {tf: stored(sq, "AZO", tf) for tf in ("5", "15", "30", "60")}
    provider_put([vendor])
    assert stored(sq, "AZO", "15")[X] == as_row(m)
    monkeypatch.setenv(ENV, "0")                       # the undo's own writes are no provider answer to rule on
    assert bf.undo(bars_fetch.derive_hook_log_path()) >= 1
    assert {tf: stored(sq, "AZO", tf) for tf in ("5", "15", "30", "60")} == was
    assert stored(sq, "AZO", "15")[X] == old


def test_a_full_log_writes_no_rule_row_the_providers_answer_lands(sq, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    monkeypatch.setenv("BARS_DERIVE_HOOK_LOG_MAX_MB", "0")
    _old, vendor, m = stale_and_bad_print()
    bars_fetch._derive_tally.clear()
    provider_put([vendor])
    assert stored(sq, "AZO", "15")[X] == as_row(vendor), "the provider's own row, as with the switch off"
    assert stored(sq, "AZO", "15")[X] != as_row(m)
    assert hook_lines() == []
    t = bars_fetch.derive_tally()
    assert t["provider"]["ruled"] == 0 and t["log_full"] >= 1, t
