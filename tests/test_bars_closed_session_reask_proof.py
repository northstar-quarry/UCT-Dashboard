"""A provider re-ask AFTER a closed session proves that session, even when the series was touched since the close.

⛔ MEASURED ON PRODUCTION, Saturday 2026-12-12: `GET /api/bars/AEHR?tf=5&bars=300&session=eth` answered
`tail_status: unverified, verified_through: null, Retry-After: 3-5` all weekend (served `sqlite` from the tier). AEHR's
Friday tail was 19:50, one bucket short of the 19:55 final bucket: the name simply did not print 19:55-20:00. Quiet names
whose series nobody had touched since Friday night (GDX, same 19:50 tail) read `current`, proven through 20:00.

Why: a provider answer proves "nothing newer" only as far as the provider had PUBLISHED (review #2732,
`bars_fetch._heal_intraday_tail`), so after the close every proof of Friday is Friday 20:00, however late it was asked.
The store judged a proof against `proof_floor` (the wall-clock instant of the series' last DELETE) by that VALUE. A delete
on Saturday morning therefore voided every later re-ask too: the heal fired (once per cooldown, per process), the
provider answered, the proof was refused, `_needs_fresh` re-asked two minutes later, forever, and every open chart polled
every 3-5 s. The client's switch hold waited its whole 4 s hang guard for a proof that could not arrive.

Now the store keeps WHEN a proof was asked (`verified_checked_at`) and voids a proof whose ASK predates the floor (the
seal's rule). Rails:
  R1  the PROD shape: a post-close delete, then the member's re-ask -> verified through 20:00, `current`, no Retry-After,
      persisted across a restart, and `_needs_fresh` stops re-asking (the bounded half: one proof, then quiet);
  R2  a whole-store floor (snapshot install) after the close: the same;
  C1  CONTROL: a proof ASKED before the delete, flushed after it, stays void (the floor still means what it meant);
  C2  CONTROL: a delete after the re-ask voids it again;
  C3  CONTROL: a proof with no ask instant (every caller before this change) is judged by its value, as before;
  C4  a store whose series_meta predates the column reads and heals it on the next flush.
"""
from __future__ import annotations

import sqlite3
import time as _real_time
import types
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch as bf
from api.services import bars_sqlite as bs

ET = ZoneInfo("America/New_York")


def et(y, mo, d, h=0, mi=0, s=0) -> int:
    return int(datetime(y, mo, d, h, mi, s, tzinfo=ET).timestamp())


FRI_1950 = et(2026, 12, 11, 19, 50)      # AEHR's last print: one 5m bucket short of the 19:55 final bucket
FRI_2000 = et(2026, 12, 11, 20, 0)       # the extended session's close: the most any proof of Friday can reach
SAT_0200 = et(2026, 12, 12, 2, 0)
SAT_0231 = et(2026, 12, 12, 2, 31)       # something deleted rows of the series (the proof floor)
SAT_1008 = et(2026, 12, 12, 10, 8)       # a member opens the chart: the extended-completeness re-ask
SAT_1100 = et(2026, 12, 12, 11, 0)


