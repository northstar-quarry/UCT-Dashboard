"""MD-1 kind `filings.blackline` (owner: terminal-data, data wave 16) — what changed between a company's last two filings.

The FIL terminal function: for one company, its two most recent original 10-K (or 10-Q) filings, the comparable sections of
each (risk factors; MD&A) and a paragraph-level comparison: how many paragraphs were added, removed, changed (and how many of
those only in years, dates or figures), moved and unchanged, with the added and removed paragraphs' own words. Over the
answer of `GET /api/research/blackline/{sym}` (`api/services/filing_blackline.py`), with the route's own field names.

⛔ ONLY THE COMPARISON THE SERVER ALREADY HOLDS, NEVER AN SEC REQUEST (MD-1 §5). On a miss the route QUEUES a refresh on its
own worker (a submissions read and two documents from SEC EDGAR) and says `pending`. This adapter reads through
`filing_blackline_held.held_blackline`, the service's own cache entry under its own key and expiry, and never queues.
Nothing held is `unavailable`; a held "no such filer" or failed refresh is said as the route says it. provider_calls is
always 0.

THE SWITCH IS THE ROUTE'S: while `FILING_BLACKLINE_ENABLED` is off the route answers 404 and this read is `unavailable`.
A section that could not be located carries no counts and is never "no changes".

THE CUT IS STATED: at most `rows` added and `rows` removed paragraphs per section, each cut to its first characters; the
counts are always whole.

TIME (MD-1 §3): `as_of` is the newer filing's filing day (the data's own date); when UCT read the filings rides beside it
(`read_at`), never the time of the read. freshness `periodic`.

MODEL-ISOLATED (ADR-005; when in doubt, isolate): the licensing register
(docs/terminal-research/09-security-licensing-cost/licensing-register.md) row T-83 lists SEC EDGAR filings as public domain for
all seven uses, so the register itself clears this text for a model provider; this kind is still isolated as the builder's
default for the Terminal waves, and lifting that is the integrator's decision, not taken here. Shown to the member only; the
capability is local-only.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata.short_interest import _day, day_as_of
from api.services.uct_agent.marketdata.stock_stats_read import clean_symbol

KIND = "filings.blackline"
SOURCE = "uct-filing-blackline"
FORMS = ("10-K", "10-Q")                        # filing_blackline.FORMS (a rail pins the two)
DEFAULT_FORM = "10-K"
DEFAULT_ROWS = 3
MAX_ROWS = 10
PARAGRAPH_CHARS = 400
COUNT_KEYS = ("added", "removed", "changed", "boilerplate_changed", "moved", "unchanged", "older_paragraphs", "newer_paragraphs")

NOTE_WHAT = ("what changed between {symbol}'s two most recent original {form} filings as UCT compared them for the FIL panel: "
             "{newer} against {older}, section by section, paragraph by paragraph. A comparison of the filings' own words, not "
             "a summary and not advice")
NOTE_AS_OF = ("`as_of` is the newer filing's filing day ({day}); UCT read the two filings at {at} (UCT's own time). It is never "
              "the time of the read")
NOTE_BOILERPLATE = "a changed paragraph whose only differences are years, dates or figures is counted as boilerplate, and still counted as changed"
NOTE_CUT = "{section}: {added} added and {removed} removed paragraphs are held and at most {shown} of each are returned, each cut to its first {chars} characters"
NOTE_SECTION = "{section}: {reason}"
NOTE_PARTIAL = "not every section could be compared: {sections}"
NOTE_NOT_FOUND = "UCT could not compare {symbol}'s {form} filings: {detail}. That is not the same as no changes"
NOTE_REFRESH_FAILED = ("the last attempt to read {symbol}'s {form} filings failed ({detail}), and this read never tries again. That "
                       "is not the same as no changes")
NOTE_UNLOCATED = ("both {form} filings were read but none of their sections could be located, so nothing is compared. That is "
                  "not the same as no changes")
NOTE_OFF = ("filing comparison is switched off on this server (FILING_BLACKLINE_ENABLED is not on), so nothing is read. That is "
            "not the same as no changes")
NOTE_NOT_HELD = ("{symbol}'s {form} comparison is not held on this server (it is worked out in the background the first time FIL "
                 "is opened for it, and kept for half a day), and this read never asks the SEC. That is not the same as no "
                 "changes. Open FIL for {symbol} in UCT, then ask again in a minute")
NOTE_FAILED = "the filing comparison read failed; nothing is stated. That is not the same as no changes"


def validate(params: dict) -> Optional[str]:
    """Pure parameter check, run by the gateway BEFORE admission."""
    if not isinstance(params, dict):
        return "the request must be an object"
    if clean_symbol(params.get("symbol")) is None:
        return "`symbol` must be one US stock ticker"
    f = params.get("form", DEFAULT_FORM)
    if f is not None and f not in FORMS:
        return f"`form` must be one of {', '.join(FORMS)}"
    n = params.get("rows", DEFAULT_ROWS)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_ROWS:
        return f"`rows` must be a whole number from 1 to {MAX_ROWS}"
    return None


def held_answer(sym: str, form: str) -> Optional[dict]:
    """READ ONLY: `filing_blackline_held.held_blackline` (the service's cache entry; never queues, never asks the SEC)."""
    from api.services import filing_blackline_held
    return filing_blackline_held.held_blackline(sym, form)


def _epoch(v) -> Optional[str]:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v <= 0:
        return None
    return env.utc_iso(datetime.fromtimestamp(float(v), tz=timezone.utc))


def _cite(c: Any) -> Optional[dict]:
    if not isinstance(c, dict):
        return None
    return {"form": c.get("form"), "accession": c.get("accession"), "filing_date": _day(c.get("filing_date")),
            "report_date": _day(c.get("report_date")), "url": c.get("url") if isinstance(c.get("url"), str) else None}


def _text(t) -> Optional[str]:
    if not isinstance(t, str):
        return None
    t = " ".join(t.split())
    return t if len(t) <= PARAGRAPH_CHARS else t[:PARAGRAPH_CHARS].rstrip() + "..."


def _section(s: dict, rows: int, notes: list) -> dict:
    label = s.get("label") if isinstance(s.get("label"), str) else str(s.get("key"))
    out = {"key": s.get("key"), "label": label, "state": s.get("state")}
    if s.get("state") != "ok" or not isinstance(s.get("counts"), dict):
        out.update(counts=None, reason=s.get("reason") if isinstance(s.get("reason"), str) else None)
        if out["reason"]:
            notes.append(NOTE_SECTION.format(section=label, reason=out["reason"]))
        return out
    c = s["counts"]
    out["counts"] = {k: (c.get(k) if isinstance(c.get(k), int) and not isinstance(c.get(k), bool) else None) for k in COUNT_KEYS}
    paras = [p for p in s.get("paragraphs") or [] if isinstance(p, dict)]
    added = [_text(p.get("text")) for p in paras if p.get("kind") == "added"]
    removed = [_text(p.get("text")) for p in paras if p.get("kind") == "removed"]
    out["added"] = [t for t in added if t][:rows]
    out["removed"] = [t for t in removed if t][:rows]
    if len(added) > rows or len(removed) > rows or any(isinstance(p.get("text"), str) and len(" ".join(p["text"].split())) > PARAGRAPH_CHARS
                                                       for p in paras if p.get("kind") in ("added", "removed")):
        notes.append(NOTE_CUT.format(section=label, added=len(added), removed=len(removed), shown=rows, chars=PARAGRAPH_CHARS))
    return out


def read_blackline(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    why = validate(params)
    if why:
        return env.unavailable(KIND, params, SOURCE, why)
    from api.services import filing_blackline
    if not filing_blackline.is_enabled():
        return env.unavailable(KIND, params, SOURCE, NOTE_OFF)
    sym, form, rows = clean_symbol(params["symbol"]), params.get("form") or DEFAULT_FORM, params.get("rows", DEFAULT_ROWS)
    try:
        got = held_answer(sym, form)
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    if not isinstance(got, dict) or got.get("state") == "pending":
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_HELD.format(symbol=sym, form=form))
    state = got.get("state")
    detail = got.get("detail") if isinstance(got.get("detail"), str) and got.get("detail") else "no reason given"
    if state == "not_found":
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_FOUND.format(symbol=sym, form=form, detail=detail))
    if state == "unavailable":
        return env.unavailable(KIND, params, SOURCE, NOTE_REFRESH_FAILED.format(symbol=sym, form=form, detail=detail))
    if state == "sections_unlocated":
        return env.unavailable(KIND, params, SOURCE, NOTE_UNLOCATED.format(form=form))
    if state not in filing_blackline.READABLE_STATES:
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    try:
        newer, older = _cite(got.get("newer")), _cite(got.get("older"))
        day = (newer or {}).get("filing_date")
        at = _epoch(got.get("fetched_at"))
        notes: list = []
        sections = [_section(s, rows, notes) for s in got.get("sections") or [] if isinstance(s, dict)]
        head = [NOTE_WHAT.format(symbol=sym, form=form, newer=f"the {form} filed {day or 'on a day it does not give'}",
                                 older=f"the one filed {(older or {}).get('filing_date') or 'on a day it does not give'}"),
                NOTE_AS_OF.format(day=day, at=at or "a time it does not give") if day else
                "`as_of` is null: the newer filing carries no filing day; never the time of the read", NOTE_BOILERPLATE]
        bad = [s["label"] for s in sections if s["state"] != "ok"]
        if bad:
            head.append(NOTE_PARTIAL.format(sections=", ".join(bad)))
        data = {"symbol": sym, "form": form, "state": state, "newer": newer, "older": older, "sections": sections, "read_at": at}
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    return env.make_envelope(KIND, params, status="ok" if state == "ok" else "partial", freshness="periodic",
                             as_of=day_as_of(day) if day else None, source=SOURCE, data=data, notes=head + notes,
                             provider_calls=0)
