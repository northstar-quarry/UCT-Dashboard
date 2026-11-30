"""MD-1 kind `options.oiChangeMarket` (owner: terminal-data, data wave 15) — the biggest open-interest changes across the market.

Across every underlying in UCT's own options log, between the two newest logged sessions: by stock (the net change in open
interest over the contracts present in both files, with the calls' and the puts' own change) or by contract (the single
contracts with the biggest change, either sign), for calls, puts or both. The Agent half of the bare OIC, over the same
answer as `GET /api/options-screener/oi-change` (`api/services/options_analytics/oi_market.py`), with its own field names.

⛔ ONLY THE LISTS THE SERVICE ALREADY HOLDS, NEVER A BUILD (MD-1 §5). The route's `oi_market.market_change` asks for the pair
of log files (preparing it when none is held: a listing and up to two downloads of about 50 MB) and STARTS a background
scan of both files when the lists are not held. This adapter never calls it. It reads through
`oi_market_held.held_market`, which answers from the lists already held and never prepares a pair, never starts or waits on
a build and changes no state of the service. provider_calls is always 0. A rail shows the route starting the build in the
same state.

NOTHING HELD IS SAID, NEVER "NO CHANGE": no lists held, or a failed build, is `unavailable` with its reason. A contract with
no earlier figure carries no change and is counted, never ranked; a percent with nothing to divide by is null, never 0; the
traded volume beside a contract is the EARLIER session's own and null when that file did not record volume.

THE ROUTE'S SWITCH IS RESPECTED: the route answers 404 unless OPTIONS_SCREENER_ENABLED is on; with it off this read is
`unavailable`.

TIME (MD-1 §3): `as_of` = the date of the NEWER of the two log files, as the start of that Eastern day; never today and never
the time of the read. Open interest is published the morning after the session it counts: said. The build time rides as
`data.read_at`. The read is `stale`, with a note, when the newer file held is older than the newest completed session: this
read never looks for a newer one. Every read is `historical`; the kind is DECLARED `periodic`.

MODEL-ISOLATED (ADR-005; when in doubt, isolate): the figures come from UCT's options log, a recording of the market-data
vendor's end-of-day options chain snapshot (docs/terminal-research/09-security-licensing-cost/licensing-register.md, row
T-28: member display of the options chain from that snapshot). No row of that register names the options log or
open-interest change, and no row clears these figures for a model provider (row T-14, AI processing of the vendor's numbers,
is restricted and names none of them).
⚰️ That was the class when this kind was written: T-14 is owner-authorized LA (2026-11-29); this kind stays isolated
until its own per-source PR under ADR-005's amendment.
Shown to the member only; the capability is local-only.
"""
from __future__ import annotations

from typing import Any, Optional

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata.short_interest import _day, _num, _whole, day_as_of

KIND = "options.oiChangeMarket"
SOURCE = "uct-options-log"
VIEWS = ("stocks", "contracts")              # oi_market.VIEWS (a rail pins the two)
SIDES = ("any", "call", "put")               # oi_market.SIDES
DEFAULT_ROWS = 15
MAX_ROWS = 50                                # oi_market.MAX_ROWS
SIDE_WORDS = {"any": "calls and puts", "call": "calls only", "put": "puts only"}

NOTE_WHAT = ("the biggest open-interest changes across every underlying in UCT's own options log, {view}, {side}: the log "
             "file of {session} against the one of {prior}, ranked by the size of the change either way. It says how many "
             "contracts were open, not who opened or closed them or in which direction")
NOTE_AS_OF = ("`as_of` is the date of the newer log file ({session}); it is never today and never the time of the read. Open "
              "interest is published the morning after the session it counts, so the change shown is what was opened or "
              "closed during the session of {prior}. UCT worked the lists out at {at} (UCT's own time)")
NOTE_CUT = "{matched} {what} changed and the {shown} biggest are returned: the list is cut at the SMALL end"
NOTE_NEW = ("{n} contracts are newly listed (in the newer file only): they carry no change and are counted, never ranked")
NOTE_GONE = "{n} contracts are in the earlier file only: they are counted, never ranked"
NOTE_SKIPPED = ("the two files are not consecutive sessions: {list} had no log file, so the change spans more than one "
                "session")
NOTE_NO_VOLUME = "the earlier file did not record traded volume: `volume` is null on every row, never 0"
NOTE_STALE = ("the newer log file held is {session}; the newest completed session is {expected}. This read never looks for "
              "a newer file: open OIC in UCT, then ask again")
NOTE_OFF = ("the option screener is switched off on this server (OPTIONS_SCREENER_ENABLED is not on), so nothing is read. "
            "That is not the same as no change")
NOTE_NOT_HELD = ("the market's open-interest changes are not held on this server yet (they are worked out in the background "
                 "the first time OIC is opened with no ticker), and this read never starts that work. That is not the same "
                 "as no change. Open OIC in UCT, then ask again in a minute")
NOTE_BUILD_FAILED = ("the last attempt to work out the market's open-interest changes failed ({error}), and this read never "
                     "tries again. That is not the same as no change")
NOTE_FAILED = "the open-interest change read failed; nothing is stated. That is not the same as no change"


def validate(params: dict) -> Optional[str]:
    """Pure parameter check, run by the gateway BEFORE admission. The kind takes no symbol."""
    if not isinstance(params, dict):
        return "the request must be an object"
    if params.get("view", "stocks") not in VIEWS:
        return "`view` is stocks or contracts"
    if params.get("side", "any") not in SIDES:
        return "`side` is any (calls and puts), call or put"
    n = params.get("rows", DEFAULT_ROWS)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_ROWS:
        return f"`rows` must be a whole number from 1 to {MAX_ROWS}"
    return None


