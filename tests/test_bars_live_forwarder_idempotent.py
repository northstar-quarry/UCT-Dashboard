"""PR B (2026-11-30 open: +2,659 late rows): the live forwarder's push is applied ONCE per (epoch, seq), re-sent as is
until acknowledged, its timeout sits above the bars-api follower's own forward, a push carries at most PUSH_MAX_ROWS
5m rows (the newest first), and only a push that carried every dirty row moves the proof's watermark."""
import sqlite3
import threading

import pytest

from api.services import bars_api_roles, bars_live_ingest as ing, bars_live_store as bls, bars_sqlite

T0 = 1_791_990_000  # a 5m boundary (unix seconds)


# ── the forwarder (web / stream-ingest side) ───────────────────────────────────────────────────────────────────────
@pytest.fixture
def fwd(monkeypatch):
    monkeypatch.setenv("BARS_UNIVERSE_STREAM_ENABLED", "1")
    ing._reset_for_tests()
    ing.mark_connected(now_ms=(T0 - 10) * 1000)
    yield ing
    ing._reset_for_tests()


def _am(sym, minute_s, v=1):
    ing.on_am(sym, {"t": minute_s * 1000, "o": 1, "h": 1, "l": 1, "c": 1, "v": v})


def test_the_forwarder_waits_longer_than_the_follower_s_own_forward():
    assert ing.FLUSH_TIMEOUT_S > bars_api_roles.FORWARD_TIMEOUT_S


def test_an_unanswered_push_is_sent_again_as_is_never_merged(fwd):
    _am("AAA", T0)
    p = ing.next_payload()
    ing.push_failed(p)                                   # timed out: the tier may have applied it
    _am("BBB", T0)                                       # new rows meanwhile
    again = ing.next_payload()
    assert again is p and again["seq"] == p["seq"] and again["rows"] == p["rows"]
    assert [r[0] for r in again["rows"]] == ["AAA"]      # BBB rides the NEXT seq, not this one
    assert ing.push_answered(again, {"accepted": 1}) is True
    nxt = ing.next_payload()
    assert nxt["seq"] == p["seq"] + 1 and [r[0] for r in nxt["rows"]] == ["BBB"]


def test_a_duplicate_answer_acknowledges_the_push(fwd):
    p = ing.next_payload()
    ing.push_failed(p)
    assert ing.push_answered(ing.next_payload(), {"accepted": 0, "duplicate": True}) is True
    assert ing.status()["epoch_flushes"] == 1 and ing.next_payload()["seq"] == 2


def test_an_in_progress_answer_keeps_the_push_and_acknowledges_nothing(fwd):
    p = ing.next_payload()
    assert ing.push_answered(p, {"accepted": 0, "in_progress": True}) is False
    assert ing.status()["epoch_flushes"] == 0 and ing.next_payload() is p


def test_a_refused_push_returns_its_rows_to_the_next_one(fwd):
    _am("AAA", T0)
    p = ing.next_payload()
    ing.push_failed(p, status=422)                       # the same bytes would be refused forever
    q = ing.next_payload()
    assert q is not p and [r[0] for r in q["rows"]] == ["AAA"]


def test_a_new_epoch_drops_the_old_epoch_s_pending_push(fwd):
    _am("AAA", T0)
    p = ing.next_payload()
    ing.push_failed(p)
    ing.mark_connected(now_ms=(T0 + 400) * 1000)
    q = ing.next_payload()
    assert q is not p and q["epoch_ms"] != p["epoch_ms"] and q["seq"] == 1


def test_a_push_carries_the_newest_rows_first_and_a_capped_one_no_watermark(fwd, monkeypatch):
    for k in range(3):
        _am("AAA", T0 + 300 * k)
    p = ing.take_payload(max_rows=2)
    assert sorted(r[1] for r in p["rows"]) == [T0 + 300, T0 + 600]      # the newest two
    assert p["watermark_ms"] is None                                     # buckets were left behind
    ing.push_answered(p, {"accepted": 2})
    q = ing.take_payload(max_rows=2)
    assert [r[1] for r in q["rows"]] == [T0] and q["watermark_ms"] == (T0 + 600) * 1000   # complete: the proof moves


def test_the_cap_is_on_by_default():
    assert 0 < ing.PUSH_MAX_ROWS


# ── the tier (bars-api leader side) ────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def tier(monkeypatch, tmp_path):
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    writes = []

    def _put(tf, by):
        n = sum(len(v) for v in by.values())
        writes.append(n)
        return n
    monkeypatch.setattr(bars_sqlite, "put_bars_many", _put)
    db = sqlite3.connect(str(tmp_path / "bars.db"), check_same_thread=False)
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: db)
    bls._reset_for_tests()
    bls._applying.clear()
    yield bls, writes
    bls._reset_for_tests()
    bls._applying.clear()


FFB = 1_000_000_200_000


