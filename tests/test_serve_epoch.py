"""The serve-code epoch of history_rev (api/services/serve_epoch.py, review of #3232).

A deploy that changes an intraday serve transform changes served rows with no stored write. The code is pinned by
digest; when it moves, `EPOCH` must rise by `STEP` and `SOURCE_SHA` take the new digest, in the same commit.
"""
from __future__ import annotations

import re

import pytest

from api.services import bar_contract
from api.services import serve_epoch as se

#: every EPOCH this repo has shipped, oldest first: EPOCH only ever rises (a browser refuses a lower history_rev).
#: Append the new value here when you bump it.
SHIPPED_EPOCHS = [0]


def test_the_pinned_digest_is_the_serve_code():
    got = se.source_digest()
    assert got == se.SOURCE_SHA, (
        "the intraday serve code changed (bars_fetch._fmt_sqlite_bars / intraday_grid.fold_for_serve and what they "
        "call, extended_session, session_calendar, market_calendar.json): served intraday rows may change with no "
        f"stored write. In the SAME commit set serve_epoch.EPOCH = {se.EPOCH + se.STEP}, SOURCE_SHA = '{got}', and "
        "append the new EPOCH to SHIPPED_EPOCHS in tests/test_serve_epoch.py.")


def test_EPOCH_only_rises_in_steps():
    assert se.EPOCH == SHIPPED_EPOCHS[-1]
    assert SHIPPED_EPOCHS == sorted(set(SHIPPED_EPOCHS))
    assert all(e % se.STEP == 0 for e in SHIPPED_EPOCHS)


def _reader(patch):
    """A file reader that serves the real files, with `patch(path, bytes) -> bytes` applied."""
    def read(path):
        return patch(path, path.read_bytes())
    return read


def test_a_change_to_a_reached_function_moves_the_digest():
    def patch(path, b):
        if path.name == "bars_fetch.py":
            return b.replace(b"def _clamp_exempt(ticker: str) -> bool:\n    return not",
                             b"def _clamp_exempt(ticker: str) -> bool:\n    return     not", 1).replace(
                b"def _clamp_exempt(ticker: str) -> bool:\r\n    return not",
                b"def _clamp_exempt(ticker: str) -> bool:\r\n    return     not", 1)
        return b
    assert se.source_digest(_reader(patch)) != se.SOURCE_SHA


@pytest.mark.parametrize("target", ["market_calendar.json", "extended_session.py", "session_calendar.py",
                                    "intraday_grid.py"])
def test_a_change_to_the_rules_or_the_calendar_moves_the_digest(target):
    def patch(path, b):
        if path.name != target:
            return b
        if target == "intraday_grid.py":                  # inside fold (reached), not in repair code
            assert b"def fold(" in b
            return b.replace(b"def fold(", b"def fold( ", 1)
        return b + b" "
    assert se.source_digest(_reader(patch)) != se.SOURCE_SHA


def test_repair_and_counter_code_does_not_move_it():
    """Not serve transforms: a queued repair is a stored write (moves history_rev itself); `_bump` is a counter."""
    def patch(path, b):
        if path.name == "intraday_grid.py":
            return re.sub(rb"def request_repair\(", b"def request_repair( ", b, count=1)
        return b
    assert se.source_digest(_reader(patch)) == se.SOURCE_SHA


def test_the_closure_reaches_the_serve_chokepoint_and_the_fold():
    src = (se._ROOT / "api" / "services" / "bars_fetch.py").read_text(encoding="utf-8")
    names = {n for n, _ in se.reached_functions(src, ("_fmt_sqlite_bars",))}
    assert {"_fmt_sqlite_bars", "_clamp_exempt", "_clamp_to_extended_session"} <= names
    src = (se._ROOT / "api" / "services" / "intraday_grid.py").read_text(encoding="utf-8")
    names = {n for n, _ in se.reached_functions(src, ("fold_for_serve",))}
    assert {"fold_for_serve", "fold", "is_aligned"} <= names and "request_repair" not in names


def test_the_epoch_reaches_every_intraday_history_rev_and_no_DWM_one(monkeypatch):
    monkeypatch.setattr(se, "EPOCH", 7 * se.STEP)
    meta = {"rev": 5, "history_rev": 100, "history_changed_from": 1795300200, "history_changed_since": 90}
    for tf in ("5", "15", "60"):
        out = bar_contract.compute("AAA", tf, None, [], store_backed=True, meta=dict(meta))
        assert out["history_epoch"] >= 7 * se.STEP and out["history_rev"] == 100 + out["history_epoch"]
        assert out["history_changed_since"] == 90 + out["history_epoch"]
    for tf in ("D", "W", "M"):
        base = bar_contract.compute("AAA", tf, None, [], store_backed=True, meta=dict(meta))
        monkeypatch.setattr(se, "EPOCH", 0)
        again = bar_contract.compute("AAA", tf, None, [], store_backed=True, meta=dict(meta))
        monkeypatch.setattr(se, "EPOCH", 7 * se.STEP)
        assert base["history_rev"] == again["history_rev"], tf
