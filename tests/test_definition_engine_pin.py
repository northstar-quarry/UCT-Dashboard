"""H9: engine-version pins and upgrade diffs, on H8's nightly re-check (`definition_recheck.pin`).

CLAIMED, each by a hand-built fixture (real store, real server lane, bars built by hand, stamped engines):
  * a version's first check records the engine it was PROVED ON, and every later night keeps it;
  * an upgrade that moves a value records before / after on the recent bars, the moved bar flagged, in a sentence;
  * an upgrade that moves nothing records the recent bars, unchanged;
  * an upgrade on revised bars is NOT attributed to the engine, and offers no before / after;
  * a new version starts its own proof; the records are capped;
  * the served row carries it (`recheck.engine_pin`).
Mutation-proved: ci/mutants/g11-h4-h9.json.
"""
from __future__ import annotations

from datetime import timedelta

import pytest

from api.services import definition_recheck as dr
from api.services import user_definitions as svc
from tests.test_definition_recheck import DAYS, USER, Store, _at, _bars, _doc, _ema, _save, store  # noqa: F401

BARS = _bars(DAYS[:340])


def _night(n: int) -> float:
    return _at(DAYS[339] + timedelta(days=n), 3)


def _print(row) -> dict:
    return dr.load_print(USER, row["def_id"])["print"]


def _bump_last(monkeypatch, by: float):
    real = dr.compute_columns

    def bumped(r, window, sym, tf):
        cols, skipped = real(r, window, sym, tf)
        return {k: v[:-1] + [v[-1] + by] for k, v in cols.items()}, skipped

    monkeypatch.setattr(dr, "compute_columns", bumped)


def test_the_first_check_records_the_engine_it_was_proved_on_and_keeps_it(store):
    row = _save(_doc(_ema(10)))
    dr.recheck_one(row, now=_night(1), reader=Store(BARS), stamp=lambda k: "eng-a")
    assert _print(row)["proved_on"] == "eng-a" and _print(row)["upgrades"] == []
    dr.recheck_one(row, now=_night(2), reader=Store(BARS), stamp=lambda k: "eng-a")
    assert _print(row)["proved_on"] == "eng-a"
    dr._NOTICES.clear()
    assert dr.notices_for(USER)[row["def_id"]]["engine_pin"] == {"proved_on": "eng-a", "checked_on": "eng-a",
                                                                "upgrades": []}


def test_an_upgrade_that_moves_a_value_records_before_and_after_on_the_recent_bars(store, monkeypatch):
    row = _save(_doc(_ema(10)))
    dr.recheck_one(row, now=_night(1), reader=Store(BARS), stamp=lambda k: "eng-a")
    tail = {t: v for t, v in _print(row)["outputs"]["value"]["tail"]}
    _bump_last(monkeypatch, 1.0)
    out = dr.recheck_one(row, now=_night(2), reader=Store(BARS), stamp=lambda k: "eng-b", notify=False)
    assert out["reason"] == dr.REASON_ENGINE                     # H8's own reason class, unchanged
    fp = _print(row)
    assert fp["proved_on"] == "eng-a" and fp["engine"] == "eng-b"
    [up] = fp["upgrades"]
    assert (up["from"], up["to"], up["state"], up["reason"]) == ("eng-a", "eng-b", dr.UPGRADE_MOVED, dr.REASON_ENGINE)
    assert [r["t"] for r in up["rows"]] == [b["t"] for b in BARS[-dr.UPGRADE_BARS:]]
    last = up["rows"][-1]
    assert last["before"] == tail[BARS[-1]["t"]] and last["after"] == pytest.approx(tail[BARS[-1]["t"]] + 1.0)
    assert last["moved"] is True and not any(r["moved"] for r in up["rows"][:-1])
    assert all(r["before"] == tail[r["t"]] == r["after"] for r in up["rows"][:-1])
    words = dr.upgrade_sentence(up)
    assert words.startswith("Engine upgrade eng-a to eng-b: on the same bars, value on ")
    assert f"was {dr._fmt_v(last['before'])}, now {dr._fmt_v(last['after'])}" in words
    dr._NOTICES.clear()
    pin = dr.notices_for(USER)[row["def_id"]]["engine_pin"]
    assert pin["proved_on"] == "eng-a" and pin["checked_on"] == "eng-b" and pin["upgrades"][0]["sentence"] == words


def test_an_upgrade_that_moves_nothing_records_the_recent_bars_unchanged(store):
    row = _save(_doc(_ema(10)))
    dr.recheck_one(row, now=_night(1), reader=Store(BARS), stamp=lambda k: "eng-a")
    out = dr.recheck_one(row, now=_night(2), reader=Store(BARS), stamp=lambda k: "eng-b")
    assert out == {"status": dr.STATUS_CHECKED, "findings": []} and dr.changes_for(USER, row["def_id"]) == []
    [up] = _print(row)["upgrades"]
    assert up["state"] == dr.UPGRADE_UNCHANGED and len(up["rows"]) == dr.UPGRADE_BARS
    assert not any(r["moved"] for r in up["rows"])
    assert dr.upgrade_sentence(up) == "Engine upgrade eng-a to eng-b: re-proved on the same bars, and no recent " \
                                      "value moved."


def test_an_upgrade_on_revised_bars_is_not_attributed_to_the_engine(store):
    row = _save(_doc(_ema(10)))
    dr.recheck_one(row, now=_night(1), reader=Store(BARS), stamp=lambda k: "eng-a")
    healed = _bars(DAYS[:340], bump={335: 2.0})
    dr.recheck_one(row, now=_night(2), reader=Store(healed), stamp=lambda k: "eng-b", notify=False)
    [up] = _print(row)["upgrades"]
    assert up["state"] == dr.UPGRADE_NOT_ATTRIBUTABLE and up["rows"] == []
    assert up["reason"] == dr.REASON_DATA_REVISED and "cannot be read as the engine's change" in up["why"]


def test_a_new_version_starts_its_own_proof_and_the_records_are_capped(store):
    row = _save(_doc(_ema(10)))
    for n in range(dr.MAX_UPGRADES + 2):
        dr.recheck_one(row, now=_night(n + 1), reader=Store(BARS), stamp=lambda k, n=n: f"eng-{n}")
    fp = _print(row)
    assert fp["proved_on"] == "eng-0" and len(fp["upgrades"]) == dr.MAX_UPGRADES
    assert fp["upgrades"][-1]["to"] == f"eng-{dr.MAX_UPGRADES + 1}"
    renamed = _doc(_ema(10))
    renamed["meta"]["name"] = "Recheck me, renamed"     # a new version (no maths change, so no alert migration)
    svc.save(USER, row["def_id"], dict(renamed, id=row["def_id"]))
    row2 = svc.get(USER, row["def_id"])
    dr.recheck_one(row2, now=_night(20), reader=Store(BARS), stamp=lambda k: "eng-new")
    fp = _print(row2)
    assert fp["proved_on"] == "eng-new" and fp["upgrades"] == []