@pytest.fixture
def clock(tmp_path, monkeypatch):
    """A private bars.db, and ONE frozen clock for the fetch layer and the store (floors are wall-clock instants)."""
    now = {"t": float(SAT_0200)}
    for mod in (bf, bs):
        attr = "_time" if mod is bf else "time"
        fake = types.SimpleNamespace(**{k: getattr(_real_time, k) for k in dir(_real_time) if not k.startswith("__")})
        fake.time = lambda: now["t"]
        monkeypatch.setattr(mod, attr, fake)

    class _DT(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromtimestamp(now["t"], tz)

        @classmethod
        def utcnow(cls):
            return datetime.utcfromtimestamp(now["t"])
    monkeypatch.setattr(bf, "datetime", _DT)
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setattr(bf, "_ext_completeness_attempt", {})
    monkeypatch.setattr(bf, "_completeness_attempt", {})
    monkeypatch.delenv("BARS_LIVE_COVERAGE_ENABLED", raising=False)
    bs.bump_db_epoch()
    bs.init_db()
    bs.reset_meta_state_for_tests()
    with bf._tail_verified_lock:
        bf._tail_verified.clear()
    bf.set_request_interactive(False)
    yield now
    bf.set_request_interactive(False)
    bs.reset_meta_state_for_tests()
    bs.bump_db_epoch()
    with bf._tail_verified_lock:
        bf._tail_verified.clear()


def _friday_session():
    """AEHR 5m, Friday 16:00-19:50 ET (no print 19:55-20:00), and a stray row from earlier that day."""
    rows = [{"t": t, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0, "v": 100}
            for t in range(et(2026, 12, 11, 16, 0), FRI_1950 + 1, 300)]
    stray = et(2026, 12, 11, 9, 30)
    rows.append({"t": stray, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0, "v": 100})
    bs.put_bars("AEHR", "5", rows, date_tf=False)
    return stray


def _member_reask(monkeypatch, clock, at):
    """The interactive tail repair at `at`: the provider answers (nothing newer than the stored tail), the market's
    publication watermark is Friday's close. The real `_heal_intraday_tail`, the real store."""
    clock["t"] = float(at)

    def _delta(ticker, tf, last_ts, status=None, tail_only=False):
        clock["t"] += 0.4                                      # the provider call takes a moment
        status["ok"] = True
        return []
    monkeypatch.setattr(bf, "_delta_intraday", _delta)
    monkeypatch.setattr(bf, "market_published_through", lambda now=None: FRI_2000)
    bf._heal_intraday_tail("AEHR", "5", FRI_1950, tail_only=True)


def _restart():
    """What a process restart forgets (queued proofs, floors in memory, connections): the store must say it alone."""
    bs.flush_meta()
    bs.reset_meta_state_for_tests()
    with bf._tail_verified_lock:
        bf._tail_verified.clear()
    bs.bump_db_epoch()


def _router_answer():
    from api.routers import bars as br
    payload = {"ticker": "AEHR", "tf": "5", "bars": [{"t": FRI_1950}]}
    headers = br._apply_tail_status(payload, "AEHR", "5", "eth")
    return payload, headers


# ── R1: the production shape ─────────────────────────────────────────────────────────────────────────────────────

def test_R1_PROD_a_reask_after_a_post_close_delete_proves_the_closed_session(monkeypatch, clock):
    stray = _friday_session()
    clock["t"] = float(SAT_0231)
    assert bs.delete_rows("AEHR", "5", [stray]) == 1           # a series delete after the close: the proof floor
    _member_reask(monkeypatch, clock, SAT_1008)

    assert bs.series_meta("AEHR", "5")["verified_through"] == FRI_2000
    st = bf.intraday_tail_status("AEHR", "5", FRI_1950, now=clock["t"], session="eth")
    assert st["tail_status"] == "current" and not st.get("tolerance_unproven")
    payload, headers = _router_answer()
    assert payload["tail_status"] == "current" and "Retry-After" not in headers and "retry_after" not in payload

    _restart()                                                  # persisted with its ask instant, not just in memory
    assert bs.series_meta("AEHR", "5")["verified_through"] == FRI_2000
    payload, headers = _router_answer()
    assert payload["tail_status"] == "current" and "Retry-After" not in headers


def test_R1b_once_proven_the_member_path_stops_reasking(monkeypatch, clock):
    """The bounded half: one provider proof, then `_needs_fresh` is quiet for this tail (it re-asked every
    `_EXT_COMPLETENESS_COOLDOWN` per process, all weekend, while every proof was refused)."""
    stray = _friday_session()
    clock["t"] = float(SAT_0231)
    bs.delete_rows("AEHR", "5", [stray])
    _member_reask(monkeypatch, clock, SAT_1008)
    _restart()
    clock["t"] = float(SAT_1100)
    monkeypatch.setattr(bf, "_ext_completeness_attempt", {})    # no cooldown in the way: only the proof can say no
    bf.set_request_interactive(True)
    assert bf._needs_fresh(FRI_1950, "5", "AEHR") is False


def test_R1c_CONTROL_the_same_tail_unproven_is_still_reasked(clock):
    """The rail above can fail: with no proof the interactive ask DOES escalate."""
    _friday_session()
    clock["t"] = float(SAT_1100)
    bf.set_request_interactive(True)
    assert bf._needs_fresh(FRI_1950, "5", "AEHR") is True


# ── R2: a whole-store floor after the close ──────────────────────────────────────────────────────────────────────

def test_R2_a_reask_after_a_post_close_store_floor_proves_the_closed_session(monkeypatch, clock):
    _friday_session()
    _member_reask(monkeypatch, clock, SAT_0200)                  # proven once, Friday night
    bs.flush_meta()
    clock["t"] = float(SAT_0231)
    bs.bump_store_floor("test: a snapshot install after the close")
    assert bs.series_meta("AEHR", "5")["verified_through"] is None
    _member_reask(monkeypatch, clock, SAT_1008)
    assert bs.series_meta("AEHR", "5")["verified_through"] == FRI_2000
    _restart()
    assert bs.series_meta("AEHR", "5")["verified_through"] == FRI_2000


# ── controls: the floor still voids what it must ────────────────────────────────────────────────────────────────

def test_C1_CONTROL_a_proof_asked_before_the_delete_and_flushed_after_it_stays_void(clock):
    stray = _friday_session()
    clock["t"] = float(SAT_0231)
    bs.delete_rows("AEHR", "5", [stray])
    bs.record_verified("AEHR", "5", FRI_2000, SAT_0200)        # a heal in flight across the delete
    assert bs.series_meta("AEHR", "5")["verified_through"] is None
    _restart()
    assert bs.series_meta("AEHR", "5")["verified_through"] is None


def test_C2_CONTROL_a_delete_after_the_reask_voids_it_again(monkeypatch, clock):
    stray = _friday_session()
    _member_reask(monkeypatch, clock, SAT_0231)
    bs.flush_meta()
    assert bs.series_meta("AEHR", "5")["verified_through"] == FRI_2000
    clock["t"] = float(SAT_1008)
    bs.delete_rows("AEHR", "5", [stray])
    assert bs.series_meta("AEHR", "5")["verified_through"] is None
    _restart()
    assert bs.series_meta("AEHR", "5")["verified_through"] is None
    payload, headers = _router_answer()
    assert payload["tail_status"] == "unverified" and "Retry-After" in headers


def test_C3_CONTROL_a_proof_without_its_ask_instant_is_judged_by_its_value(clock):
    stray = _friday_session()
    clock["t"] = float(SAT_0231)
    bs.delete_rows("AEHR", "5", [stray])
    bs.record_verified("AEHR", "5", FRI_2000)                  # the pre-change reading: asked AT the value
    assert bs.series_meta("AEHR", "5")["verified_through"] is None
    bs.record_verified("AEHR", "5", float(SAT_1008))           # a value past the floor still proves, as before
    assert bs.series_meta("AEHR", "5")["verified_through"] == float(SAT_1008)


# ── C4: a store from before the column ───────────────────────────────────────────────────────────────────────────

def test_C4_a_store_without_the_column_reads_and_heals_it(monkeypatch, clock):
    _friday_session()
    c = sqlite3.connect(bs._DB_PATH)
    info = [r for r in c.execute("PRAGMA table_info(series_meta)") if r[1] != "verified_checked_at"]
    cols = [r[1] for r in info]
    col_sql = ", ".join(f"{name} {typ}{' NOT NULL' if notnull else ''}{'' if dflt is None else ' DEFAULT ' + str(dflt)}"
                        for _cid, name, typ, notnull, dflt, _pk in info)
    c.execute(f"CREATE TABLE sm_old ({col_sql}, PRIMARY KEY (ticker, tf)) WITHOUT ROWID")
    c.execute(f"INSERT INTO sm_old ({', '.join(cols)}) SELECT {', '.join(cols)} FROM series_meta")
    c.execute("DROP TABLE series_meta")
    c.execute("ALTER TABLE sm_old RENAME TO series_meta")
    c.commit()
    c.close()
    bs.bump_db_epoch()
    assert bs.series_meta("AEHR", "5")["verified_through"] is None          # reads (no column, no proof)
    _member_reask(monkeypatch, clock, SAT_1008)
    _restart()                                                               # the flush adds the column and persists
    assert bs.series_meta("AEHR", "5")["verified_through"] == FRI_2000
