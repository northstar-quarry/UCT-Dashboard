"""TSDR voice corpus: the query and the archive format (D18/D19; W1 Part 5 "Morning Wire voice profile").

Standard library only. `tools/wisdom/publish_voice_corpus.py` loads this file BY PATH, so the
PC-side export never imports the `api` package; `adapters/voice.py` imports it normally. One
definition, two callers.

FORMAT — the existing Substack archive format morning-wire's `scripts/build_voice_profile.py`
parses (its `_POST_RE`): one post per block,
    === [SUNDAY SCAN] <title> ===
    Date: <YYYY-MM-DD>
    <lines>
with a blank line between posts. That parser recognises only `[SUNDAY SCAN]` and
`[ARTICLE]`, so every document is one of the two.

WHOSE TEXT — `wisdom_segments.author_id = 'tsdr'` only, segment by segment. A mixed source
(a Sunday Scans issue with Bracco's signed section, a session with guests) contributes only
TSDR's segments; nothing is attributed by voice or style (D3). Written streams by default
(Sunday Scans, Discord, X): the profile is a WRITING voice. `include_spoken` adds session
transcripts as [ARTICLE] documents. A superseded source version is never exported.
"""
from __future__ import annotations

import importlib.util
import pathlib
import re
import sqlite3
from typing import Optional

#: The marker module, loaded BY PATH so this file keeps its standard-library-only promise
#: for the PC-side tool that loads THIS file by path. Bound to the name the §8c.3 check reads.
_spec = importlib.util.spec_from_file_location(
    "wisdom_provenance_for_voicefmt", pathlib.Path(__file__).resolve().parent / "provenance.py")
provenance = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(provenance)

OWNER_AUTHOR = "tsdr"
WRITTEN_STREAMS = ("sunday_scans", "discord", "x")
SPOKEN_STREAMS = ("zoom_live", "workshop", "interview", "education")
_HEADER_UNSAFE = re.compile(r"[=\r\n]+")


#: "No newer version replaces it". ⛔ NOT IN, never a correlated NOT EXISTS: supersedes_source_id has no index, so the
#: correlated form read all of wisdom_sources once per document. With 241,000 sources the nightly count took 1 h 42 min
#: (2026-12-04), and a site update ended it on every other night of December. This form reads the table once (1 s).
CURRENT_VERSION_SQL = ("src.source_id NOT IN "
                       "(SELECT supersedes_source_id FROM wisdom_sources WHERE supersedes_source_id IS NOT NULL)")
#: What `str.strip()` strips, for SQL's TRIM: a segment of these only adds no line to a document.
_BLANK = "".join(ch for ch in map(chr, range(0x3001)) if ch.isspace())


def _scope(include_spoken: bool, since: Optional[str], author: str) -> tuple[str, list]:
    """The FROM and WHERE both readers below share: which segments are in the corpus."""
    streams = WRITTEN_STREAMS + (SPOKEN_STREAMS if include_spoken else ())
    sql = ("FROM wisdom_segments s JOIN wisdom_sources src ON src.source_id = s.source_id "
           f"WHERE s.author_id = ? AND src.stream IN ({','.join('?' * len(streams))}) AND {CURRENT_VERSION_SQL}")
    params: list = [author, *streams]
    if since:
        sql += " AND COALESCE(src.published_at_et, src.recording_started_at_et) >= ?"
        params.append(since)
    return sql, params


def count_documents(conn: sqlite3.Connection, *, include_spoken: bool = False, since: Optional[str] = None,
                    author: str = OWNER_AUTHOR) -> int:
    """``len(corpus_documents(...))`` without reading the text of every document into memory."""
    scope, params = _scope(include_spoken, since, author)
    return conn.execute(f"SELECT COUNT(DISTINCT src.source_id) {scope} AND TRIM(s.text, ?) <> ''",
                        [*params, _BLANK]).fetchone()[0]


def corpus_documents(conn: sqlite3.Connection, *, include_spoken: bool = False, since: Optional[str] = None,
                     author: str = OWNER_AUTHOR) -> list[dict]:
    scope, params = _scope(include_spoken, since, author)
    sql = ("SELECT src.source_id, src.stream, src.title, "
           f"COALESCE(src.published_at_et, src.recording_started_at_et) AS at, s.ordinal, s.text {scope} "
           "ORDER BY at ASC, src.source_id ASC, s.ordinal ASC")
    docs: dict = {}
    for source_id, stream, title, at, _ordinal, text in conn.execute(sql, params):
        date = (at or "")[:10]
        doc = docs.setdefault(source_id, {
            "source_id": source_id, "stream": stream, "date": date,
            "kind": "SUNDAY SCAN" if stream == "sunday_scans" else "ARTICLE",
            "title": title or f"{stream} {date}".strip(), "lines": [],
        })
        doc["lines"].extend(line.rstrip() for line in (text or "").splitlines() if line.strip())
    return [d for d in docs.values() if d["lines"]]


def format_archive(docs: list[dict]) -> str:
    """The archive text, PREFACED by the provenance marker (§8c.3).

    The marker is one line ABOVE the first `=== [KIND] title ===` header, so morning-wire's
    block-scanning `_POST_RE` never sees it and no document's body carries it — a marker
    inside a voice corpus would end up teaching the profile its own bookkeeping. It is still
    in the file, which is what the audit reads."""
    blocks = []
    for d in docs:
        title = _HEADER_UNSAFE.sub(" ", d.get("title") or "").strip() or "untitled"
        blocks.append(f"=== [{d['kind']}] {title} ===\nDate: {d.get('date') or ''}\n" + "\n".join(d["lines"]))
    if not blocks:
        return ""
    mark = provenance.marker_text(consumer="voice", subject_ref=f"wisdom_segments:{OWNER_AUTHOR}",
                                  locator=f"documents={len(docs)}", flag_env="WISDOM_VOICE_PROFILE_ENABLED")
    return f"{mark}\n" + "\n\n".join(blocks) + "\n"
