"""/api/bars-history never caches a SHALLOW store as the whole history (2026-11-28).

The worker's sealed-history answer "serves whatever depth is stored" for a symbol whose deep history is not warmed yet,
and it was stamped sealed and (with a current `d`) `immutable` for a year: the client held a short D/W/M history as the
complete one (a short chart; `historyComplete` read complete). Until the stored (symbol, tf) is KNOWN to reach the
series' start, the answer is `partial` (no-store, `X-Bars-History: partial`), and on the worker its deep backfill is
kicked (bounded, deduped). Known complete: the deep graft landed (a bar before the vendor's floor), or the stored first
bar is the listing (its date in the cached corporate-action metadata). Synthetic store; every price is invented.
"""
from __future__ import annotations

import json
from datetime import date, timedelta

import pytest

from api.routers import bars as bars_router
from api.services import bars_fetch, bars_sanitize, bars_sqlite

try:                                       # absent before #3053's review round (the red check runs these rails there)
    from api.services import history_complete
except ImportError:                        # pragma: no cover
    history_complete = None
_REAL_KICK = getattr(bars_fetch, "kick_history_deep_warm", None)


@pytest.fixture
def store(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_HISTORY_PARTIAL_UNTIL_DEEP_ENABLED", "1")    # the rule is on (behind its flag until the backfill)
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    meta = {}
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda t: meta.get(t))
    kicks = []
    monkeypatch.setattr(bars_fetch, "kick_history_deep_warm", lambda t, tf: kicks.append((t, tf)) or True, raising=False)
    monkeypatch.delenv("WORKER_ENABLED", raising=False)
    yield meta, kicks
    bars_sqlite._drop_local_conn()


def _daily(sym, first: date, last: date = date(2026, 11, 20)):
    rows, d, i = [], first, 0
    while d <= last:
        if bars_fetch._is_trading_day_ymd(d):
            rows.append({"t": d.isoformat(), "o": 10 + i * 0.001, "h": 10.5 + i * 0.001, "l": 9.5 + i * 0.001,
                         "c": 10.2 + i * 0.001, "v": 1000})
            i += 1
        d += timedelta(days=1)
    bars_sqlite.put_bars(sym, "D", rows, date_tf=True)
    return rows


def _history(sym, tf="D", d=""):
    r = bars_router.serve_bars_history(sym, tf, 60000, "", d)
    return r, json.loads(r.body)


def _assert_partial(r, body):
    assert body.get("partial") is True, {k: body.get(k) for k in ("partial", "sealed", "count")}
    assert r.headers.get("cache-control") == "no-store", r.headers.get("cache-control")
    assert r.headers.get("x-bars-history") == "partial"


def test_a_series_pinned_to_the_vendor_floor_is_partial_never_immutable(store):
    # the un-grafted signature: the stored daily starts ON Massive's 2003-09-10 floor (a pre-2003 listing never grafted),
    # partial even when the cached listing date says the floor (the floor pin wins: a graft attempt is cheap, a year-long
    # immutable short history is not)
    meta, kicks = store
    meta["FLOOR"] = {"ipo": "2003-09-10", "splits": []}
    rows = _daily("FLOOR", date(2003, 9, 10))
    r, body = _history("FLOOR", "D", d=rows[-2]["t"])
    _assert_partial(r, body)


def test_a_shallow_post_floor_store_with_an_earlier_listing_is_partial(store):
    meta, kicks = store
    meta["SHAL"] = {"ipo": "2010-06-29", "splits": []}                   # listed 2010; the store holds 2024 on only
    _daily("SHAL", date(2024, 1, 2))
    _assert_partial(*_history("SHAL"))


def test_an_unknown_listing_is_not_known_complete(store):
    _daily("UNK", date(2018, 3, 1))                                       # post-floor, no metadata cached yet
    _assert_partial(*_history("UNK"))