def switched_on() -> bool:
    """The route's own switch (`options_screener.is_enabled`, read per call)."""
    from api.services.research import options_screener as svc
    return svc.is_enabled()


def held_answer(view: str, side: str) -> tuple[Optional[dict], str]:
    """READ ONLY: (the lists the service already holds, how), WITHOUT preparing a pair or starting a build."""
    from api.services.options_analytics import oi_market_held as svc
    return svc.held_market(view, side)


def _signed(v: Any) -> Optional[int]:
    f = _num(v)
    return int(round(f)) if f is not None else None


def _stock(r: Any) -> Optional[dict]:
    if not isinstance(r, dict) or not isinstance(r.get("symbol"), str):
        return None
    return {"symbol": r["symbol"], "contracts": _whole(r.get("contracts")), "oi": _whole(r.get("oi")),
            "prior_oi": _whole(r.get("prior_oi")), "change": _signed(r.get("change")), "change_pct": _num(r.get("change_pct")),
            "call_change": _signed(r.get("call_change")), "put_change": _signed(r.get("put_change"))}


def _contract(r: Any) -> Optional[dict]:
    if not isinstance(r, dict) or not isinstance(r.get("contract"), str) or r.get("type") not in ("call", "put"):
        return None
    return {"contract": r["contract"], "symbol": r.get("symbol") if isinstance(r.get("symbol"), str) else None,
            "expiration": _day(r.get("expiration")), "strike": _num(r.get("strike")), "type": r["type"],
            "oi": _whole(r.get("oi")), "prior_oi": _whole(r.get("prior_oi")), "change": _signed(r.get("change")),
            "change_pct": _num(r.get("change_pct")), "volume": _whole(r.get("volume"))}


def _built(v: Any) -> Optional[str]:
    from datetime import datetime, timezone
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v <= 0:
        return None
    return env.utc_iso(datetime.fromtimestamp(v, timezone.utc))


def read_oi_market(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    why = validate(params)
    if why:
        return env.unavailable(KIND, params, SOURCE, why)
    view, side, want = params.get("view", "stocks"), params.get("side", "any"), params.get("rows", DEFAULT_ROWS)
    try:
        if not switched_on():
            return env.unavailable(KIND, params, SOURCE, NOTE_OFF)
        got, how = held_answer(view, side)
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    if how == "not_held":
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_HELD)
    if how == "failed":
        error = (got or {}).get("error") if isinstance((got or {}).get("error"), str) else "no reason recorded"
        return env.unavailable(KIND, params, SOURCE, NOTE_BUILD_FAILED.format(error=str(error)[:60]))
    session, prior = (_day((got or {}).get("session")), _day((got or {}).get("prior_session"))) if isinstance(got, dict) else (None, None)
    if how != "held" or session is None or prior is None or not isinstance(got.get("rows"), list):
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    try:
        held_rows = [x for x in ((_stock if view == "stocks" else _contract)(r) for r in got["rows"]) if x]
        rows = held_rows[:want]
        matched = max(_whole(got.get("matched")) or 0, len(held_rows))
        built_at = _built(got.get("built_at"))
        skipped = [d for d in (_day(x) for x in got.get("skipped_sessions") or []) if d]
        new = got.get("new") if isinstance(got.get("new"), dict) else {}
        gone = got.get("gone") if isinstance(got.get("gone"), dict) else {}
        volume_present = got.get("volume_present") is True
        from api.services.uct_agent.marketdata.sessions import last_completed_session
        expected = str(last_completed_session())
        expected = f"{expected[:4]}-{expected[4:6]}-{expected[6:]}"
        stale = session < expected
        what = "stocks" if view == "stocks" else "contracts"
        notes = [NOTE_WHAT.format(view="by stock" if view == "stocks" else "by contract", side=SIDE_WORDS[side],
                                  session=session, prior=prior),
                 NOTE_AS_OF.format(session=session, prior=prior, at=built_at or "a time it did not record")]
        if matched > len(rows):
            notes.append(NOTE_CUT.format(matched=matched, what=what, shown=len(rows)))
        if _whole(new.get("contracts")):
            notes.append(NOTE_NEW.format(n=_whole(new.get("contracts"))))
        if _whole(gone.get("contracts")):
            notes.append(NOTE_GONE.format(n=_whole(gone.get("contracts"))))
        if skipped:
            notes.append(NOTE_SKIPPED.format(list=", ".join(skipped)))
        if view == "contracts" and not volume_present:
            notes.append(NOTE_NO_VOLUME)
        if stale:
            notes.append(NOTE_STALE.format(session=session, expected=expected))
        data = {"view": view, "side": side, "session": session, "prior_session": prior, "skipped_sessions": skipped,
                "rows": rows, "shown": len(rows), "matched": matched, "left_out": max(0, matched - len(rows)),
                "max_rows": MAX_ROWS, "underlyings": _whole(got.get("underlyings")), "compared": _whole(got.get("compared")),
                "new": {"contracts": _whole(new.get("contracts")), "oi": _whole(new.get("oi"))},
                "gone": {"contracts": _whole(gone.get("contracts")), "prior_oi": _whole(gone.get("prior_oi"))},
                "volume_present": volume_present, "volume_session": prior, "read_at": built_at,
                "refreshing": got.get("refreshing") is True}
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    return env.make_envelope(KIND, params, status="ok", freshness="historical", as_of=day_as_of(session), source=SOURCE,
                             data=data, stale=stale, notes=notes, provider_calls=0,
                             coverage={"evaluated": matched, "answered": len(rows), "dropped": max(0, matched - len(rows)),
                                       "not_computable": 0})
