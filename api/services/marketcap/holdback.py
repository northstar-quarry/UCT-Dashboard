"""HOLD BACK (2026-12-24): one company's open question stops that company, not the whole market.

From 2026-10-06 on every refresh failed: about 45 small companies out of 5,000+ (reverse splits, renames) would have
lost or changed ACCEPTED days, and the release gates, correctly, refused the whole build. The authority stayed at
2026-10-05 for everybody.

RULE. When the ONLY failing gates are ones that name companies (B, C, R, HISTORY), those companies are held:
  * every record of a held company is the CURRENT AUTHORITY's, row for row. Its accepted history cannot move;
  * its sessions after the authority's last day carry the reason QUARANTINED (members read "held back after a check
    failed"), never a value;
  * a company the authority never valued has no accepted history: its values become QUARANTINED days.
The result is a NEW build (own id, own seal). The whole report suite and EVERY gate then run again on it; it is
published only if all of them pass. Nothing here approves a change of history: the next refresh compares the company
again, and it leaves the hold by itself on the day its rebuilt history equals the accepted one, or through an approved
historical correction (history.py).

A hold is for a few companies. More than MAX_ISSUERS (or MAX_SHARE of the build) is a fault of the build, and the
build fails as before.
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import stat
from bisect import bisect_right

from . import reasons as R

NAMING_GATES = frozenset({"B", "C", "R", "HISTORY"})     # the gates that say WHICH company failed
MAX_ISSUERS = 150
MAX_SHARE = 0.03
_KEYS = ("cik", "issuer_id")


class HoldRefused(RuntimeError):
    """This failure is not one a hold may answer: the build fails as it did before."""


def named(gates: dict, failed: list, history: dict | None, new_db: str) -> dict:
    """{cik: [gates]} of the companies the failing gates name. Refuses when a gate that names nobody failed too."""
    other = sorted(set(failed) - NAMING_GATES)
    if other or not failed:
        raise HoldRefused(f"gates {other or 'none'} do not name a company")
    c = sqlite3.connect(f"file:{new_db}?mode=ro", uri=True)
    try:
        by_ticker = {}
        for t, k in c.execute("SELECT ticker, cik FROM ticker_map"):
            by_ticker.setdefault(t, set()).add(k)
        by_primary = {t: k for t, k in c.execute("SELECT primary_ticker, cik FROM coverage")}
        n_issuers = c.execute("SELECT COUNT(*) FROM coverage").fetchone()[0]
    finally:
        c.close()
    out: dict[int, list] = {}

    def add(cik, gate):
        if gate not in out.setdefault(int(cik), []):
            out[int(cik)].append(gate)

    def add_ticker(t, gate):
        ks = {by_primary[t]} if t in by_primary else by_ticker.get(t) or set()
        if len(ks) != 1:
            raise HoldRefused(f"gate {gate} names {t}, which is {len(ks)} companies in this build")
        add(next(iter(ks)), gate)

    if "B" in failed:
        for t in gates["B"]["value"]["recent_v1_introduced"]:
            add_ticker(t, "B")
    if "C" in failed:
        for b in gates["C"]["value"]["unadjudicated_blocks"]:
            add_ticker(b["ticker"], "C")
    if "R" in failed:
        blocks = gates["R"]["value"].get("failing_blocks") or []
        if not blocks:
            raise HoldRefused(f"gate R failed without naming a company: {gates['R']['value'].get('error')}")
        for b in blocks:
            add(b["cik"], "R")
    if "HISTORY" in failed:
        ks = (history or {}).get("failing_issuers") or []
        if not ks:
            raise HoldRefused("gate HISTORY failed without naming a company")
        for k in ks:
            add(k, "HISTORY")
    limit = min(MAX_ISSUERS, max(1, int(n_issuers * MAX_SHARE)))
    if len(out) > limit:
        raise HoldRefused(f"{len(out)} companies fail; a hold answers at most {limit}")
    return out


def _tables(db) -> dict:
    """{table: the column that names the company}, for every table that has one."""
    out = {}
    for (t,) in db.execute("SELECT name FROM main.sqlite_master WHERE type='table'").fetchall():
        cols = [r[1] for r in db.execute(f"PRAGMA main.table_info({t})")]
        k = next((x for x in _KEYS if x in cols and not (x == "issuer_id" and "cik" in cols)), None)
        if k:
            out[t] = (k, cols)
    return out


def _runs(days: list[int], calendar: list[int]) -> list[tuple]:
    """Consecutive sessions as (start, end, n)."""
    at = {d: i for i, d in enumerate(calendar)}
    out = []
    for d in days:
        if out and at[d] == at[out[-1][1]] + 1:
            out[-1][1] = d
            out[-1][2] += 1
        else:
            out.append([d, d, 1])
    return [tuple(x) for x in out]


def _iso(d: int) -> str:
    return f"{d // 10000:04d}-{d // 100 % 100:02d}-{d % 100:02d}"


def _hold(db, cik: int, tables: dict, calendar: list[int]) -> dict:
    """Give one company the authority's records and a QUARANTINED tail. Returns what was done."""
    iss = f"cik:{cik}"
    key = lambda k: cik if k == "cik" else iss
    caps = {d for (d,) in db.execute("SELECT d FROM main.cap_daily WHERE cik=?", (cik,))}
    gaps = db.execute("SELECT start, end FROM main.gap_run WHERE cik=?", (cik,)).fetchall()
    cov_new = db.execute("SELECT * FROM main.coverage WHERE cik=?", (cik,)).fetchone()
    cov_cols = tables["coverage"][1]
    old = db.execute("SELECT last_day FROM a.coverage WHERE cik=?", (cik,)).fetchone()
    if old is None:                       # never accepted: its values are withheld, its evidence stays as listed
        runs = _runs(sorted(caps), calendar)
        db.execute("DELETE FROM main.cap_daily WHERE cik=?", (cik,))
        db.executemany("INSERT INTO main.gap_run VALUES(?,?,?,?,?)", [(cik, s, e, R.QUARANTINED, n) for s, e, n in runs])
        v = dict(zip(cov_cols, cov_new))
        rs = json.loads(v["reasons"] or "{}")
        rs[R.QUARANTINED] = rs.get(R.QUARANTINED, 0) + len(caps)
        db.execute("UPDATE main.coverage SET first_value=NULL, valued_days=0, evidence_span_days=0, evidence_span_valued=0, "
                   "internal_gap_days=0, unexplained_days=0, reasons=? WHERE cik=?", (json.dumps(rs), cik))
        return {"cik": cik, "accepted": False, "held_days": len(caps)}
    upto = int(old[0].replace("-", ""))
    tail = [d for d in calendar[bisect_right(calendar, upto):]
            if d in caps or any(s <= d <= e for s, e in gaps)]
    maps_new = db.execute("SELECT * FROM main.ticker_map WHERE cik=?", (cik,)).fetchall()
    for t, (k, _cols) in tables.items():
        db.execute(f"DELETE FROM main.{t} WHERE {k}=?", (key(k),))
        if not db.execute("SELECT 1 FROM a.sqlite_master WHERE type='table' AND name=?", (t,)).fetchone():
            continue
        if t == "observation":            # its row id is the build's own: a fresh one, never another company's
            cs = [c for c in tables[t][1] if c != "obs_id"]
            db.execute(f"INSERT INTO main.observation({','.join(cs)}) SELECT {','.join(cs)} FROM a.observation WHERE issuer_id=?", (iss,))
        else:
            db.execute(f"INSERT INTO main.{t} SELECT * FROM a.{t} WHERE {k}=?", (key(k),))
    have = {t for (t,) in db.execute("SELECT ticker FROM main.ticker_map WHERE cik=?", (cik,))}
    added = [m for m in maps_new if m[0] not in have]     # a symbol it was renamed to still finds the company
    if added:
        db.executemany(f"INSERT INTO main.ticker_map VALUES({','.join('?' * len(added[0]))})", added)
    if tail:
        runs = _runs(tail, calendar)
        last = db.execute("SELECT rowid, end, reason, n_days FROM main.gap_run WHERE cik=? ORDER BY end DESC LIMIT 1", (cik,)).fetchone()
        i = bisect_right(calendar, upto)
        if last and last[2] == R.QUARANTINED and i and calendar[i - 1] == last[1] and calendar[i] == runs[0][0]:
            s, e, n = runs.pop(0)         # the hold of the day before goes on
            db.execute("UPDATE main.gap_run SET end=?, n_days=? WHERE rowid=?", (e, last[3] + n, last[0]))
        db.executemany("INSERT INTO main.gap_run VALUES(?,?,?,?,?)", [(cik, s, e, R.QUARANTINED, n) for s, e, n in runs])
        v = dict(zip(cov_cols, db.execute("SELECT * FROM main.coverage WHERE cik=?", (cik,)).fetchone()))
        rs = json.loads(v["reasons"] or "{}")
        rs[R.QUARANTINED] = rs.get(R.QUARANTINED, 0) + len(tail)
        n_span = len(tail) if v["first_value"] else 0
        db.execute("UPDATE main.coverage SET last_day=?, listed_days=listed_days+?, evidence_span_days=evidence_span_days+?, "
                   "internal_gap_days=internal_gap_days+?, reasons=? WHERE cik=?",
                   (_iso(tail[-1]), len(tail), n_span, n_span, json.dumps(rs), cik))
    return {"cik": cik, "accepted": True, "held_days": len(tail), "accepted_through": old[0],
            "symbols_added": [m[0] for m in added]}


