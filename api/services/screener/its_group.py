"""Its group today: how the stocks in the same business as a stock are moving (2026-12-28).

"Why is it moving?" has two kinds of answers, and a member can check which one it is: its whole group moves, or it moves on its
own. Over the 20 sessions from Nov 27 to Dec 24, 2026, 6,049 stocks moved 4% or more in a day, and 4,430 of them went with
their group: its typical stock moved 1% or more the same way.

THE GROUP is the stock's UCT theme, or its industry when it has no theme, one with fewer than `MIN` stocks or one that names no
business (`NO_BUSINESS`). The theme first because it is the closer word: Quantum Computing, not Computer Hardware. Every stock
is in ONE group: one told by its theme is not counted in its industry as well, and a theme and an industry of the same name
(Semiconductors), or of two names for one business (`SAME`), are one group. So the stocks a group's number speaks of are exactly
the ones that show it, and exactly the ones on the list that opens from it. A fund has no group: its industry is that of the
company that runs it.

THE NUMBER is the middle one of its stocks' changes today, each the change its row shows (`chg_pct_1d` as served); and how many
of them are up. It is measured on the stocks of `COUNTS`; one outside them is told how its group moves and does not move it.

⛔ NOT THE THEME PAGES' NUMBER, on purpose. A theme there holds every company with a hand in it: 25 for Quantum Computing, the
largest chip and cloud companies among them, 1.2% down on Dec 28. The five whose main business it is were down 5.1%. Here a
stock is counted for its main theme alone, and the page always says how many stocks it speaks of.

It says what is moving, never what moves next.
"""
from __future__ import annotations

import json
from collections import Counter
from statistics import median

from .worked_out import Kept, holds

#: The orders that stand a list under its groups: how each group moves, and its place among the rising ones. The strongest stock of
#: a group is first, and two groups that move the same are not mixed (`query.build_scan_sql`).
IN_GROUPS = ("group_chg_1d", "group_place_1d")
#: The two ready-made lists that ask about groups (`saved_screens.group_starters`).
STRONGEST, ALONE = "starter_strongest_groups", "starter_on_their_own"
#: The stocks a group is measured on: the floors of the ready-made lists, and no funds.
COUNTS = ({"key": "price", "op": "gte", "min": 5}, {"key": "dollar_vol_30d", "op": "gte", "min": 10_000_000},
          {"key": "security_type", "op": "not_in", "values": ["ETF"]})
#: {an industry: the UCT theme that is the same business}. The stocks with that theme and the rest of the industry are one group.
SAME = {
    "Advertising Agencies": "Advertising", "Banks - Regional": "Regional Banks", "Biotechnology": "Biotech",
    "Information Technology Services": "IT Services", "Medical Devices": "Med Devices",
    "Oil & Gas Equipment & Services": "Oil Services", "Telecom Services": "Telecom",
}
#: Themes whose stocks share a date and not a business.
NO_BUSINESS = frozenset({"Recent IPOs & Spinoffs"})
#: Fewer than this many stocks are no group.
MIN = 3
#: A group rises together when at least this share of its stocks is up, in percent. (Its typical stock then is as well.)
TOGETHER = 75


def _field(key, label, unit, presets, description, category="performance"):
    return {"key": key, "label": label, "category": category, "type": "range", "column": key, "unit": unit,
            "presets": [{"label": "Any"}, *presets], "allow_custom": True, "agent_omit": True, "description": description}


_WHOSE = "Its group is its UCT theme, or its industry when it has none."