def _push(seq, epoch=1_000_000_000_000, rows=None, as_is=True):
    rows = [["AAA", FFB // 1000, 1, 2, 1, 2, 20]] if rows is None else rows
    p = {"epoch_ms": epoch, "seq": seq, "first_full_bucket_ms": FFB, "watermark_ms": FFB, "rows": rows}
    if as_is:
        p["resend_as_is"] = True
    return bls.ingest(p)


def test_the_forwarder_declares_it_resends_as_is(fwd):
    assert ing.next_payload()["resend_as_is"] is True


def test_an_older_forwarder_s_repeat_seq_is_applied_never_dropped(tier):
    """A mixed deploy: an old forwarder merges new rows under an unacknowledged seq after a failure. Without its
    `resend_as_is` the tier applies them, as before (answering a duplicate would drop them)."""
    store, writes = tier
    assert _push(1, as_is=False)["accepted"] == 1
    out = _push(1, as_is=False, rows=[["BBB", FFB // 1000, 1, 2, 1, 2, 20]])
    assert out.get("duplicate") is not True and out["accepted"] == 1 and writes == [1, 1]


def test_the_same_epoch_and_seq_is_applied_once(tier):
    store, writes = tier
    assert _push(1)["accepted"] == 1
    again = _push(1)
    assert again["duplicate"] is True and again["accepted"] == 0
    assert writes == [1]                                  # written once
    assert _push(2)["accepted"] == 1 and writes == [1, 1]
    assert _push(1)["duplicate"] is True                 # an older seq of this epoch too


def test_a_new_epoch_starts_its_own_count(tier):
    store, writes = tier
    _push(1)
    _push(2)
    out = _push(1, epoch=2_000_000_000_000)
    assert out.get("duplicate") is not True and out["accepted"] == 1


def test_a_resend_of_a_push_still_being_applied_is_answered_in_progress(tier, monkeypatch):
    store, writes = tier
    entered, release = threading.Event(), threading.Event()
    real = store._write_rows

    def _slow(tf, rows):
        entered.set()
        release.wait(10)
        return real(tf, rows)
    monkeypatch.setattr(store, "_write_rows", _slow)
    first = []
    t = threading.Thread(target=lambda: first.append(_push(1)))
    t.start()
    assert entered.wait(10)
    assert _push(1) == {"accepted": 0, "in_progress": True, "epoch_ms": 1_000_000_000_000}
    release.set()
    t.join(10)
    assert first[0]["accepted"] == 1 and _push(1)["duplicate"] is True


# ── review of #3490: F1 (a seq is never reused for different rows), N1 (the oldest are not starved) ─────────────────
def test_f1_an_applied_push_whose_resend_is_refused_never_hides_the_next_push_s_rows(fwd, tier):
    store, writes = tier
    _am("AAA", T0)
    p = ing.next_payload()
    assert store.ingest(p)["accepted"] == 1             # applied on the tier...
    ing.push_failed(p)                                   # ...but the answer was lost
    again = ing.next_payload()
    assert again is p
    ing.push_failed(again, status=422)                   # the resend is refused: its rows go back to dirty
    _am("BBB", T0)
    q = ing.next_payload()
    assert q["seq"] != p["seq"]                          # a NEW payload, a new seq
    out = store.ingest(q)
    assert out.get("duplicate") is not True and out["accepted"] == 2      # AAA again and BBB: written
    assert writes == [1, 2]
    ing.push_answered(q, out)
    assert store._state["watermark_ms"] == q["watermark_ms"]              # the proof moved with WRITTEN rows


def test_f1_every_payload_built_gets_its_own_seq_and_an_epoch_starts_at_one(fwd):
    a = ing.take_payload()
    b = ing.take_payload()                               # e.g. after a refused push
    assert b["seq"] == a["seq"] + 1 and b["acked"] == 0
    ing.mark_connected(now_ms=(T0 + 400) * 1000)
    c = ing.take_payload()
    assert c["seq"] == 1 and c["acked"] == 0 and ing.status()["epoch_flushes"] == 0


def test_f1_a_seq_gap_in_a_known_epoch_is_harmless(tier):
    store, writes = tier
    assert _push(1)["accepted"] == 1
    assert _push(4)["accepted"] == 1                     # 2 and 3 were never acknowledged anywhere
    assert writes == [1, 1]


def test_f1_a_new_epoch_resyncs_only_when_pushes_were_acknowledged_elsewhere(tier):
    store, writes = tier
    p = {"epoch_ms": 5, "seq": 3, "acked": 0, "first_full_bucket_ms": FFB, "watermark_ms": FFB,
         "rows": [["AAA", FFB // 1000, 1, 2, 1, 2, 20]], "resend_as_is": True}
    assert store.ingest(p)["accepted"] == 1              # unacknowledged sends before it: no missed start
    q = dict(p, epoch_ms=6, seq=4, acked=2)
    assert store.ingest(q).get("resync") is True         # acknowledged by a process before this one
    old = {k: v for k, v in q.items() if k not in ("acked", "resend_as_is")}
    old.update(epoch_ms=7, seq=2)
    assert store.ingest(old).get("resync") is True       # an older forwarder: seq was acked + 1, as before


def test_n1_a_capped_push_keeps_a_share_for_the_oldest_buckets(fwd, monkeypatch):
    monkeypatch.setattr(ing, "PUSH_OLDEST_SHARE", 0.25)
    for k in range(8):
        _am("AAA", T0 + 300 * k)
    p = ing.take_payload(max_rows=4)
    got = sorted(r[1] for r in p["rows"])
    assert T0 in got and T0 + 300 * 7 in got and len(got) == 4 and p["watermark_ms"] is None
