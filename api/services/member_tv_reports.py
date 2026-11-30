"""H7 (2026-11-29) -- COMPARE WITH TRADINGVIEW YOURSELF: a member's own reading, filed as a capture request.

On Inspect a bar a member pastes TradingView's value for a variable on the pinned bar. UCT says AGREE or DISAGREE
by ONE rule (`compare`, mirrored by the browser's `inspect/tvCompare.js`, both railed on the same cases file
`inspect/tvCompareCases.json`):

    EQUAL TO THE DISPLAYED PRECISION. The number of decimals TradingView displayed is the number of decimals in
    what the member pasted. UCT's value is rounded to that many decimals (half away from zero, on the exact
    stored value: JavaScript's `toFixed`) and compared with the pasted number. Equal is agree; anything else is
    disagree. A paste that is not one plain number (a thousands comma, a TradingView minus sign and spaces are
    read; anything else is refused) is never compared.

A DISAGREEMENT IS FILED (`file_report`), and only a disagreement: the server recomputes the rule and refuses to
file a pair that agrees. What is filed is a CAPTURE REQUEST for the evidence queue: the script's source sha256 (the
G10 identity, `tv_capture_verdict`; never the script), the ledger lane, the chart's symbol and timeframe, the bar,
the variable's name, UCT's value and the pasted value. ⛔ IT IS NEVER A VERDICT: it is marked ``member-reported``
in its own table (``origin`` is CHECKed to that one word), it is not a row of the evidence ledger, and
`tv_capture_verdict.verdict_for` never reads it. The tv-verdict answer carries the count BESIDE the ledger's
state (``memberReported``), so a member report can neither make a script MATCH nor stop one matching. The owner's
capture rig grades it, and only a graded capture goes in the ledger.

PRIVACY: keyed by the reporting member's id, so it leaves with them (`user_definitions_erasure.MEMBER_TABLES`). The
admin list shows how many members reported, never who.
"""
from __future__ import annotations

import contextlib
import math
import re
import time
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Iterable, Optional

from api.services import user_definitions as ud

ORIGIN = "member-reported"
LANES = ("production", "runtime-on")
MAX_DECIMALS = 10
PER_MEMBER_PER_DAY = 30

_SCHEMA = """
CREATE TABLE IF NOT EXISTS member_tv_reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT    NOT NULL,
  source_sha256 TEXT    NOT NULL,
  alt_sha256    TEXT,
  lane          TEXT    NOT NULL,
  symbol        TEXT    NOT NULL,
  tf            TEXT    NOT NULL,
  bar_time      TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  uct_value     REAL    NOT NULL,
  tv_value      TEXT    NOT NULL,
  decimals      INTEGER NOT NULL,
  origin        TEXT    NOT NULL CHECK (origin = 'member-reported'),
  created_at    INTEGER NOT NULL,
  UNIQUE (user_id, source_sha256, lane, symbol, tf, bar_time, name)
);
CREATE INDEX IF NOT EXISTS idx_member_tv_reports_sha ON member_tv_reports(source_sha256, lane);
CREATE INDEX IF NOT EXISTS idx_member_tv_reports_alt ON member_tv_reports(alt_sha256, lane);
"""

_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_NUMBER = re.compile(r"^[+-]?(?:\d+(?:\.(\d*))?|\.(\d+))$")
_SYMBOL = re.compile(r"^[A-Za-z0-9.^=:_!/-]{1,32}$")
_TF = re.compile(r"^[0-9]{0,4}[A-Za-z]{0,2}$")
_BAR_TIME = re.compile(r"^(?:\d{4}-\d{2}-\d{2}|\d{9,13})$")
_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]{0,63}$")


class ReportRefused(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def read_pasted(text: Any) -> Optional[tuple[Decimal, int]]:
    """``(value, decimals)`` of what the member pasted, or None when it is not one plain number."""
    if not isinstance(text, str):
        return None
    s = text.strip().replace("−", "-").replace(",", "").replace(" ", "").replace(" ", "").replace(" ", "")
    m = _NUMBER.match(s)
    if not m:
        return None
    frac = m.group(1) if m.group(1) is not None else (m.group(2) or "")
    if len(frac) > MAX_DECIMALS:
        return None
    if s.endswith("."):
        s = s[:-1]
    return Decimal(s), len(frac)


def rounded(value: float, decimals: int) -> Optional[Decimal]:
    """UCT's value at ``decimals`` places, as `toFixed` rounds it (the exact stored double, half away from zero)."""
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) or abs(value) >= 1e21:
        return None
    return Decimal(float(value)).quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_HALF_UP)


def compare(uct_value: Any, pasted: Any) -> dict:
    """``{state: agree|disagree|unreadable|no-value, decimals, uct, tv}`` by the one rule."""
    read = read_pasted(pasted)
    if read is None:
        return {"state": "unreadable"}
    tv, d = read
    ours = rounded(uct_value, d)
    if ours is None:
        return {"state": "no-value", "decimals": d}
    return {"state": "agree" if ours == tv else "disagree", "decimals": d,
            "uct": format(ours, "f"), "tv": format(tv, "f")}