def test_a_grafted_series_is_sealed_and_immutable(store):
    rows = _daily("GRAFT", date(1999, 1, 4))                              # a bar before the floor: the graft landed
    last_sealed = rows[-2]["t"] if rows[-1]["t"] >= bars_router._period_start_iso("D") else rows[-1]["t"]
    r, body = _history("GRAFT", "D", d=last_sealed)
    assert not body.get("partial") and body["sealed"] is True
    assert r.headers.get("cache-control") == "public, max-age=31536000, immutable", r.headers.get("cache-control")


def test_a_post_floor_listing_stored_from_its_listing_is_whole(store):
    meta, kicks = store
    meta["IPO"] = {"ipo": "2019-05-10", "splits": []}
    rows = _daily("IPO", date(2019, 5, 10))
    r, body = _history("IPO", "D", d=rows[-1]["t"])
    assert not body.get("partial") and body["sealed"] is True
    assert "no-store" not in (r.headers.get("cache-control") or "")


@pytest.mark.parametrize("worker", [True, False])
def test_a_partial_answer_kicks_the_backfill_on_the_worker_only(store, monkeypatch, worker):
    meta, kicks = store
    if worker:
        monkeypatch.setenv("WORKER_ENABLED", "1")
    _daily("KICK", date(2003, 9, 10))
    _assert_partial(*_history("KICK"))
    assert kicks == ([("KICK", "D")] if worker else []), kicks