#: The rules, as the registry describes its own. Not in `filters.FILTERS`: those are the snapshot's columns.
FIELDS = {f["key"]: f for f in (
    # Which group. Not offered as a filter, where UCT Theme and Industry stand: it is the rule of the list a group's name opens.
    # Offered to the widgets that draw a list by its groups (`to_group_by`), where every stock then counts once.
    {"key": "group_name", "label": "Its Group", "category": "context", "type": "enum", "column": "group_name", "unit": None,
     "presets": [{"label": "Any"}], "options": [], "allow_custom": False, "agent_omit": True, "picker_hidden": True, "to_group_by": True,
     "description": _WHOSE},
    _field("group_chg_1d", "Group Today", "%",
           [*({"label": f"Up {n}% or more", "op": "gte", "min": n} for n in (1, 2, 3, 5)),
            {"label": "Under 1% up", "op": "lt", "max": 1}, *({"label": f"Down {n}% or more", "op": "lte", "max": -n} for n in (1, 2, 3))],
           f"How the typical stock of its group moves today. {_WHOSE}"),
    _field("group_up_pct", "Group Stocks Up Today", "%",
           [*({"label": f"{n}% or more", "op": "gte", "min": n} for n in (50, 75, 90)), {"label": "25% or less", "op": "lte", "max": 25}],
           f"How many of its group's stocks are up today. {_WHOSE}"),
    _field("vs_group_1d", "Against Its Group Today", "%",
           [*({"label": f"{n}% or more ahead", "op": "gte", "min": n} for n in (2, 4, 6)),
            *({"label": f"{n}% or more behind", "op": "lte", "max": -n} for n in (2, 4, 6))],
           f"Its change today less that of its group's typical stock. {_WHOSE}"),
    _field("group_place_1d", "Group's Place Today", None,
           [{"label": f"Top {n}", "op": "lte", "max": n} for n in (3, 5, 10)],
           f"Its group's place among the groups that rise together today, the strongest first. A group counts when {TOGETHER}% or more of "
           f"its stocks are up. {_WHOSE}"),
)}

#: Every column a row can show, in the order one group is handed to the database: the group's own, then the stock's against it.
_OF_GROUP = ("group_name", "group_n", "group_up", "group_down", "group_chg_1d", "group_up_pct", "group_place_1d")
COLUMNS = frozenset(_OF_GROUP) | {"vs_group_1d"}


def _work_out(conn, overlay) -> dict:
    from . import query
    plan = query.build_scan_sql({"filters": [dict(r) for r in COUNTS], "columns": ["ticker"], "sort": {"key": "ticker"}, "page": 1, "page_size": 1},
                                overlay, conn=conn)
    counts = plan["where"].strip().removeprefix("WHERE ") or "1"
    cells = ", ".join(overlay.col_expr(c) for c in ("ticker", "theme", "industry", "chg_pct_1d"))
    # One row holds them all: sqlite3 gives the GIL up at every row.
    rows = json.loads(conn.execute(
        f"SELECT json_group_array(json_array({cells}, ({counts}) IS TRUE)) FROM {overlay.from_sql()} WHERE {_no_fund(overlay.col_expr('security_type'))}",
        [*plan["describe_params"][len(overlay.join_params):], *overlay.join_params]).fetchone()[0])
    stocks_of = Counter(theme for _t, theme, _i, chg, is_counted in rows if is_counted and chg is not None)
    themes = {name for name, n in stocks_of.items() if name and n >= MIN and name not in NO_BUSINESS}
    named = [(t, theme if theme in themes else SAME.get(industry, industry), chg, is_counted) for t, theme, industry, chg, is_counted in rows]
    moves: dict = {}
    for _t, name, chg, is_counted in named:
        if name and is_counted and chg is not None:
            moves.setdefault(name, []).append(chg)
    groups = {}
    for name, of_it in moves.items():
        if len(of_it) >= MIN:
            up = sum(c > 0 for c in of_it)
            groups[name] = {"group_name": name, "group_n": len(of_it), "group_up": up, "group_down": sum(c < 0 for c in of_it),
                            "group_chg_1d": round(median(of_it), 2), "group_up_pct": round(100 * up / len(of_it), 1), "group_place_1d": None}
    rising = [g for g in groups.values() if g["group_up"] * 100 >= TOGETHER * g["group_n"]]
    for place, g in enumerate(sorted(rising, key=lambda g: (-g["group_chg_1d"], g["group_name"])), 1):
        g["group_place_1d"] = place
    of = {t: (name, chg) for t, name, chg, _c in named if name in groups}
    industries = {i: SAME.get(i, i) for _t, _theme, i, _chg, _c in rows if SAME.get(i, i) in groups}
    return {"groups": groups, "themes": {name: name for name in themes}, "industries": industries, "of": {t: name for t, (name, _chg) in of.items()},
            "vs": {t: round(chg - groups[name]["group_chg_1d"], 2) for t, (name, chg) in of.items() if chg is not None}}


