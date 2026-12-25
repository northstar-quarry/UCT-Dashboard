"""HOLD BACK the issuers a release gate names, instead of every issuer (owner decision 2026-12-24).

Until now one unresolved issuer refused the whole refresh: from 2026-10-06 to 2026-12-24 members read the 2026-10-05
values of 5,600 tickers because about 50 (renames, new share classes, a merger) needed a person.

WHAT IT DOES. When the only gates a build fails are gates that NAME issuers (`HOLDABLE`), a second build is composed:
  * every issuer no gate names: this build's rows, untouched;
  * every issuer a gate names ("held"): the CURRENT AUTHORITY's rows, row for row -- the history a person accepted --
    and each later session it trades in is a gap with reason QUARANTINED (an existing code; never a value, never 0);
  * a held issuer the authority never valued has no accepted history: all its days are QUARANTINED.
The composed build then goes through the SAME report suite and the SAME gates, none of them told about the hold: it is
released only if every one passes. Nothing here approves a change of accepted history; it keeps the change out.

GATE N TOO, WHEN IT NAMES ISSUERS (2026-12-25). The build joins a renamed company's price history; the second calculation
of its 10x cap steps (step_records.py, sealed methodology) reads the bars of the CURRENT symbol only. PAPL became PTIV on
2026-10-26; with its first PTIV price (2026-12-24) its recorded step of 2025 was not found again, and one company refused
the release for all. A few such
issuers (MAX_PARITY) are held like the others; the composed build must still pass N itself. Another step rule than the
build's, or a served step nobody proved, is not about an issuer and refuses as before.

An issuer is judged again every night. It comes back by itself once its candidate rows no longer contradict what was
accepted; else a person approves its correction (history.py), as before. Who is held, and why, is in the build's manifest
(`held_back`), the release manifest and status.json.

FAILS CLOSED: a gate that names no issuer (lookahead, methodology, integrity ...), an issuer that cannot be named, more
than MAX_HELD issuers (a fault of ours, not of theirs), or no local copy of the authority's build = no release, as before.
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
from datetime import datetime, timezone

from . import reasons as R

#: the gates whose reports name every issuer they fail on
HOLDABLE = frozenset({"B", "C", "N", "R", "HISTORY"})
#: 2026-12-24: 52 of 5,605 after eleven weeks without a release. More than this is a defect to look at, not a hold.
MAX_HELD = int(os.environ.get("MCAP_PIT_MAX_HELD", "150"))
#: gate N: more issuers than this at once is a fault of one of the two calculations, not of the issuers
MAX_PARITY = 5
BY_CIK, BY_ISSUER = "cik", "issuer_id"


class CannotHold(RuntimeError):
    """The failure is not one that holding single issuers back can answer."""


def _ro(p: str) -> sqlite3.Connection:
    return sqlite3.connect(f"file:{p}?mode=ro", uri=True)


def _norm(t) -> str:
    return str(t or "").strip().upper().replace(".", "-")


def tables(db, schema: str = "main") -> dict[str, tuple[str, list[str]]]:
    """{table: (issuer column, columns)} of every table but the manifest. A table no issuer owns raises."""
    out = {}
    for (t,) in db.execute(f"SELECT name FROM {schema}.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
        if t == "manifest":
            continue
        cols = [r[1] for r in db.execute(f"PRAGMA {schema}.table_info({t})")]
        key = BY_CIK if BY_CIK in cols else BY_ISSUER if BY_ISSUER in cols else None
        if key is None:
            raise CannotHold(f"table {t} has no issuer column: its rows cannot be taken issuer by issuer")
        out[t] = (key, cols)
    return out


def named(validation: dict, reports: str, history: dict | None, build: str) -> dict[int, list[str]]:
    """{cik: [gate, ...]} of the issuers the failed gates name. Raises CannotHold when that is not the whole failure."""
    failed = set(validation.get("failed") or [])
    if not failed:
        return {}
    if failed - HOLDABLE:
        raise CannotHold(f"gates {sorted(failed - HOLDABLE)} do not name issuers")
    B = _ro(build)
    try:
        by_ticker: dict[str, set] = {}
        for t, c in B.execute("SELECT ticker, cik FROM ticker_map"):
            by_ticker.setdefault(_norm(t), set()).add(int(c))
    finally:
        B.close()
    out: dict[int, set] = {}

    def add(gate, ciks):
        ciks = [int(c) for c in ciks if c is not None]
        if not ciks:
            raise CannotHold(f"gate {gate} failed and names no issuer")
        for c in ciks:
            out.setdefault(c, set()).add(gate)

    if "B" in failed:
        add("B", ((validation["gates"]["B"].get("value") or {}).get("ciks") or []))
    if "C" in failed:
        got = []
        for t in (validation["gates"]["C"].get("value") or {}).get("tickers") or []:
            if not by_ticker.get(_norm(t)):
                raise CannotHold(f"gate C names {t}, which this build maps to no issuer")
            got += by_ticker[_norm(t)]
        add("C", got)
    if "N" in failed:
        add("N", _parity(validation["gates"]["N"].get("value") or {}, reports, build))
    if "R" in failed:
        idd = json.load(open(os.path.join(reports, "identity_delta.json")))
        if idd.get("error"):
            raise CannotHold(f"gate R: {idd['error']}")
        add("R", [b["cik"] for b in idd.get("failing_blocks") or []]
            + [x["cik"] for x in (idd.get("issuers") or {}).get("removed_unexplained") or []])
    if "HISTORY" in failed:
        add("HISTORY", (history or {}).get("failing_ciks") or [])
    return {c: sorted(g) for c, g in sorted(out.items())}


def _parity(value: dict, reports: str, build: str) -> list[int]:
    """The issuers gate N names: their recorded cap steps are not the ones the second calculation finds."""
    if value.get("version_mismatches") or value.get("served_unproven"):
        raise CannotHold("gate N: another step rule than the build's, or a served step without proof")
    try:
        found = json.load(open(os.path.join(reports, "cap_steps", "parity_disagreements.json")))
    except (OSError, ValueError) as e:
        raise CannotHold(f"gate N: its list of disagreements cannot be read ({type(e).__name__})") from None
    if len(found) != value.get("disagreements") or any(not (x.get("d0") and x.get("d1")) for x in found):
        raise CannotHold("gate N: its list is not the one the gate counted, or a step context is missing")
    tickers = sorted({x["ticker"] for x in found})
    if len(tickers) > MAX_PARITY:
        raise CannotHold(f"gate N names {len(tickers)} issuers (at most {MAX_PARITY}): a fault of the calculation")
    B, out = _ro(build), []
    try:
        for t in tickers:
            ciks = [c for (c,) in B.execute("SELECT cik FROM coverage WHERE primary_ticker=?", (t,))]
            if len(ciks) != 1:
                raise CannotHold(f"gate N names {t}, which is {len(ciks)} issuers in this build")
            out += ciks
    finally:
        B.close()
    return out


def close_over_tickers(held: dict[int, list[str]], build: str, authority: str) -> dict[int, list[str]]:
    """A held issuer keeps its accepted symbols. If this build gives one of them to ANOTHER issuer over the same time, that
    issuer cannot be served beside it: it is held too (reason `SYMBOL_OF_<cik>`), until nothing is added."""
    N, A = _ro(build), _ro(authority)
    try:
        def maps(db):
            by_t, by_c = {}, {}
            for t, c, s, e in db.execute("SELECT ticker, cik, start, end FROM ticker_map"):
                by_t.setdefault(_norm(t), []).append((int(c), s or "", e or "9999-12-31"))
                by_c.setdefault(int(c), []).append((_norm(t), s or "", e or "9999-12-31"))
            return by_t, by_c
        n_t, n_c = maps(N)
        _a_t, a_c = maps(A)
    finally:
        N.close()
        A.close()
    out, todo = dict(held), list(held)
    while todo:
        c = todo.pop()
        for t, s, e in a_c.get(c) or n_c.get(c) or []:
            for c2, s2, e2 in n_t.get(t, []):
                if c2 != c and c2 not in out and s2 <= e and s <= e2:
                    out[c2] = [f"SYMBOL_OF_{c}"]
                    todo.append(c2)
    return dict(sorted(out.items()))


def compose(build: str, authority: str, held: dict[int, list[str]], out: str, build_id: str) -> dict:
    """The build at `build` with every held issuer's rows replaced by the authority's, written to `out` (a new file)."""
    if len(held) > MAX_HELD:
        raise CannotHold(f"{len(held)} issuers named (at most {MAX_HELD}): this is not a matter of single issuers")
    if not held:
        raise CannotHold("nothing to hold")
    if os.path.exists(out):
        raise FileExistsError(out)
    shutil.copyfile(build, out)
    os.chmod(out, 0o600)
    db = sqlite3.connect(f"file:{out}", uri=True)               # uri: ATTACH below names the authority read-only
    try:
        db.execute("ATTACH DATABASE ? AS a", (f"file:{authority}?mode=ro",))
        mine, theirs = tables(db), tables(db, "a")
        if mine != theirs:
            raise CannotHold("the authority's build has other tables or columns than this one")
        man = dict(db.execute("SELECT key, value FROM main.manifest"))
        a_id = dict(db.execute("SELECT key, value FROM a.manifest")).get("build_id")
        upto = db.execute("SELECT MAX(d) FROM a.cap_daily").fetchone()[0]
        sessions = [d for (d,) in db.execute("SELECT DISTINCT d FROM main.cap_daily WHERE d>? ORDER BY d", (upto,))]
        rows, names = [], {}
        for cik, why in held.items():
            accepted = db.execute("SELECT 1 FROM a.cap_daily WHERE cik=? LIMIT 1", (cik,)).fetchone() is not None
            later = _traded(db, cik, sessions)                    # this build's own answer, read before its rows go
            t = db.execute("SELECT primary_ticker FROM main.coverage WHERE cik=?", (cik,)).fetchone()
            t0 = db.execute("SELECT primary_ticker FROM a.coverage WHERE cik=?", (cik,)).fetchone()
            names[cik] = ((t0 or t or (None,))[0], (t or t0 or (None,))[0])
            if accepted:
                for tb, (key, cols) in mine.items():
                    k = cik if key == BY_CIK else f"cik:{cik}"
                    db.execute(f"DELETE FROM main.{tb} WHERE {key}=?", (k,))
                    c = ",".join(x for x in cols if x != "obs_id")          # a row number of the file, not a fact
                    db.execute(f"INSERT INTO main.{tb}({c}) SELECT {c} FROM a.{tb} WHERE {key}=? ORDER BY rowid" if tb != "cap_daily"
                               else f"INSERT INTO main.{tb}({c}) SELECT {c} FROM a.{tb} WHERE {key}=?", (k,))
                last = _quarantine_tail(db, cik, later)
            else:
                last = _quarantine_all(db, cik)
            rows.append({"cik": cik, "ticker": names[cik][0], "candidate_ticker": names[cik][1], "gates": why,
                         "accepted_through": db.execute("SELECT MAX(d) FROM main.cap_daily WHERE cik=?", (cik,)).fetchone()[0],
                         "quarantined_sessions": last})
        block = {"authority": a_id, "candidate": man.get("build_id"), "authority_latest_session": upto, "issuers": rows}
        for k, v in (("build_id", build_id), ("composed_from", json.dumps({"candidate": man.get("build_id"), "authority": a_id})),
                     ("built_at", datetime.now(timezone.utc).isoformat()), ("held_back", json.dumps(block))):
            db.execute("INSERT OR REPLACE INTO main.manifest VALUES (?,?)", (k, v))
        db.commit()
    except BaseException:
        db.close()
        os.remove(out)
        raise
    db.close()
    return block


def _traded(db, cik: int, sessions: list[int]) -> list[int]:
    """The later sessions this build gives the issuer a day for, valued or reason-coded."""
    val = {d for (d,) in db.execute("SELECT d FROM main.cap_daily WHERE cik=?", (cik,))}
    gaps = db.execute("SELECT start, end FROM main.gap_run WHERE cik=?", (cik,)).fetchall()
    return [d for d in sessions if d in val or any(s <= d <= e for s, e in gaps)]


def _iso(d: int) -> str:
    return f"{d // 10000:04d}-{d // 100 % 100:02d}-{d % 100:02d}"


def _quarantine_tail(db, cik: int, later: list[int]) -> int:
    """The accepted rows end at the authority's last session; the issuer's later sessions become one QUARANTINED run (the
    run of an earlier hold grows instead of a second one beside it). Its count is returned."""
    if later:
        prev = db.execute("SELECT rowid, end, n_days FROM main.gap_run WHERE cik=? ORDER BY end DESC LIMIT 1", (cik,)).fetchone()
        top = db.execute("SELECT MAX(d) FROM main.cap_daily WHERE cik=?", (cik,)).fetchone()[0] or 0
        held_before = prev and prev[1] > top and db.execute(
            "SELECT 1 FROM main.gap_run WHERE rowid=? AND reason=?", (prev[0], R.QUARANTINED)).fetchone()
        if held_before:
            db.execute("UPDATE main.gap_run SET end=?, n_days=? WHERE rowid=?", (later[-1], prev[2] + len(later), prev[0]))
        else:
            db.execute("INSERT INTO main.gap_run(cik, start, end, reason, n_days) VALUES (?,?,?,?,?)",
                       (cik, later[0], later[-1], R.QUARANTINED, len(later)))
        _cover(db, cik, len(later), later[-1])
    return db.execute("SELECT COALESCE(SUM(n_days),0) FROM main.gap_run WHERE cik=? AND reason=?", (cik, R.QUARANTINED)).fetchone()[0]


def _quarantine_all(db, cik: int) -> int:
    """No accepted history: this build's valued days become QUARANTINED runs between its own gaps."""
    days = [d for (d,) in db.execute("SELECT d FROM main.cap_daily WHERE cik=? ORDER BY d", (cik,))]
    starts = sorted(s for (s,) in db.execute("SELECT start FROM main.gap_run WHERE cik=?", (cik,)))
    runs: list[list[int]] = []
    for d in days:
        if runs and not any(runs[-1][1] < s < d for s in starts):
            runs[-1][1], runs[-1][2] = d, runs[-1][2] + 1
        else:
            runs.append([d, d, 1])
    db.execute("DELETE FROM main.cap_daily WHERE cik=?", (cik,))
    db.executemany("INSERT INTO main.gap_run(cik, start, end, reason, n_days) VALUES (?,?,?,?,?)",
                   [(cik, s, e, R.QUARANTINED, n) for s, e, n in runs])
    _cover(db, cik, len(days), None, valued_gone=True)
    return len(days)


def _cover(db, cik: int, n: int, last: int | None, valued_gone: bool = False) -> None:
    """The coverage row says what the rows say."""
    r = db.execute("SELECT reasons FROM main.coverage WHERE cik=?", (cik,)).fetchone()
    if r is None:
        return
    reasons = json.loads(r[0] or "{}")
    reasons[R.QUARANTINED] = int(reasons.get(R.QUARANTINED, 0)) + n
    if valued_gone:
        db.execute("UPDATE main.coverage SET first_value=NULL, valued_days=0, evidence_span_days=0, evidence_span_valued=0, "
                   "internal_gap_days=0, reasons=? WHERE cik=?", (json.dumps(reasons), cik))
    else:
        db.execute("UPDATE main.coverage SET last_day=?, listed_days=listed_days+?, evidence_span_days=evidence_span_days+"
                   "(CASE WHEN first_value IS NULL THEN 0 ELSE ? END), internal_gap_days=internal_gap_days+"
                   "(CASE WHEN first_value IS NULL THEN 0 ELSE ? END), reasons=? WHERE cik=?",
                   (_iso(last), n, n, n, json.dumps(reasons), cik))
