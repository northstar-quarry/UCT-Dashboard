"""MD-1 kind `filings.search` (owner: terminal-data, data wave 16) — a full-text search of SEC filing paragraphs, as held.

The FSRC terminal function: a boolean, proximity, synonym and section-scoped search over the risk factors and MD&A of the
newest original 10-K and 10-Q of each company UCT has indexed, for one company or across every company indexed. Over the
answer of `GET /api/research/depth/{sym}/filing-search` (`api/services/filing_search.py`), with the route's own field names:
each hit names its company, form, accession, filing day, section and the paragraph's own words around the match.

⛔ ONLY THE PARAGRAPHS THE SERVER ALREADY HOLDS, NEVER AN SEC REQUEST (MD-1 §5). For a company with nothing indexed the route
QUEUES an index run, which reads SEC EDGAR, and it opens its store through a helper that creates it. This adapter reads
through `filing_search_held.held_search`, which opens the store READ-ONLY, runs the route's own query and never queues;
nothing indexed is `unavailable` with the store's own reason. provider_calls is always 0.

THE SWITCH IS THE ROUTE'S: while `FILING_SEARCH_ENABLED` is off the route answers 404 and this read is `unavailable`.
A query the route would refuse is refused before any read (the route's own parser, `compile_query`). No hit is said as
"no paragraph matched in the filings held", never as "the company never said it".

THE CUT IS STATED: at most `rows` hits, best match first; more matches than that are cut from the WEAK end.

TIME (MD-1 §3): `as_of` is when UCT last indexed the filings searched (the newest index time of the documents covered),
never the time of the read; each hit carries its filing day. freshness `periodic`.

MODEL-ISOLATED (ADR-005; when in doubt, isolate): the licensing register
(docs/terminal-research/09-security-licensing-cost/licensing-register.md) row T-83 lists SEC EDGAR filings and full-text search
as public domain for all seven uses, so the register itself clears these paragraphs for a model provider; this kind is still
isolated as the builder's default for the Terminal waves, and lifting that is the integrator's decision, not taken here.
Shown to the member only; the capability is local-only.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata.short_interest import _day
from api.services.uct_agent.marketdata.stock_stats_read import clean_symbol

KIND = "filings.search"
SOURCE = "uct-filing-search"
DEFAULT_ROWS = 10
MAX_ROWS = 40
MAX_QUERY_CHARS = 400                           # filing_search.MAX_QUERY_CHARS (a rail pins the two)
FORMS = ("10-K", "10-Q")                        # filing_search.FORMS
SECTIONS = ("risk", "mdna")
SNIPPET_CHARS = 400

NOTE_WHAT = ("a full-text search of the SEC filings UCT has indexed for the FSRC panel ({scope}): the risk factors and MD&A of "
             "each company's newest original 10-K and 10-Q, best match first. Each hit is the filing's own words around the "
             "match, not a summary and not advice")
NOTE_AS_OF = "`as_of` is when UCT last indexed the filings searched ({at}); never the time of the read"
NOTE_AS_OF_NONE = "`as_of` is null: the index gives no time for the filings searched (none is held); never the time of the read"
NOTE_EXPANDED = "the search also matched synonyms: {pairs}"
NOTE_PARSER = "the search's own notes: {notes}"
NOTE_CUT = "more than {shown} paragraphs matched and the best {shown} are returned: the list is cut from the WEAK end"
NOTE_NONE = ("no paragraph matched in the filings held ({docs} documents searched). That is not the same as the company never "
             "saying it: only the newest 10-K and 10-Q, and only their risk factors and MD&A, are indexed")
NOTE_OFF = ("filing search is switched off on this server (FILING_SEARCH_ENABLED is not on), so nothing is read. That is not "
            "the same as no match")
NOTE_NO_STORE = ("no filing index is held on this server, and this read never builds one. That is not the same as no match")
NOTE_NOT_INDEXED = ("{symbol}'s filings are not indexed on this server ({why}), and this read never asks the SEC or queues an "
                    "index run. That is not the same as no match. Open FSRC for {symbol} in UCT, then ask again later")
NOTE_FAILED = "the filing search read failed; nothing is stated. That is not the same as no match"


def validate(params: dict) -> Optional[str]:
    """Pure parameter check, run by the gateway BEFORE admission: the route's own query parser, never the store."""
    if not isinstance(params, dict):
        return "the request must be an object"
    q = params.get("query")
    if not isinstance(q, str) or not q.strip() or len(q) > MAX_QUERY_CHARS:
        return f"`query` must be the words to search for, at most {MAX_QUERY_CHARS} characters"
    if params.get("symbol") is not None and clean_symbol(params.get("symbol")) is None:
        return "`symbol` must be one US stock ticker, or null for every company indexed"
    if params.get("form") is not None and params.get("form") not in FORMS:
        return f"`form` must be one of {', '.join(FORMS)}, or null"
    if params.get("section") is not None and params.get("section") not in SECTIONS:
        return f"`section` must be one of {', '.join(SECTIONS)}, or null"
    n = params.get("rows", DEFAULT_ROWS)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_ROWS:
        return f"`rows` must be a whole number from 1 to {MAX_ROWS}"
    from api.services import filing_search
    try:
        filing_search.compile_query(q)
    except filing_search.QueryError as exc:
        return f"the search words could not be read: {exc}"
    return None