def apply(new_db: str, old_db: str, hold: dict, out_db: str, build_id: str) -> dict:
    """Write `out_db` = `new_db` with the companies of `hold` held at the authority `old_db`. `new_db` is not touched."""
    tmp = out_db + ".part"
    if os.path.exists(tmp):
        os.remove(tmp)
    shutil.copyfile(new_db, tmp)
    os.chmod(tmp, stat.S_IREAD | stat.S_IWRITE)
    db = sqlite3.connect(f"file:{tmp}", uri=True)
    try:
        db.execute("ATTACH DATABASE ? AS a", (f"file:{old_db}?mode=ro",))
        tables = _tables(db)
        for t, (_k, cols) in tables.items():
            old_cols = [r[1] for r in db.execute(f"PRAGMA a.table_info({t})")]
            if old_cols and old_cols != cols:
                raise HoldRefused(f"table {t} differs between the build and the authority")
        calendar = [d for (d,) in db.execute("SELECT DISTINCT d FROM main.cap_daily ORDER BY d")]
        names = dict(db.execute("SELECT cik, primary_ticker FROM a.coverage"))
        names.update({k: t for k, t in db.execute("SELECT cik, primary_ticker FROM main.coverage") if k not in names})
        done = []
        for cik in sorted(hold):
            done.append({"ticker": names.get(cik), "gates": hold[cik], **_hold(db, cik, tables, calendar)})
        prior = dict(db.execute("SELECT key, value FROM main.manifest"))
        db.executemany("INSERT OR REPLACE INTO main.manifest VALUES(?,?)", [
            ("build_id", build_id), ("held_from_build", prior.get("build_id")), ("held_issuers", json.dumps(done))])
        db.commit()
        ok = db.execute("PRAGMA main.quick_check").fetchone()[0]
        if ok != "ok":
            raise RuntimeError(f"held build is damaged: {ok}")
    finally:
        db.close()
    os.replace(tmp, out_db)
    return {"held": done, "issuers": len(done), "held_days": sum(x["held_days"] for x in done)}
