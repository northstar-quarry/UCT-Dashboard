"""On several lists: which of the ready-made lists each stock is on right now (2026-12-28).

One number a member can check: "6 lists", with the six named. A stock that different scans find for different reasons (a buy
point, earnings growth, relative strength, a pullback on the weekly chart) is a good place to start, and no single list says so.

⛔ THE LISTS' OWN QUESTION, NEVER A COPY OF THE ANSWER. Each list's names come from `query.build_scan_sql`, over the connection
and the live values of the list a member opens, and are kept only while the data has not moved (`query._snapshot_stamp`, the key
the menu's counts use). Nothing is stored, so the number and the lists cannot disagree.

WHICH LISTS COUNT (:func:`counted`): the ones a member is offered that pick a few stocks for a reason. Not the ones that rank
or name most of the market, warn, or come and go with the extended hours (`NOT_COUNTED`, each with its reason). When one list is
another with a rule more, a stock on both is on one (`WITHIN`), so the number is how many different things were found. It says
nothing about what a stock does next.
"""
from __future__ import annotations

import copy
import json
import logging
import threading
import time

log = logging.getLogger(__name__)

KEY = "on_lists"
SCREEN_ID = "starter_on_several_lists"

#: The filter and the column, as the registry describes its own. Not in `filters.FILTERS`: that is the snapshot's columns, and
#: this one is worked out from the lists as they are now. `agent_omit` as the other member-only fields.
FIELD = {
    "key": KEY, "label": "On ready-made lists", "category": "context", "type": "range", "column": KEY, "unit": None,
    "presets": [{"label": "Any"}, *({"label": f"{n} or more", "op": "gte", "min": n} for n in (2, 3, 4, 5, 6))],
    "allow_custom": True, "agent_omit": True,
    "description": "How many of the ready-made lists the stock is on right now. Lists that rank most of the market, warnings and "
                   "the extended-hours lists do not count.",
}

#: A list longer than this says too little about any one stock on it: it does not count while it is that long.
MOST = 200

NOT_COUNTED = {
    SCREEN_ID: "this list itself",
    "starter_rs_top_rating": "ranks most of the market, and the rating is on every row",
    "starter_rs_exit_warning_5": "a warning, not a find",
    "starter_team_called": "every stock the team ever named, with no date",
    "starter_premarket_gappers": "there only before the open and after the close",
    "starter_premarket_setups": "there only before the open and after the close",
}

#: {a list that asks another one's question and something more: that other one}
WITHIN = {
    "starter_growth_near_buy_point": "starter_near_buy_point",
    "starter_rs_nh_before_price": "starter_rs_new_high",
    "starter_setup_base_on_base": "starter_setup_flat_base",      # the second base is a flat base (`base_catalog`)
}

#: How long an answer is kept while the data has not moved (the takeovers left out can change without it).
KEEP_S = 60.0

#: {op: (the numbers it needs, does n pass)}
_OPS = {
    "gte": (("min",), lambda n, f: n >= f["min"]), "gt": (("min",), lambda n, f: n > f["min"]),
    "lte": (("max",), lambda n, f: n <= f["max"]), "lt": (("max",), lambda n, f: n < f["max"]),
    "between": (("min", "max"), lambda n, f: f["min"] <= n <= f["max"]), "eq": (("value",), lambda n, f: n == f["value"]),
}

_kept: dict = {}                    # {"answer": (stamp, when, answer)}, swapped whole
_one_at_a_time = threading.Lock()


def counted() -> list[dict]:
    """The lists that count, in the menu's order."""
    from . import saved_screens
    return [s for s in saved_screens.starters() if not s.get("hidden") and s["id"] not in NOT_COUNTED]


class _Once:
    """The connection while the lists are put into words: what each of them asks the table about itself (its columns, its newest
    day) is asked once. ⛔ sqlite3 gives the GIL up at every statement, and beside busy threads each wait to get it back counts:
    35 lists asked 380 small questions."""

    def __init__(self, conn):
        self._conn, self._told = conn, {}

    def execute(self, sql, params=()):
        key = (sql, tuple(params))
        if key not in self._told:
            self._told[key] = self._conn.execute(sql, params).fetchall()
        return _Told(self._told[key])


class _Told(list):
    def fetchall(self):
        return list(self)

    def fetchone(self):
        return self[0] if self else None


def _plain(overlay):
    """The live values and nothing of the screen that asks: not the one pattern it is about, nor its extended hours (no list
    that counts reads them, and one answer then serves every member)."""
    plain = copy.copy(overlay)
    plain.own_pivot = plain.lists = None
    plain.pm_on, plain.pm_params = False, []
    return plain