_kept = Kept(lambda *a: _work_out(*a))


def now(conn, overlay) -> dict:
    """``{"groups": {name: the columns of `_OF_GROUP`}, "themes" and "industries": {a row's own: the name of its group}, "of":
    {ticker: the name of its group}, "vs": {ticker: its change less the group's}}`` for the data as it is now."""
    return _kept.now(conn, overlay)


def names() -> list[str]:
    """The groups there are now, for whoever has to name one. None before the first night's rows."""
    from . import query, snapshot_db
    try:
        with snapshot_db.connect() as conn:
            return sorted(now(conn, query._overlay(conn, None))["groups"])
    except Exception:  # noqa: BLE001 - no snapshot yet, as `filters.field_options`
        return []


def passing(conn, overlay, rule) -> tuple[bool, list[str]]:
    """`(True, the stocks that pass)` for one rule of a screen: one without a group passes none, except that it is outside every
    group a member leaves out (`(False, the stocks that fail)`)."""
    key, op = rule["key"], rule.get("op")
    if key == "group_name":
        names = rule.get("values") if op in ("in", "not_in") else [rule.get("value")] if op == "eq" else None
        if not names or not all(isinstance(n, str) for n in names):
            raise ValueError(f"{FIELDS[key]['label']} needs the name of a group.")
        return op != "not_in", sorted(t for t, name in now(conn, overlay)["of"].items() if name in names)
    ok, got = holds(rule, FIELDS[key]), now(conn, overlay)
    if key == "vs_group_1d":
        return True, sorted(t for t, v in got["vs"].items() if ok(v))
    fits = {name for name, g in got["groups"].items() if g[key] is not None and ok(g[key])}
    return True, sorted(t for t, name in got["of"].items() if name in fits)


# ── on a row ──────────────────────────────────────────────────────────────────

def joined(conn, overlay) -> list[str]:
    """The two parameters of :func:`join_sql`: the group of each theme that is one, and the group of each industry."""
    got = now(conn, overlay)
    return [json.dumps([[own, *(got["groups"][name][c] for c in _OF_GROUP)] for own, name in got[by].items()], separators=(",", ":"))
            for by in ("themes", "industries")]


def _no_fund(security_type: str) -> str:
    return f"{security_type} IS NOT 'ETF'"


def _table(alias) -> str:
    """Its own name is text, as the row's theme and industry are: the database can then look it up instead of reading them all."""
    cells = ", ".join(f"json_extract(value, '$[{i + 1}]') AS {alias}_{c}" for i, c in enumerate(_OF_GROUP))
    return f"(SELECT CAST(json_extract(value, '$[0]') AS TEXT) AS {alias}_own, {cells} FROM json_each(?)) {alias}"


def join_sql(expr) -> str:
    """The group of each row: its theme's, else its industry's. `expr`: how the statement spells a column of the row."""
    return (f" LEFT JOIN {_table('gt')} ON gt.gt_own = {expr('theme')} AND {_no_fund(expr('security_type'))}"
            f" LEFT JOIN {_table('gi')} ON gi.gi_own = {expr('industry')} AND gt.gt_own IS NULL AND {_no_fund(expr('security_type'))}")


def col_sql(col: str, chg: str) -> str:
    """What a row says for one of `COLUMNS`, where the statement holds :func:`join_sql`. `chg`: the row's own change today."""
    if col == "vs_group_1d":
        return f"ROUND({chg} - COALESCE(gt.gt_group_chg_1d, gi.gi_group_chg_1d), 2)"
    return f"COALESCE(gt.gt_{col}, gi.gi_{col})"


def forget() -> None:
    """For tests: the next question is worked out again."""
    _kept.forget()