def test_a_monthly_series_pinned_to_its_floor_is_partial(store):
    months = [{"t": f"{y}-{m:02d}-01", "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5, "v": 1}
              for y in range(2003, 2027) for m in range(1, 13) if (y, m) >= (2003, 9) and (y, m) <= (2026, 10)]
    bars_sqlite.put_bars("MFLOOR", "M", months, date_tf=True)
    _assert_partial(*_history("MFLOOR", "M"))


def test_a_partial_answer_never_stops_the_sealed_answer_from_being_cached_once_the_deep_store_lands(store):
    # partial is no-store, so nothing pins it: when the deep warm lands the pre-2003 graft, the SAME request (same d)
    # answers sealed and immutable
    rows = _daily("LAND", date(2003, 9, 10))
    d = rows[-1]["t"]
    _assert_partial(*_history("LAND", "D", d=d))
    bars_sqlite.put_bars("LAND", "D", [{"t": "1999-01-04", "o": 5.0, "h": 5.5, "l": 4.5, "c": 5.2, "v": 1000}],
                         date_tf=True)
    r, body = _history("LAND", "D", d=d)
    assert not body.get("partial") and body["sealed"] is True
    assert r.headers.get("cache-control") == "public, max-age=31536000, immutable", r.headers.get("cache-control")


def test_stale_metadata_naming_an_earlier_listing_keeps_a_later_store_partial(store):
    # the cached listing date says 2001 (a stale or reused-ticker record) while the store starts in 2015: not proven
    meta, kicks = store
    meta["STALE"] = {"ipo": "2001-02-01", "splits": []}
    _daily("STALE", date(2015, 1, 2))
    _assert_partial(*_history("STALE"))


# ── review of #3053: "complete but short" is PROVABLE and persisted; the backfill kick; the cache-busting version ────
def test_a_persisted_proof_makes_a_young_listing_whole_without_any_metadata(store):
    # a post-floor listing shorter than the deep target, no listing date cached (a restart): the worker's deep warm
    # persisted that the series starts at its first bar
    rows = _daily("YOUNG", date(2024, 3, 5))
    history_complete.record("YOUNG", "D", 20240305)
    r, body = _history("YOUNG", "D", d=rows[-1]["t"])
    assert not body.get("partial") and body["sealed"] is True and "no-store" not in r.headers.get("cache-control", "")


def test_a_proof_for_a_later_start_than_the_store_holds_is_not_trusted_backwards(store):
    # the proof says the series starts 2024-03-05; the store now starts LATER (rows lost): not whole
    _daily("LOST", date(2025, 1, 2))
    history_complete.record("LOST", "D", 20240305)
    _assert_partial(*_history("LOST"))


def test_the_proof_survives_a_fresh_process_read(store):
    history_complete.record("FILE", "W", 20200103)
    bars_sqlite._drop_local_conn()                                     # a restart: a fresh connection
    assert history_complete.proven_first("FILE", "W") == 20200103


def test_an_expired_proof_no_longer_makes_the_series_whole(store, monkeypatch):
    # (review of #3053, M2b) a clean-but-empty vendor answer must not prove a series complete FOREVER
    import time
    monkeypatch.setenv("BARS_HISTORY_PROOF_TTL_DAYS", "30")
    rows = _daily("AGED", date(2024, 3, 5))
    history_complete.record("AGED", "D", 20240305, now=time.time() - 31 * 86400)
    _assert_partial(*_history("AGED", "D", d=rows[-1]["t"]))
    history_complete.record("AGED", "D", 20240305, now=time.time() - 29 * 86400)
    r, body = _history("AGED", "D", d=rows[-1]["t"])
    assert not body.get("partial")


def test_a_cached_listing_date_before_the_store_outranks_a_proof(store):
    # (review of #3053, M2b) the listing says 2001, the store starts 2015 and a proof says 2015: the store is shallow
    meta, kicks = store
    meta["CROSS"] = {"ipo": "2001-02-01", "splits": []}
    _daily("CROSS", date(2015, 1, 2))
    history_complete.record("CROSS", "D", 20150102)
    _assert_partial(*_history("CROSS"))


@pytest.mark.parametrize("tf", ["D", "W", "M"])
def test_the_kick_sets_its_marker_only_once_a_slot_is_held_and_warms_the_tf_asked(store, monkeypatch, tf):
    import threading
    import time
    monkeypatch.setattr(bars_fetch, "kick_history_deep_warm", _REAL_KICK)   # the real kick, not the fixture's stub
    sem = threading.Semaphore(1)
    monkeypatch.setattr(bars_fetch, "_deepfill_sem", sem)
    warmed = []
    monkeypatch.setattr(bars_fetch, "warm_ticker_deep", lambda t, k: warmed.append((t, k)) or 0)
    bars_fetch.cache.delete_prefix("histwarm_")
    assert sem.acquire(blocking=False)                                 # the pool is full
    try:
        bars_fetch.kick_history_deep_warm("SLOT", tf)
        time.sleep(0.2)
        assert warmed == [] and bars_fetch.cache.get(f"histwarm_SLOT_{tf}") is None, \
            "a dropped warm was marked: the next 6 h of asks would never warm it"
    finally:
        sem.release()
    bars_fetch.kick_history_deep_warm("SLOT", tf)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not warmed:
        time.sleep(0.05)
    assert warmed == [("SLOT", tf)], warmed                            # W and M warm THEIR tf, not the daily
    assert bars_fetch.cache.get(f"histwarm_SLOT_{tf}") is not None
    bars_fetch.cache.delete_prefix("histwarm_")


def test_a_short_full_deep_answer_records_the_proof_and_a_floor_pinned_one_does_not(store):
    _daily("SHORTD", date(2015, 6, 1))
    assert bars_fetch._record_history_complete_if_proven("SHORTD", "D", 2800, clean=True) is True
    assert history_complete.proven_first("SHORTD", "D") == 20150601
    _daily("PINNED", date(2003, 9, 10))
    assert bars_fetch._record_history_complete_if_proven("PINNED", "D", 5800, clean=True) is False
    assert history_complete.proven_first("PINNED", "D") is None
    assert bars_fetch._record_history_complete_if_proven("NOROWS", "D", 0, clean=True) is False   # no answer, no proof


def test_a_faulted_warm_proves_nothing(store):
    # (review of #3053, M2b) a provider fault returns short or empty: never a proof
    _daily("FAULTY", date(2015, 6, 1))
    assert bars_fetch._record_history_complete_if_proven("FAULTY", "D", 2800, clean=False) is False
    assert history_complete.proven_first("FAULTY", "D") is None


def test_a_warm_never_proves_a_store_that_starts_after_its_cached_listing(store, monkeypatch):
    monkeypatch.setattr(bars_sanitize, "_META_CACHE", {bars_sanitize._META_KEY.format("LATE"): {"ipo": "2001-02-01"}})
    _daily("LATE", date(2015, 6, 1))
    assert bars_fetch._record_history_complete_if_proven("LATE", "D", 2800, clean=True) is False
    assert history_complete.proven_first("LATE", "D") is None


@pytest.mark.parametrize("fault", [False, True])
def test_the_kicked_warm_records_its_proof_only_when_the_provider_answered_clean(store, monkeypatch, fault):
    import time
    monkeypatch.setattr(bars_fetch, "kick_history_deep_warm", _REAL_KICK)
    monkeypatch.setattr(bars_fetch, "_deepfill_sem", __import__("threading").Semaphore(1))
    _daily("KWARM", date(2016, 2, 1))
    done = []

    def warm(t, k):
        if fault:
            from api.services import provider_fault_scope
            provider_fault_scope.note(RuntimeError("daily agg 503"))
        done.append(t)
        return 2700
    monkeypatch.setattr(bars_fetch, "warm_ticker_deep", warm)
    bars_fetch.cache.delete_prefix("histwarm_")
    bars_fetch.kick_history_deep_warm("KWARM", "D")
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and history_complete.proven_first("KWARM", "D") is None and not (fault and done):
        time.sleep(0.05)
    time.sleep(0.2)
    assert done == ["KWARM"]
    assert history_complete.proven_first("KWARM", "D") == (None if fault else 20160201)
    bars_fetch.cache.delete_prefix("histwarm_")


def test_with_the_rule_on_the_version_carries_the_served_first_bar(store):
    rows = _daily("VER", date(1999, 1, 4))
    r, body = _history("VER", "D")
    assert body["version"] == f"2.{rows[0]['t']}.{body['last_sealed']}", body["version"]


def test_with_the_flag_off_the_version_is_the_one_served_before(store, monkeypatch):
    # (review of #3053, H1) a version bump with the rule OFF changes every sealed answer at deploy for nothing
    monkeypatch.delenv("BARS_HISTORY_PARTIAL_UNTIL_DEEP_ENABLED")
    _daily("VOFF", date(1999, 1, 4))
    r, body = _history("VOFF", "D")
    assert body["version"] == f"1.{body['last_sealed']}", body["version"]


def test_with_the_flag_off_a_shallow_store_answers_as_before_and_kicks_nothing(store, monkeypatch):
    # (review of #3053) the partial rule ships OFF until the proof backfill has proven >= 99% of the stored series
    meta, kicks = store
    monkeypatch.setenv("WORKER_ENABLED", "1")
    monkeypatch.delenv("BARS_HISTORY_PARTIAL_UNTIL_DEEP_ENABLED")
    rows = _daily("OFF", date(2003, 9, 10))
    r, body = _history("OFF", "D", d=rows[-1]["t"])
    assert not body.get("partial") and body["sealed"] is True
    assert kicks == []


# (#3415 review, H1) THE WEB'S SHALLOW FALLBACK IS NEVER STAMPED: a partial body's rows are the WEB's store, so a
# history_rev / adj_basis stamped from it would name another store's history than the deep one this URL stands for (and
# the client must never adopt one from it). A whole (grafted) body is stamped.
def test_a_partial_body_carries_no_history_stamp(store, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "series_meta", lambda *a, **k: {"history_rev": 99, "adj_basis": "zz"})
    _daily("UNK2", date(2018, 3, 1))
    r, body = _history("UNK2")
    _assert_partial(r, body)
    assert "history_rev" not in body and "adj_basis" not in body, body.keys()


def test_a_whole_body_is_stamped(store, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "series_meta", lambda *a, **k: {"history_rev": 99, "adj_basis": "zz"})
    rows = _daily("GRAFT2", date(1999, 1, 4))
    last_sealed = rows[-2]["t"] if rows[-1]["t"] >= bars_router._period_start_iso("D") else rows[-1]["t"]
    r, body = _history("GRAFT2", "D", d=last_sealed)
    assert not body.get("partial") and body["history_rev"] == 99 and body["adj_basis"] == "zz"
