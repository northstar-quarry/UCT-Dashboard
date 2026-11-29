"""READ ONLY: a full-text search of the SEC filing paragraphs this server already holds (FSRC, gap audit A2, data wave 16).

The FSRC route (`GET /api/research/depth/{sym}/filing-search`) answers `filing_search.search`, which reads the local FTS5
store, but opens it through `filing_search._conn()` (that creates the data directory, the store file and its tables when
they are missing) and, for a ticker with nothing indexed yet, QUEUES an index run on the module's own worker, which reads
SEC EDGAR. A reader that must never cause that work (the UCT Agent's `filings.search` data kind) reads through
`held_search()` instead: with no store file it answers `not_held` before anything is opened; with one, it opens it
READ-ONLY (sqlite `mode=ro`) and runs the route's own query (`filing_search.compile_query`, the same SQL, the same exactness
filter, the same row shape); a ticker with nothing indexed is `not_held` with the store's own reason, and nothing is queued.
It never asks the SEC and never writes.

⚠️ COUPLING, stated: the store's tables (`fs_doc`, `fs_para`, `fs_tracked`) and the private helpers `_doc_state` and
`_passes`. A rail indexes invented documents through the service's own `index_document` and checks this reader gives the
route's own hits, so a rename fails by name.

It lives beside the service and not inside it, so the service's own calls are unchanged.
"""
from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from typing import Optional


def _open_ro(path: str):
    return sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True, timeout=2.0)


def held_search(q: str, sym: Optional[str] = None, form: Optional[str] = None, section: Optional[str] = None,
                limit: int = 40) -> tuple[Optional[dict], str]:
    """READ ONLY: `(answer, how)`. `how` is `held` (the route's own answer: `index_state` `indexed` or `corpus`),
    `not_indexed` (the ticker has no indexed filing; `answer` carries the store's own `tracked` state and reason) or
    `not_held` (no store on this server). Raises `filing_search.QueryError` for a query the route would refuse.
    Never queues an index run, never creates the store, never asks the SEC."""
    from api.services import filing_search as svc
    compiled = svc.compile_query(q)
    sym = (sym or "").upper().strip() or None
    form = (form or "").upper().strip() or compiled["form"]
    if form and form not in svc.FORMS:
        raise svc.QueryError(f"unknown form {form!r}")
    if section:
        key = svc._SECTION_ALIASES.get(section.lower())
        if not key:
            raise svc.QueryError(f"unknown section {section!r}: use risk or mdna")
        section = key
    section = section or compiled["section"]
    limit = max(1, min(int(limit or svc.DEFAULT_LIMIT), svc.MAX_LIMIT))
    path = svc.db_path()
    if not os.path.isfile(path):
        return None, "not_held"
    base = {"query": q, "fts": compiled["fts"], "expanded": compiled["expanded"], "notes": compiled["notes"],
            "scope": {"sym": sym, "form": form, "section": section}, "source": svc.SOURCE,
            "section_labels": svc.SECTION_LABELS}
    c = _open_ro(path)
    try:
        if sym:
            st = svc._doc_state(c, sym)
            base["documents"] = st["documents"]
            if not st["documents"]:
                return {**base, "tracked": st["tracked"]}, "not_indexed"
        where, params = ["fs_para MATCH ?"], [compiled["fts"]]
        for col, val in (("sym", sym), ("form", form), ("section", section)):
            if val:
                where.append(f"{col} = ?")
                params.append(val)
        sql = ("SELECT sym, form, accession, section, para_no, text, "
               f"snippet(fs_para, 0, '{svc.SNIP_OPEN}', '{svc.SNIP_CLOSE}', ' ... ', 32) "
               "FROM fs_para WHERE " + " AND ".join(where) + " ORDER BY bm25(fs_para) LIMIT ?")
        try:
            rows = c.execute(sql, [*params, limit * 4 if compiled["exact"] else limit + 1]).fetchall()
        except sqlite3.OperationalError as exc:
            raise svc.QueryError(f"the index could not run this query ({exc})") from exc
        docs = {(d[0], d[1]): d for d in c.execute(
            "SELECT sym, form, accession, filed, url, indexed_at FROM fs_doc").fetchall()}
    finally:
        c.close()
    hits = []
    for s, f, acc, sec, para_no, text, snip in rows:
        if compiled["exact"] and not svc._passes(text, compiled["exact"]):
            continue
        d = docs.get((s, f))
        hits.append({"sym": s, "form": f, "accession": acc, "filed": d[3] if d else None, "url": d[4] if d else None,
                     "section": sec, "section_label": svc.SECTION_LABELS.get(sec, sec), "para_no": para_no, "snippet": snip})
    truncated = len(hits) > limit
    hits = hits[:limit]
    as_of = max((d[5] for d in docs.values() if not sym or d[0] == sym), default=None)
    return {**base, "index_state": "indexed" if sym else "corpus", "hits": hits, "count": len(hits),
            "truncated": truncated, "corpus_documents": len(docs), "as_of": as_of,
            "snippet_marks": [svc.SNIP_OPEN, svc.SNIP_CLOSE]}, "held"