def held_answer(q: str, sym: Optional[str], form: Optional[str], section: Optional[str], rows: int) -> tuple:
    """READ ONLY: `filing_search_held.held_search` (read-only store, never queues, never asks the SEC)."""
    from api.services import filing_search_held
    return filing_search_held.held_search(q, sym, form, section, rows)


def _epoch(v) -> Optional[str]:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v <= 0:
        return None
    return env.utc_iso(datetime.fromtimestamp(float(v), tz=timezone.utc))


def _snippet(s, marks) -> Optional[str]:
    if not isinstance(s, str):
        return None
    for m in marks or []:
        s = s.replace(m, "")
    s = " ".join(s.split())
    return s if len(s) <= SNIPPET_CHARS else s[:SNIPPET_CHARS].rstrip() + "..."


def read_filing_search(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    why = validate(params)
    if why:
        return env.unavailable(KIND, params, SOURCE, why)
    from api.services import filing_search
    if not filing_search.is_enabled():
        return env.unavailable(KIND, params, SOURCE, NOTE_OFF)
    sym = clean_symbol(params["symbol"]) if params.get("symbol") is not None else None
    rows = params.get("rows", DEFAULT_ROWS)
    try:
        got, how = held_answer(params["query"], sym, params.get("form"), params.get("section"), rows)
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    if how == "not_held":
        return env.unavailable(KIND, params, SOURCE, NOTE_NO_STORE)
    if how == "not_indexed":
        tr = (got or {}).get("tracked") or {}
        why = tr.get("reason") if isinstance(tr.get("reason"), str) and tr.get("reason") else (
            f"its last index attempt was {tr['state']}" if isinstance(tr.get("state"), str) else "nothing was indexed for it yet")
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_INDEXED.format(symbol=sym, why=why))
    try:
        marks = got.get("snippet_marks") or [filing_search.SNIP_OPEN, filing_search.SNIP_CLOSE]
        hits = [{"symbol": h.get("sym"), "form": h.get("form"), "accession": h.get("accession"), "filed": _day(h.get("filed")),
                 "url": h.get("url") if isinstance(h.get("url"), str) else None, "section": h.get("section"),
                 "section_label": h.get("section_label"), "snippet": _snippet(h.get("snippet"), marks)}
                for h in got.get("hits") or [] if isinstance(h, dict)]
        at = _epoch(got.get("as_of"))
        scope = f"{sym} only" if sym else "every company indexed"
        notes = [NOTE_WHAT.format(scope=scope), NOTE_AS_OF.format(at=at) if at else NOTE_AS_OF_NONE]
        exp = got.get("expanded") or {}
        if isinstance(exp, dict) and exp:
            notes.append(NOTE_EXPANDED.format(pairs="; ".join(f"{k}: {', '.join(v)}" for k, v in list(exp.items())[:6]
                                                             if isinstance(v, (list, tuple)))))
        own = [n for n in got.get("notes") or [] if isinstance(n, str) and n.strip()]
        if own:
            notes.append(NOTE_PARSER.format(notes=" ".join(own[:4])))
        if got.get("truncated"):
            notes.append(NOTE_CUT.format(shown=len(hits)))
        if not hits:
            notes.append(NOTE_NONE.format(docs=got.get("corpus_documents") if sym is None else len(got.get("documents") or [])))
        data = {"query": params["query"], "symbol": sym, "form": (got.get("scope") or {}).get("form"),
                "section": (got.get("scope") or {}).get("section"), "hits": hits, "count": len(hits),
                "cut": bool(got.get("truncated")), "indexed_at": at,
                "documents": [{"form": d.get("form"), "filed": _day(d.get("filed")), "accession": d.get("accession")}
                              for d in got.get("documents") or [] if isinstance(d, dict)],
                "corpus_documents": got.get("corpus_documents") if isinstance(got.get("corpus_documents"), int) else None}
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    return env.make_envelope(KIND, params, status="ok", freshness="periodic", as_of=at, source=SOURCE, data=data,
                             notes=notes, provider_calls=0)
