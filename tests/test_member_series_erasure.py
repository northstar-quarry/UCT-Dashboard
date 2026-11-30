"""Account deletion takes a member's own data series with it (`/data/member_series.db`).

⛔⛔ THE GAP THIS CLOSES. H1 / H2 / I1 / I3 (PR #3363) added `member_series.db`: a member's named data
series (`member_series`: the series itself, its web connector's link and fields, and its failure log --
the last failed fetch's day and reason) and every value UCT recorded for it (`member_series_points`). It
is its own SQLite file, so no statement on the account purge's auth.db connection reaches it, and the
census (`tests/test_alert_erasure.py::test_THE_CENSUS_...`) went red on master naming both tables.
`member_store_erasure.STORES` now reaches it, the way it reaches chart_iq_feedback.db, uct_agent.db and
study.db, and the deletion manifest lists it (`tools/account_deletion_manifest.py::SECOND_DATABASES`).

What this file makes impossible:
  1. A deleted member's series, connector, failure log or recorded point surviving, or ANOTHER member's
     going: both members seeded through the module's own write doors (an upload, a pushed point, a web
     connector with a recorded failure), then the account deleted the way the admin door does it
     (`purge_user_data`), then every cell of the file read.
  2. A fetch that was already in flight when the account went (or when the member deleted the series)
     writing the member's values back: a connector's fetch writes only while its series still exists.
  3. A purge that CREATES the store on a pod that never had it.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime

import pytest

from api.services import member_series as ms

GONE, STAYS = "member-series-gone-0001", "member-series-stays-0002"
TABLES = ("member_series", "member_series_points", "member_series_keys")


def at(day: str, hour: int = 22) -> datetime:
    return datetime.fromisoformat(f"{day}T{hour:02d}:00:00+00:00")


@pytest.fixture
def series_db(tmp_path, monkeypatch):
    path = tmp_path / "member_series.db"
    monkeypatch.setenv("MEMBER_SERIES_DB_PATH", str(path))
    from cryptography.fernet import Fernet
    monkeypatch.setenv("BROKER_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.delenv("BROKER_ENCRYPTION_ACTIVE_VERSION", raising=False)
    return path


def _seed(uid: str) -> None:
    import secrets
    # I4 (2026-11-30): the member's own vendor key (encrypted) goes with the account too
    ms.save_key(uid, "VENDOR", "k" + secrets.token_hex(12), host="data.example.com")
    ms.import_upload(uid, "UP", "date,value\n2026-11-02,1\n2026-11-03,2\n", now=at("2026-11-10"))
    ms.push_points(uid, "PUSHED", [{"date": "2026-11-04", "value": 3}], now=at("2026-11-10"))
    ms.connect_web(uid, "WEB", "https://example.com/v.json", fmt="json", value_field="v",
                   fetcher=lambda u: b'{"v": 4}', now=at("2026-11-10"))

    def boom(u):
        raise ms.FetchFailed("the link answered HTTP 500")
    out = ms.refresh(uid, "WEB", fetcher=boom, now=at("2026-11-11"))
    assert out["ok"] is False                                  # the failure log now holds a row of theirs


def _rows(path, uid: str) -> dict[str, int]:
    c = sqlite3.connect(path)
    try:
        return {t: c.execute(f"SELECT COUNT(*) FROM {t} WHERE user_id = ?", (uid,)).fetchone()[0] for t in TABLES}
    finally:
        c.close()


def _cells_naming(path, needle: str) -> list[str]:
    c = sqlite3.connect(path)
    try:
        out = []
        for t in TABLES:
            for row in c.execute(f"SELECT * FROM {t}"):
                out += [f"{t}: {row}" for v in row if isinstance(v, str) and needle in v]
        return out
    finally:
        c.close()


def test_deleting_an_account_erases_the_members_series_and_points_and_keeps_the_other_members(series_db):
    from api.services.journal_two import account_purge
    _seed(GONE)
    _seed(STAYS)
    before_stays = _rows(series_db, STAYS)
    # Non-vacuity: the seed reached both tables for both members, and the failure log is written.
    assert _rows(series_db, GONE) == {"member_series": 3, "member_series_points": 4, "member_series_keys": 1}
    assert before_stays == {"member_series": 3, "member_series_points": 4, "member_series_keys": 1}
    assert ms.describe(GONE, "WEB", now=at("2026-11-11")) is not None
    c = sqlite3.connect(series_db)
    assert c.execute("SELECT last_error FROM member_series WHERE user_id = ? AND name = 'WEB'",
                     (GONE,)).fetchone()[0]
    c.close()

    auth = sqlite3.connect(":memory:")
    try:
        report = account_purge.purge_user_data(GONE, auth)
    finally:
        auth.close()
    member_errors = [e for e in report["errors"] if "member_series" in e]
    assert member_errors == [], member_errors
    stores = report["member_stores"]["stores"]
    assert stores["member_series.db"]["rows_deleted"] == {"member_series": 3, "member_series_points": 4,
                                                          "member_series_keys": 1}

    assert _rows(series_db, GONE) == {"member_series": 0, "member_series_points": 0, "member_series_keys": 0}
    assert _cells_naming(series_db, GONE) == []                 # no cell anywhere still names them
    assert _rows(series_db, STAYS) == before_stays              # the other member is untouched
    assert ms.build_bars(GONE, "MY:UP", "D", 5000, now=at("2026-11-11"))["bars"] == []
    assert ms.list_series(GONE, now=at("2026-11-11")) == []
    assert [s["name"] if isinstance(s, dict) and "name" in s else s
            for s in ms.list_series(STAYS, now=at("2026-11-11"))]
    assert ms.build_bars(STAYS, "MY:UP", "D", 5000, now=at("2026-11-11"))["bars"]
    # Gone from the scheduler too: no connector of theirs is ever fetched again.
    assert all(uid != GONE for uid, _n in ms.due_connectors(at("2026-11-12")))


def test_the_member_store_purge_names_the_series_store_and_both_tables(series_db):
    from api.services import member_store_erasure as mse
    _seed(GONE)
    rep = mse.purge_user(GONE)
    assert rep["stores"]["member_series.db"]["ok"] is True, rep["stores"]["member_series.db"]
    assert {"member_series", "member_series_points"} <= set(rep["rows_deleted"])
    assert rep["rows_deleted"]["member_series_points"] == 4 and rep["rows_deleted"]["member_series"] == 3


def test_a_fetch_in_flight_when_the_series_goes_writes_nothing_back(series_db):
    """The connector thread reads the series, fetches (seconds), then writes. If the account (or the
    series) went in between, the write must find no series and record nothing."""
    from api.services import member_store_erasure as mse
    _seed(STAYS)
    ms.connect_web(GONE, "WEB", "https://example.com/v.json", fmt="json", value_field="v",
                   fetcher=lambda u: b'{"v": 4}', now=at("2026-11-10"))

    def erase_mid_fetch(url):
        mse.purge_user(GONE)                                    # the deletion lands during the fetch
        return b'{"v": 9}'
    ms.refresh(GONE, "WEB", fetcher=erase_mid_fetch, now=at("2026-11-11"))
    assert _rows(series_db, GONE) == {"member_series": 0, "member_series_points": 0, "member_series_keys": 0}

    def fail_mid_fetch(url):
        ms.delete_series(STAYS, "WEB")
        raise ms.FetchFailed("the link answered HTTP 500")
    ms.refresh(STAYS, "WEB", fetcher=fail_mid_fetch, now=at("2026-11-11"))
    c = sqlite3.connect(series_db)
    try:
        assert c.execute("SELECT COUNT(*) FROM member_series_points WHERE user_id = ? AND name = 'WEB'",
                         (STAYS,)).fetchone()[0] == 0
        assert c.execute("SELECT COUNT(*) FROM member_series WHERE user_id = ? AND name = 'WEB'",
                         (STAYS,)).fetchone()[0] == 0
    finally:
        c.close()
    assert _rows(series_db, STAYS)["member_series"] == 2        # their other series are untouched


def test_a_series_store_this_pod_never_had_is_reported_absent_and_never_created(tmp_path, monkeypatch):
    from api.services import member_store_erasure as mse
    nope = tmp_path / "never" / "member_series.db"
    monkeypatch.setenv("MEMBER_SERIES_DB_PATH", str(nope))
    rep = mse._purge_live_store(mse.BY_NAME["member_series"], GONE)
    assert rep["ok"] is True and rep.get("absent") is True, rep
    assert rep["rows_deleted"] == {"member_series": 0, "member_series_points": 0, "member_series_keys": 0}
    assert not nope.exists() and not nope.parent.exists()
