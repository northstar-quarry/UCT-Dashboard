"""The `/api/bars` answer in two halves, so the edge can keep the CLOSED half for long (zero-network F, 2026-11-29).

WHY. The edge's shared tail (edge/bars-edge-router/tail.js) keeps a whole `/api/bars/<sym>` answer for 3-5 s, because
the forming bar in it moves. Measured 2026-11-28/29 on the cloud rig: 49% of member reads found that copy expired and
paid a full tier read (p50 78.9 ms, p100 813 ms). Nearly all of an answer is CLOSED bars that will not change unless
`history_rev` changes (docs/architecture/bar-contract.md `complete_through`): only the rows after the last complete
bucket move.

THE TWO HALVES.
  * The CLOSED half: the answer's rows up to and including `complete_t` (the row whose bucket END is the answer's
    `complete_through`), with the identity it is valid under (`history_rev`, `adj_basis`, `cache_key`). Asked of the
    tier with `split=1`, which adds `complete_t` to an otherwise unchanged full answer.
  * The TAIL half: the FULL answer the tier would give now, computed exactly as always, with every row keyed at or
    before `after` removed, plus where the full window starts (`window_start`) and how long it is (`window_len`).
    Asked with `after=<complete_t of a closed half>`. Every other field IS the full answer's (same computation), so a
    stitched answer differs from the full one in nothing but how its rows arrived.

`stitch` puts them back together and REFUSES (None) unless the result is provably the full answer: the same series
identity, the closed half still final under the tail's contract, and the closed half covering the full window's start.
A refusal is the old path (a full read), never a short or stale chart.

The edge's JS copy (edge/bars-edge-router/tail_split.js) is railed against this one by shared fixtures
(tests/test_bars_tail_split.py writes them; tail_split.test.mjs reads them).
"""
from __future__ import annotations

#: Fields the split adds; a stitched answer carries none of them.
SPLIT_FIELDS = ("complete_t", "window_start", "window_len", "after")
#: The identity a closed half is valid under. Any difference: refuse.
IDENTITY_FIELDS = ("history_rev", "adj_basis", "cache_key", "grid", "session")


def _key(t):
    """A row key comparable across D/W/M ("YYYY-MM-DD", ISO order) and intraday (unix s)."""
    if isinstance(t, str):
        return (1, t)
    try:
        return (0, int(t))
    except (TypeError, ValueError):
        return None


def complete_t(payload: dict, tf: str):
    """The `t` of the answer's row whose bucket END is `complete_through`, or None (nothing is final)."""
    ct = payload.get("complete_through") if isinstance(payload, dict) else None
    rows = payload.get("bars") if isinstance(payload, dict) else None
    if ct is None or not isinstance(rows, list) or not rows:
        return None
    from api.services.bar_contract import bucket_bounds
    grid = payload.get("grid") or ""
    for r in reversed(rows):
        if not isinstance(r, dict):
            continue
        b = bucket_bounds(tf, r.get("t"), grid)
        if b is not None and int(b[1]) == int(ct):
            return r.get("t")
        if b is not None and int(b[1]) < int(ct):
            return None                    # passed it: no row ends exactly there
    return None


def splittable(payload) -> bool:
    """Only a complete, current, ordinary full answer is split (no delta, no error, a contract, bars in it)."""
    return (isinstance(payload, dict) and isinstance(payload.get("bars"), list) and bool(payload["bars"])
            and not payload.get("no_data") and not payload.get("error") and not payload.get("delta")
            and payload.get("contract") is not None)


def with_complete_t(payload: dict, tf: str) -> dict:
    """`split=1`: the full answer unchanged, plus `complete_t` (None when nothing is final)."""
    if not splittable(payload):
        return payload
    out = dict(payload)
    out["complete_t"] = complete_t(payload, tf)
    return out


def strip_after(payload: dict, after, tf: str | None = None) -> dict:
    """`after=<t>`: the full answer with every row keyed at or before `after` removed, plus the window's shape (and,
    given `tf`, this answer's own `complete_t`, so the edge can move its closed half forward from the stitch)."""
    if not splittable(payload):
        return payload
    ak = _key(after)
    rows = payload["bars"]
    if ak is None:
        return payload
    out = dict(payload)
    out["bars"] = [r for r in rows if isinstance(r, dict) and _key(r.get("t")) is not None and _key(r.get("t")) > ak]
    out["window_start"] = rows[0].get("t") if isinstance(rows[0], dict) else None
    out["window_len"] = len(rows)
    out["after"] = after
    if tf is not None:
        out["complete_t"] = complete_t(payload, tf)
    return out