def _ensure(c) -> None:
    ud._ensure(c)
    c.executescript(_SCHEMA)


def _shas(shas: Any) -> list[str]:
    out = []
    for s in (shas or [])[:2] if isinstance(shas, (list, tuple)) else []:
        s = str(s).lower()
        if _HEX64.match(s) and s not in out:
            out.append(s)
    return out


def _need(pattern: re.Pattern, value: Any, what: str) -> str:
    v = str(value if value is not None else "").strip()
    if not pattern.match(v):
        raise ReportRefused(400, f"That is not a {what} UCT can file.")
    return v


def file_report(user_id: Any, *, shas: Any, lane: Any, symbol: Any, tf: Any, bar_time: Any, name: Any,
                uct_value: Any, tv_value: Any, now: Optional[float] = None) -> dict:
    """File one DISAGREEMENT as a member-reported capture request. Refuses an agreement (409) and anything it
    cannot read (400). The same report filed twice is one row (``filed: False`` the second time)."""
    uid = str(user_id or "")
    if not uid:
        raise ReportRefused(401, "Sign in to file this.")
    want = _shas(shas)
    if not want:
        raise ReportRefused(400, "That is not a script UCT can file.")
    if lane not in LANES:
        raise ReportRefused(400, "That is not a lane UCT can file.")
    sym = _need(_SYMBOL, symbol, "symbol").upper()
    tfv = _need(_TF, tf, "timeframe")
    when = _need(_BAR_TIME, bar_time, "bar")
    var = _need(_NAME, name, "name")
    verdict = compare(uct_value, tv_value)
    if verdict["state"] == "agree":
        raise ReportRefused(409, "These agree at the precision TradingView shows, so there is nothing to file.")
    if verdict["state"] != "disagree":
        raise ReportRefused(400, "Paste TradingView's value as one number, for example 123.45.")
    stamp = int(now if now is not None else time.time())
    with ud._WRITE_LOCK, contextlib.closing(ud._connect()) as c:
        _ensure(c)
        today = c.execute("SELECT COUNT(*) FROM member_tv_reports WHERE user_id = ? AND created_at >= ?",
                          (uid, stamp - 86400)).fetchone()[0]
        if today >= PER_MEMBER_PER_DAY:
            raise ReportRefused(429, f"You have filed {PER_MEMBER_PER_DAY} of these today. Try again tomorrow.")
        cur = c.execute(
            "INSERT OR IGNORE INTO member_tv_reports (user_id, source_sha256, alt_sha256, lane, symbol, tf, bar_time,"
            " name, uct_value, tv_value, decimals, origin, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (uid, want[0], want[1] if len(want) > 1 else None, lane, sym, tfv, when, var, float(uct_value),
             verdict["tv"], verdict["decimals"], ORIGIN, stamp))
        c.commit()
        filed = (cur.rowcount or 0) > 0
    return {"filed": filed, "origin": ORIGIN, "compare": verdict}


def member_reported(shas: Iterable[Any], lane: str) -> dict:
    """``{origin, disagree, members}`` for the scripts hashing to ``shas`` in ``lane``. Never raises: an unreadable
    store answers zero. Read beside the ledger's verdict, never into it."""
    want = _shas(list(shas or []))
    out = {"origin": ORIGIN, "disagree": 0, "members": 0}
    if not want or lane not in LANES:
        return out
    marks = ",".join("?" * len(want))
    try:
        with contextlib.closing(ud._connect()) as c:
            _ensure(c)
            row = c.execute(
                f"SELECT COUNT(*), COUNT(DISTINCT user_id) FROM member_tv_reports WHERE lane = ? AND "
                f"(source_sha256 IN ({marks}) OR alt_sha256 IN ({marks}))", (lane, *want, *want)).fetchone()
    except Exception:  # noqa: BLE001 -- the verdict answer never fails on this count
        return out
    return {**out, "disagree": int(row[0] or 0), "members": int(row[1] or 0)}


def capture_requests(limit: int = 200) -> list[dict]:
    """The evidence queue's member-reported requests: one per (script, lane, symbol, timeframe, bar), with how many
    members reported it and which variables. Status ``MEMBER_REPORTED``: the owner's rig captures it; nothing here
    is a verdict. No member id."""
    with contextlib.closing(ud._connect()) as c:
        _ensure(c)
        rows = c.execute(
            "SELECT source_sha256, lane, symbol, tf, bar_time, COUNT(DISTINCT user_id) AS members,"
            " GROUP_CONCAT(DISTINCT name) AS names, MAX(created_at) AS last_at FROM member_tv_reports"
            " GROUP BY source_sha256, lane, symbol, tf, bar_time ORDER BY members DESC, last_at DESC LIMIT ?",
            (max(1, min(int(limit or 200), 1000)),)).fetchall()
    return [{"sourceSha256": r["source_sha256"], "lane": r["lane"], "symbol": r["symbol"], "tf": r["tf"],
             "barTime": r["bar_time"], "members": int(r["members"]), "names": sorted((r["names"] or "").split(",")),
             "lastAt": int(r["last_at"]), "origin": ORIGIN, "status": "MEMBER_REPORTED"} for r in rows]