def _names(conn, overlay, starters) -> dict:
    """``{list id: its stocks}``, all of them in one read of the table: each list's own condition, side by side. A ranked list is
    read by itself (which stocks it holds depends on every other). One that cannot run now is left out, as when it is opened."""
    from . import query
    asked, plans, out = _Once(conn), [], {}
    for s in starters:
        try:
            plan = query.build_scan_sql({**s["spec"], "columns": ["ticker"], "page": 1, "page_size": MOST + 1}, overlay, conn=asked)
        except Exception as e:  # noqa: BLE001 - one list
            log.warning("[on-lists] %s left out: %s", s["id"], e)
            continue
        out[s["id"]] = []
        if plan["rank"]:
            out[s["id"]] = json.loads(conn.execute(f"SELECT json_group_array(ticker) FROM ({plan['sql']})", plan["params"]).fetchone()[0])
        else:
            plans.append((s["id"], plan["where"].strip().removeprefix("WHERE ") or "1", plan["describe_params"][len(overlay.join_params):]))
    if plans:
        each = ", ".join(f"json_group_array({overlay.col_expr('ticker')}) FILTER (WHERE {cond})" for _id, cond, _p in plans)
        row = conn.execute(f"SELECT {each} FROM {overlay.from_sql()}", [*(v for _id, _c, p in plans for v in p), *overlay.join_params]).fetchone()
        out.update((sid, json.loads(names)) for (sid, _c, _p), names in zip(plans, row))
    return out


def _work_out(conn, overlay) -> dict:
    starters = counted()
    names = _names(conn, overlay, starters)
    lists, on = [], {}
    for s in starters:
        if s["id"] in names:
            lists.append({"id": s["id"], "name": s["name"]})
            for t in names[s["id"]] if len(names[s["id"]]) <= MOST else ():
                on.setdefault(t, []).append(s["id"])
    for t, ids in on.items():
        wider = {WITHIN[i] for i in ids if i in WITHIN}
        if wider:
            on[t] = [i for i in ids if i not in wider]
    return {"lists": lists, "on": on}


def now(conn, overlay) -> dict:
    """``{"lists": [{id, name}], "on": {ticker: [list ids, in the menu's order]}}`` for the data as it is now. One thread works
    it out; the others that ask meanwhile get its answer. ⛔ Never changed by a caller: it is the kept one."""
    from . import query, snapshot_db
    if conn is None:
        with snapshot_db.connect() as own:
            return now(own, overlay)
    overlay = _plain(overlay)
    stamp = query._snapshot_stamp(conn, overlay)
    if stamp is None:
        return _work_out(conn, overlay)

    def kept():
        hit = _kept.get("answer")
        return hit[2] if hit and hit[0] == stamp and time.monotonic() - hit[1] < KEEP_S else None
    got = kept()
    if got is None:
        with _one_at_a_time:
            got = kept()
            if got is None:
                got = _work_out(conn, overlay)
                _kept["answer"] = (stamp, time.monotonic(), got)
    return got


def passing(conn, overlay, rule) -> tuple[bool, list[str]]:
    """The stocks one rule of a screen is about (`{"key": "on_lists", "op": "gte", "min": 4}`): `(True, the ones that pass)`, or
    `(False, the ones that fail)` when a stock on no list passes too ("on 2 or fewer")."""
    need, holds = _OPS.get(rule.get("op"), ((), None))
    if holds is None:
        raise ValueError(f"bad op {rule.get('op')} for {KEY}")
    if any(isinstance(rule.get(k), bool) or not isinstance(rule.get(k), (int, float)) for k in need):
        raise ValueError(f"{FIELD['label']} needs a number.")
    most = holds(0, rule)
    return not most, sorted(t for t, ids in now(conn, overlay)["on"].items() if holds(len(ids), rule) != most)


def counts_json(conn, overlay) -> str:
    """``{"FRO": 7, ...}`` for the join that puts the number on a row (`query._Overlay.with_lists`)."""
    return json.dumps({t: len(ids) for t, ids in now(conn, overlay)["on"].items()}, separators=(",", ":"))


def answer(user=None) -> dict:
    """What the page asks for once and keeps: the lists, and for each stock which of them it is on (places in `lists`)."""
    from . import query, snapshot_db
    with snapshot_db.connect() as conn:
        got = now(conn, query._overlay(conn, user))
    place = {x["id"]: i for i, x in enumerate(got["lists"])}
    return {"lists": got["lists"], "on": {t: [place[i] for i in ids] for t, ids in sorted(got["on"].items())}}


def forget() -> None:
    """For tests: the next question is worked out again."""
    _kept.clear()