def closed_half(payload: dict):
    """What the edge keeps from a `split=1` answer: the final rows and the identity they are valid under."""
    if not splittable(payload):
        return None
    c = payload.get("complete_t")
    ck = _key(c)
    if ck is None:
        return None
    rows = [r for r in payload["bars"] if isinstance(r, dict) and _key(r.get("t")) is not None and _key(r.get("t")) <= ck]
    if not rows or rows[-1].get("t") != c:
        return None
    out = {"complete_t": c, "complete_through": payload.get("complete_through"), "rows": rows}
    for k in IDENTITY_FIELDS:
        out[k] = payload.get(k)
    return out


def stitch(closed: dict, tail: dict):
    """The full answer from a closed half and a tail half, or None when it cannot be PROVEN equal to it."""
    if not isinstance(closed, dict) or not isinstance(tail, dict) or not splittable({**tail, "bars": [0]}):
        return None
    if not isinstance(tail.get("bars"), list):
        return None
    if tail.get("after") != closed.get("complete_t"):
        return None
    for k in IDENTITY_FIELDS:
        if tail.get(k) != closed.get(k):
            return None                    # a correction, a re-adjustment, another grid: the closed rows are not these
    # the closed half must still be final under the tail's own contract (complete_through never decreases, I2)
    tct, cct = tail.get("complete_through"), closed.get("complete_through")
    if tct is None or cct is None or int(tct) < int(cct):
        return None
    n = tail.get("window_len")
    ws = _key(tail.get("window_start"))
    if not isinstance(n, int) or n <= 0 or ws is None:
        return None
    ck = _key(closed["complete_t"])
    head = []
    if ws <= ck:
        head = [r for r in closed["rows"] if ws <= _key(r.get("t")) <= ck]
    rows = head + list(tail["bars"])
    # ONE coverage check (a second copy could never be proven): the window's first row IS window_start, and the window
    # holds exactly window_len rows. A closed half that starts after the window, or has a hole, fails one of them.
    if len(rows) != n:
        return None
    if not rows or _key(rows[0].get("t")) != ws:
        return None
    out = {}
    for k, v in tail.items():
        if k in SPLIT_FIELDS:
            continue
        out[k] = rows if k == "bars" else v
    return out


def _after_value(tf: str, after: str):
    """The `after=` query value as a row key of this tf (unix s intraday, "YYYY-MM-DD" on D/W/M), or None."""
    from api.services.bar_contract import DATE_TFS
    a = str(after or "").strip()
    if not a:
        return None
    if tf in DATE_TFS:
        import re
        return a if re.fullmatch(r"\d{4}-\d{2}-\d{2}", a) else None
    try:
        return int(a)
    except ValueError:
        return None


def apply_to_response(response, tf: str, *, after: str = "", split: int = 0, since: str = "", to: str = ""):
    """The tier's `/api/bars` answer with `split=1` / `after=<t>` applied (bars_api_main `bars_route`).

    ⛔ ANY DOUBT IS THE UNCHANGED ANSWER: a delta (`since=`), a replay (`to=`), a non-200, an answer without the
    contract, an unparseable `after`, a body that cannot be read. The edge then sees no split fields and takes the
    old path, so a split can make a read faster, never different."""
    if not (after or split) or since or to:
        return response
    from api.services.bar_contract import INTRADAY_TFS
    if tf not in INTRADAY_TFS:
        return response                    # review of #3161, M1: D/W/M are never split (W/M are derived from D on read)
    if getattr(response, "status_code", 200) != 200:
        return response
    try:
        from api.services.bars_payload import PayloadResponse, payload_of
        payload = payload_of(response)
    except Exception:                      # noqa: BLE001 - an unreadable body is served as it is
        return response
    if not splittable(payload):
        return response
    if after:
        av = _after_value(tf, after)
        if av is None:
            return response
        new = strip_after(payload, av, tf)
    else:
        new = with_complete_t(payload, tf)
    out = PayloadResponse(content=new, status_code=200)
    for k, v in response.headers.items():
        if k.lower() not in ("content-length", "content-type"):
            out.headers[k] = v
    return out
