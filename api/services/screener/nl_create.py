"""One sentence -> a PLAN for the Screener's board: a whole screen, columns, a widget, a whole board, or a formula to build.

`nl_compile` turns English into FILTERS. A member who says "top 20 semis by RS, strongest first, show me short
interest" has asked for filters, an order, a ranking and a column; one who says "now only tech" has asked for a change
to the screen in front of them. This door answers those. It adds nothing to the screen itself: it returns a plan the
member reads and places (or refines, or drops).

THE MODEL PROPOSES, THE ENGINE'S OWN CHECKS DECIDE, exactly as in `nl_compile`:
  * rules are TEXT in the where-grammar, read by `grammar.parse` and `logic.validate`;
  * a value of a list field (a sector, an industry, a candle) must be one the data holds. A close miss is sent back with
    the nearest real values: an unknown value used to be accepted and match nothing, which reads as a quiet market;
  * the ranking goes through `ranking.parse`, columns and sort keys must exist, a widget must be one the page offered.
  All problems of a plan go back in ONE repair call; a second bad plan is a sentence, never a guess.

WHAT IT CANNOT WRITE IT KEEPS. The screen in front of the member can hold parts with no words here (one of their saved
scans, arithmetic). Changing that screen keeps those parts as they are and says so (`_split_open`).

BOUNDS: the member's day is `nl_compile`'s own counter (one allowance for all plain-English screens), then the
population cap; at most two asks of the model (`door_call_shape` may re-ask once inside one). The fields and the data's
values are the cached part of the prompt; the member's words, their screen and the page's widgets come after it.

SCREENS BY NAME. The page sends the names of the screens the member can open, never their rules. A plan about one of them
says its name and only what is ADDED to it; the page, which holds the screen, puts the two together.

A WHOLE BOARD is one list in the screen parts, the widgets about it, and up to two more lists. Where the widgets stand is
the page's to work out, not the model's. A page that cannot make one (an older build) does not say `boards`, and gets none.

RULES OF ITS OWN. What no field says ("crossed the 50-day, then three quiet days") the model writes in the small language of
`own_rules`, beside the fields. The rule is compiled here and goes into the list as a scan, by the name the saved scan will
have, with its words and what it was read as; the page has it run over every stock (`own_run`) before it shows a count.
A page that cannot does not say `own`.

OPTIONS. Contracts, IV rank and unusual options volume are the options widgets', never rules: a screen is about stocks. What one
of those widgets is set to is text too (`option_widgets`), read by the option screener's own checks.
"""
from __future__ import annotations

import difflib
import json
import os
import time
from datetime import date, datetime
from typing import Any, Callable
from zoneinfo import ZoneInfo

from . import filters, grammar, its_group, logic, nl_compile, option_widgets, own_rules, ranking, snapshot_db
from .nl_compile import CompileError

TOOL_NAME = "emit_plan"
MAX_TOKENS = 4096
CALL_TIMEOUT_S = 40.0
TURN_S = 70.0
MAX_COLUMNS = 30
MAX_TICKERS = 200
KINDS = ("screen", "columns", "widget", "board", "formula", "cannot")
#: a board made in one go: its widgets, and the lists beside its first one
MAX_BOARD, MAX_MORE_LISTS = 8, 2
#: what a widget can say about a field: the statistics of `analysis`
STATS = ("count", "avg", "median", "share", "max", "min", "sum")
MAX_MEASURES = 6
#: how a list can draw its stocks ("same": nothing was said about it)
ROWS = ("same", "list", "table", "charts")
#: columns a table can show that are not filters: what each one is, for the model
SHOW_ONLY = {"company": "Company name", "base_render": "Chart structure in words (its base)", "candle_label": "Today's candle pattern",
             "bar_character_label": "Today's bar in words", "prev_day_high": "Previous day's high", "prev_day_low": "Previous day's low",
             "prev_day_close": "Previous day's close"}
#: a filter whose column holds a list is shown through the column that says it in words. The table on the page has the
#: same map (`app/src/pages/screener/focus/tableColumns.js`); a test holds the two together.
SHOWN_AS = {"base_structure": "base_render", "candle_type": "candle_label", "bar_character": "bar_character_label", "pattern_engine_id": "pattern_engine_ids"}


def model() -> str:
    """The door model (Opus 5.5, the owner's choice for paid paths). Not `SCREENER_NL_MODEL`: that call forces its tool,
    which this model rejects (`forced_tool_choice`). With the call shape's kill switch on, the model that takes a forced call."""
    from api.services import door_call_shape
    return os.environ.get("SCREENER_CREATE_MODEL") or ("claude-opus-5-5" if door_call_shape.is_auto() else nl_compile.DEFAULT_MODEL)


# ── what the model is told ────────────────────────────────────────────────────────────────────────────

#: the where-grammar in words, as the older door says it: one text
_LANGUAGE = nl_compile.SYSTEM.split("LANGUAGE\n", 1)[1].split("\nRULES\n", 1)[0].strip()
SYSTEM = """You plan one change to a stock trader's screener board from one sentence. You answer only through the emit_plan tool. A person sees your plan in plain words and decides whether to use it.

KINDS
- screen: a list of stocks. Rules, order, ranking, columns, or a change to the open screen.
- columns: only how the open screen's list is shown, its stocks unchanged: "show me X as well" (put the fields in columns), "show them as charts" (rows), "what was on it last Friday" (day).
- widget: the person asks for a thing on the board (a chart, a breakdown, news, a number). widget is one key from the WIDGETS list in the message. fields are the fields it groups by, spreads, plots, sizes or colors by, in the order its description names them. measures are the numbers it works out, each a stat and its field: avg, median, max, min or sum of a number, share of a yes/no field (the percent of stocks where it is true), count with an empty field. Fill the screen parts too only if they describe a set of stocks of its own; a widget about the open screen leaves them empty.
- board: the person asks for a whole board (a page, a layout, a workspace), or for several things to look at together: "a biotech board with the strongest stocks, a heat map, a chart and news". board holds its widgets, two to eight, the most important first. Each has a key from the WIDGETS list and the fields, measures, past_days and changes a widget has, empty where they do not apply. The screen parts hold the board's list, the stocks its widgets are about: fill them whenever the request describes stocks, and leave them empty only when the board is about the open screen, a named one, or no list at all. When the person wants different sets of stocks side by side, the others go in more_lists, and a widget's of_list says which it is about: 1 for the board's list, 2 for the first of more_lists. Every list is read in a list widget of its own. If the person names no widgets, choose four or five that suit what they are doing. name is the name of the board, and list_name the name of its own list.
- formula: only when the person asks for a formula, an indicator or a line of their own to draw on a chart. Put the request in formula as one precise sentence. Finding stocks is never this: a condition no field holds goes in own_rules.
- cannot: it is not about finding, ranking, showing or charting stocks, or neither a field nor an own rule can say it (prices within a day by the minute, the future, how alike two charts look, a price target by a date). Say in say what is missing and the nearest thing that can be found. Never put something else in its place as if it were the same.

THE OPEN SCREEN
- If the request changes or narrows it ("now only tech", "drop the price rule", "sort by volume"), set from_open true and return the WHOLE new screen: every rule it should have afterwards, its order, ranking and columns, with only what was asked changed.
- Otherwise set from_open false and leave the open screen out of it.

THE BOARD PLAN
- If the message has a BOARD PLAN, the person is reading that plan now, and the open screen is its list. A change to it ("add news", "only above the 50-day", "drop the heat map") is kind board again with the WHOLE board it should be afterwards: every widget and every list, only what was asked changed. Set from_open true when its own list stays or is narrowed; if that list stays exactly as it is, leave the screen parts empty.

THE NAMED SCREENS
- screens: names from the SCREENS list that the request is about, spelled exactly, or empty. "Every stock" is the whole market. Only ones the person means: "gap movers" means the screen of that name, "stocks gapping up" describes stocks and is rules.
- To open one, kind is screen and screens holds its name. If the request adds to it ("gap movers, but only tech"), the screen parts hold ONLY what is added.
- A widget about a named screen puts it in screens. A comparison of two names both, the first named first; with one name, the other is the open screen.
- You cannot see the rules of a named screen. If the request takes something out of one that is not open, answer cannot and say it has to be opened first.

WIDGETS ABOUT OPTIONS
- The widgets whose key starts with screenOpt show option contracts, not stocks, as they stood at the last close. Contracts, calls, puts, strikes, expirations, open interest, IV rank, implied volatility and unusual options volume are theirs: kind is widget, or board when several things are wanted, never screen. A screen's rules are about stocks and cannot say these; only what a field in the tables says (options net premium, bullish premium) is a rule.
- options is what such a widget is set to, in OPTIONS below. Its fields and measures stay empty, and options stays empty for every other widget.
- The options of stocks that have to be found first ("calls on the strongest chip stocks") are kind board: a list of those stocks in the screen parts, the options widget with of=list, and a chart.
- A board about options has the options widgets that suit it, a chart, and the one-contract widget beside a list of contracts. It needs no list of stocks.
- If the message has an OPTIONS WIDGET, the person is reading that plan now. A change to it ("only puts", "under $2", "at least 30 days") is kind widget again with the WHOLE of its options, only what was asked changed. Anything else is a request of its own.
- A limit you chose yourself ("cheap", "about a month out") goes in notes. A live price, an order, whether to buy one, and a spread of several contracts are cannot. So is all of this when the WIDGETS list has no such widget.

THE PARTS OF A SCREEN
- name: two to five words a trader would use for it, sentence case. No quotes.
- criteria: the rules in the LANGUAGE below, or empty. "The strongest", "leaders" or "the best" ones, with no number and no count said, are RS Rank at least 80, ordered by RS Rank.
- own_rules: conditions the request needs and no field says exactly: events in order, how many times in how many days, a look back no field has, a stock's days beside the market's. Each has rule, one condition in OWN RULES below, and name, two to five words for it. At most three; what belongs together is one rule. A stock must pass the criteria and every one of them. Use criteria for whatever a field says exactly, never a field that only comes close, and never say the same thing in both. An "or" between what only a field knows and what only a rule can say cannot be done: answer cannot. A number the person did not give ("quiet", "a few days") is yours to choose and goes in notes.
- sort_key and sort_dir: the field the list is ordered by. Choose the one the request is about. Empty keeps the order.
- rank and top_n: "the top 20 by X" is rank [X] with top_n 20. Several fields make a score: weight them, and set lower_is_better where less is better. Otherwise rank is empty and top_n is 0.
- pool: "uct" for liquid tradeable stocks only, "all" for the whole market, "default" when the request does not say. A board's list of leaders or of a trading setup is "uct" unless the person says otherwise.
- tickers: symbols the person named, to search only among them. lists: names of the person's own watchlists they mentioned, as written. "flagged" is one of them.
- columns: fields worth reading beside each stock for this request, at most eight, or empty. The symbol is always shown. Always include fields the person asked to see.
- rows: "table" only when the person asked to see particular numbers beside the stocks, or for a table; "charts" only when they asked to see the stocks as charts, a small one for each; "list" only when they asked to go back to a plain list; otherwise "same".
- day: YYYY-MM-DD, only when the person asks which stocks were on a list on ONE past day ("what did this find on December 1"), worked out from TODAY. Otherwise empty. "Today" and "now" are empty. A rule about the past ("up 20% in a month") is a rule, not a day.
- past_days: only for the widget about a screen's past days (how many stocks it found each day, which were new): how many trading days back, 21 for a month, 63 for three months, 126 for six, 252 for a year, 63 when the request does not say. Otherwise 0.
- changes: true only when that widget is asked which stocks were new or gone each day, not how many were found.
- board, list_name and more_lists: only for kind board, otherwise empty. list_name says which stocks the board's own list holds, two to five words ("Pullbacks to the 21-day"), never the board's name again. A list in more_lists has a name, and either screen (a name from the SCREENS list, spelled exactly) or criteria and own_rules, with the field it is ordered by and top_n when it keeps only the best few.
- notes: one short plain sentence for each threshold or reading you chose yourself, and for anything you left out. Empty when you chose nothing.
- say: only for cannot. One sentence.

RULES
- Use ONLY field keys and list values from the tables, spelled exactly. For a list field write the value in quotes.
- Two limits on one field are one rule: `field between A and B`. To leave values out write `field not in ["A"]`.
- Prefer a conventional threshold over asking. Do not add rules the request does not imply.
- "Stocks" are companies, as on the site's own screens: a new set of stocks gets `security_type not in ["ETF"]`. Not when the request is about funds, ETFs or an index, names tickers, a list or a named screen, or changes the open screen. It needs no note.
- Leave a part empty ("", [], 0, false) when it does not apply.

LANGUAGE (for criteria)
""" + _LANGUAGE + """

OWN RULES (for own_rules only; no field key works in them)
""" + own_rules.LANGUAGE + """

OPTIONS (for options only)
""" + option_widgets.LANGUAGE + "\n"

#: what one widget is set to, alone or as one of a board's
_WIDGET = {
    "widget": {"type": "string"},
    "fields": {"type": "array", "items": {"type": "string"}},
    "measures": {"type": "array", "items": {
        "type": "object", "additionalProperties": False,
        "properties": {"stat": {"type": "string", "enum": list(STATS)}, "field": {"type": "string"}}, "required": ["stat", "field"]}},
    "past_days": {"type": "integer"},
    "changes": {"type": "boolean"},
    "options": {"type": "string"},
}
#: conditions no field holds, in the language of `own_rules`
_OWN = {"type": "array", "items": {"type": "object", "additionalProperties": False,
                                   "properties": {"rule": {"type": "string"}, "name": {"type": "string"}}, "required": ["rule", "name"]}}
#: a second list beside a board's own: a named screen, or rules
_LIST = {
    "name": {"type": "string"}, "screen": {"type": "string"}, "criteria": {"type": "string"}, "own_rules": _OWN,
    "sort_key": {"type": "string"}, "sort_dir": {"type": "string", "enum": ["desc", "asc"]}, "top_n": {"type": "integer"},
}


def _all(parts: dict) -> dict:
    return {"type": "object", "additionalProperties": False, "properties": parts, "required": list(parts)}


_TOOL = {
    "name": TOOL_NAME,
    "description": "The plan for this one request. Every part is present; a part that does not apply is empty.",
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "kind": {"type": "string", "enum": list(KINDS)},
            "from_open": {"type": "boolean"},
            "name": {"type": "string"},
            "criteria": {"type": "string"},
            "own_rules": _OWN,
            "sort_key": {"type": "string"},
            "sort_dir": {"type": "string", "enum": ["desc", "asc"]},
            "rank": {"type": "array", "items": {
                "type": "object", "additionalProperties": False,
                "properties": {"key": {"type": "string"}, "weight": {"type": "number"}, "lower_is_better": {"type": "boolean"}},
                "required": ["key", "weight", "lower_is_better"]}},
            "top_n": {"type": "integer"},
            "pool": {"type": "string", "enum": ["default", "all", "uct"]},
            "tickers": {"type": "array", "items": {"type": "string"}},
            "lists": {"type": "array", "items": {"type": "string"}},
            "columns": {"type": "array", "items": {"type": "string"}},
            "rows": {"type": "string", "enum": list(ROWS)},
            "day": {"type": "string"},
            **_WIDGET,
            "list_name": {"type": "string"},
            "board": {"type": "array", "items": _all({**_WIDGET, "of_list": {"type": "integer"}})},
            "more_lists": {"type": "array", "items": _all(_LIST)},
            "screens": {"type": "array", "items": {"type": "string"}},
            "formula": {"type": "string"},
            "notes": {"type": "array", "items": {"type": "string"}},
            "say": {"type": "string"},
        },
    },
}
_TOOL["input_schema"]["required"] = list(_TOOL["input_schema"]["properties"])

_CACHE_S = 600.0
_vocab_memo: tuple[float, dict] | None = None


def vocabulary() -> dict[str, dict[str, str]]:
    """{list field: {a value as a member reads it: what the engine stores}}, from the data itself."""
    global _vocab_memo
    if _vocab_memo and time.monotonic() - _vocab_memo[0] < _CACHE_S:
        return _vocab_memo[1]
    out = {}
    for key, o in filters.field_options().items():
        wire = o.get("wire") or {}
        values = {str(v): str(wire.get(v, v)) for v in o.get("values") or []}
        if values:
            out[key] = values
    groups = its_group.names()
    if groups:
        out["group_name"] = {g: g for g in groups}
    _vocab_memo = (time.monotonic(), out)
    return out


def tables() -> str:
    vocab, seen, lines = vocabulary(), {}, []
    for f in filters.field_catalog():
        if f.get("agent_omit"):
            continue
        lines.append(f"{f['key']} | {f['label']} | {f['type']}" + (f" | {f['unit']}" if f.get("unit") else "") + nl_compile.about(f["key"]))
    # how its group moves today, and how many ready-made lists it is on: what the member's own lists of those ask about
    for f in filters.worked_out().values():
        lines.append(f"{f['key']} | {f['label']} | {f['type']}" + (f" | {f['unit']}" if f.get("unit") else "") + f" | {f['description']}")
    lines += ["", "COLUMNS THAT ARE NOT RULES (for columns only)"] + [f"{k} | {v}" for k, v in SHOW_ONLY.items()]
    lines += ["", "VALUES OF THE LIST FIELDS"]
    for key, values in vocab.items():
        names = tuple(values)
        lines.append(f"{key}: same values as {seen[names]}" if names in seen else f"{key}: {'; '.join(names)}")
        seen.setdefault(names, key)
    return "\n".join(lines)


def _system() -> list[dict]:
    return [{"type": "text", "text": f"{SYSTEM}\nFIELDS (key | label | type | unit)\n{tables()}",
             "cache_control": {"type": "ephemeral"}}]


# ── the open screen, in the model's own language ──────────────────────────────────────────────────────

#: to a page that cannot run a rule of its own: what `formula` was before there were any
NO_OWN = ("OWN RULES ARE OFF\nThis page cannot use own_rules: leave it empty. A request that needs one is kind formula, with the request in "
          "formula as one precise sentence. Never approximate it with a field that means something else.")

_SIGN = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<=", "gt_col": ">", "gte_col": ">=", "lt_col": "<", "lte_col": "<="}
_POOL = ("universe", "list", "tickers")


def _values_text(key: str, values: list) -> str:
    said = {wire: name for name, wire in vocabulary().get(key, {}).items()}
    return ", ".join('"' + said.get(str(v), str(v)).replace('"', "") + '"' for v in values)


def write(node: dict) -> str:
    """A logic tree as where-grammar text: `grammar.parse(write(n))` runs the same screen. ValueError for a part the
    language has no words for."""
    for group, joint in (("all", " and "), ("any", " or "), ("none", " or ")):
        if group in node:
            text = joint.join(write(n) if "key" in n else f"({write(n)})" for n in node[group])
            return f"not ({text})" if group == "none" else text
    if "not" in node:
        return f"not ({write(node['not'])})"
    key, op = node.get("key"), node.get("op")
    f = filters.field(key)
    if not f or key in filters.RETIRED:
        raise ValueError(f"no words for {key!r}")
    if op in ("in", "not_in") and node.get("values"):
        return f"{key} {'not in' if op == 'not_in' else 'in'} [{_values_text(key, node['values'])}]"
    if op == "contains":
        return f"{key} in [{_values_text(key, [node['value']])}]" if filters.is_token_list(key) else f'{key} contains "{node["value"]}"'
    if op == "eq" and f["type"] == "bool":
        return f"{key} = {'true' if node.get('value') else 'false'}"
    if op == "eq" and f["type"] == "enum":
        return f"{key} in [{_values_text(key, [node['value']])}]"
    if op == "eq":
        return f"{key} = {node['value']:g}"
    if op == "between":
        return f"{key} between {node['min']!r} and {node['max']!r}"
    if op in _SIGN:
        right = node["other"] if op.endswith("_col") else node["max" if op[0] == "l" else "min"]
        return f"{key} {_SIGN[op]} {right}"
    raise ValueError(f"no words for {op!r}")


def _scans(f: dict) -> list[str]:
    return [str(h) for h in (f["value"] if isinstance(f.get("value"), list) else [f.get("value")]) if h]


def _own_of(screen: dict) -> list[dict]:
    """The rules of its own a screen has, as the model writes them. The page keeps the words beside the scan's name."""
    said = [r for f in screen.get("filters") or [] if f.get("key") == "scan" and isinstance(f.get("own"), list) for r in f["own"] if isinstance(r, dict)]
    return [{"rule": str(r.get("rule") or "")[:own_rules.MAX_TEXT], "name": str(r.get("name") or "")[:60]} for r in said][:own_rules.MAX_RULES]


def _split_open(screen: dict) -> tuple[str, list[dict], dict | None]:
    """(its rules as text, the filters kept as they are, the logic kept as it is). Rules of its own are `_own_of`."""
    said, kept = [], []
    for f in screen.get("filters") or []:
        if f.get("key") == "universe":
            continue                                    # the pool is said on its own line
        if f.get("key") == "scan" and isinstance(f.get("own"), list):
            told = {str(r.get("handle")) for r in f["own"] if isinstance(r, dict)}
            rest = [h for h in _scans(f) if h not in told]
            if rest:                                    # a saved scan beside them
                kept.append({"key": "scan", "op": "in", "value": rest[0] if len(rest) == 1 else rest})
            continue
        try:
            if f.get("key") in _POOL:
                raise ValueError("a pool")
            said.append(write(f))
        except (ValueError, KeyError, TypeError):
            kept.append(f)
    tree = screen.get("logic")
    if tree:
        try:
            said.append(f"({write(tree)})")
            tree = None
        except (ValueError, KeyError, TypeError, AttributeError):
            pass
    return " and ".join(said), kept, tree or None


def _widget_text(w: dict) -> dict:
    """A widget of the plan on show, in the words the model answers in."""
    said = {k: v for k, v in w.items() if k not in ("options", "stock")}
    return {**said, "options": option_widgets.write(w.get("widget"), w.get("options"), w.get("stock"))}


def _board_text(board: dict) -> str:
    """The board plan the member is reading, in the words the model answers in."""
    more = []
    for s in board.get("more") or []:
        rank, sort = s.get("rank") or {}, s.get("sort") or {}
        by = (rank.get("criteria") or [{}])[0]
        more.append({"name": s.get("name") or "", "criteria": _split_open(s)[0], "own_rules": _own_of(s), "sort_key": by.get("key") or sort.get("key") or "",
                     "sort_dir": ("asc" if by.get("ascending") else "desc") if by.get("key") else sort.get("dir") or "desc", "top_n": rank.get("top_n") or 0})
    return "BOARD PLAN\n" + json.dumps({"name": board.get("name") or "", "board": [_widget_text(w) for w in board.get("widgets") or []], "more_lists": more})


def _message(text: str, screen: dict | None, widgets: list[dict], screens: list[str], board: dict | None = None, own: bool = False,
             widget: dict | None = None) -> str:
    parts = []
    if screen:
        rules, kept, tree = _split_open(screen)
        pool = next((f.get("value") for f in screen.get("filters") or [] if f.get("key") == "universe"), None)
        rank = screen.get("rank") or {}
        parts.append("OPEN SCREEN\n" + json.dumps({
            "name": screen.get("name") or "", "criteria": rules, "own_rules": _own_of(screen), "sort": screen.get("sort") or None,
            "rank": [{k: c.get(k) for k in ("key", "weight", "ascending")} for c in rank.get("criteria") or []],
            "top_n": rank.get("top_n") or 0, "pool": pool or "default", "columns": screen.get("columns") or [],
        }) + ("\nIt also has parts you cannot see (one of the person's own lists, scans or calculations). They stay when from_open is true."
              if kept or tree else ""))
    if board:
        parts.append(_board_text(board))
    if widget and widget.get("widget") in option_widgets.KINDS:
        parts.append("OPTIONS WIDGET\n" + json.dumps({k: v for k, v in _widget_text(widget).items() if k in ("widget", "options")}))
    if widgets:
        parts.append("WIDGETS (key | name | what it shows)\n" + "\n".join(f"{w['type']} | {w['name']} | {w['about']}" for w in widgets))
    if screens:
        parts.append("SCREENS (names)\n" + "\n".join(screens))
    if not own:
        parts.append(NO_OWN)
    parts.append(f"TODAY\n{_today():%A, %Y-%m-%d}")
    return "\n\n".join(parts + [f"REQUEST\n{text}"])


# ── the checks ────────────────────────────────────────────────────────────────────────────────────────

def _fields() -> list[str]:
    return [*filters.FILTERS, *filters.worked_out()]


def _near(word: str, known: list[str]) -> str:
    low = {k.lower(): k for k in known}
    hits = difflib.get_close_matches(word.lower(), list(low), n=4, cutoff=0.5) or [k for k in low if word.lower() in k][:4]
    return f"; the closest are {', '.join(repr(low[h]) for h in hits)}" if hits else ""


def settle_values(node: dict, problems: list[str]) -> dict:
    """The tree with every list value as the engine stores it. A value the data does not hold is a problem, by name."""
    if "key" not in node:
        k = next(iter(node))
        return {k: settle_values(node[k], problems)} if k == "not" else {k: [settle_values(n, problems) for n in node[k]]}
    known = vocabulary().get(node["key"])
    if not known or not {"value", "values"} & set(node):
        return node
    by_name = {**{w.strip(",").lower(): w for w in known.values()}, **{n.lower(): w for n, w in known.items()}}
    word = str(node.get("value", ""))
    if node["op"] == "contains" and not filters.is_token_list(node["key"]):
        if not any(word.lower() in n for n in by_name):
            problems.append(f"no {node['key']} contains '{word}'")
        return node
    out = []
    for v in node.get("values") if "values" in node else [word]:
        wire = by_name.get(str(v).strip(", ").lower())
        if wire is None:
            problems.append(f"'{v}' is not a value of {node['key']}{_near(str(v), list(known))}")
        out.append(wire or v)
    return {**node, "values": out} if "values" in node else {**node, "value": out[0]}


def _column(key: str) -> str | None:
    """The column that shows this field, or None when there is none."""
    key = SHOWN_AS.get(key, key)
    if key in filters.worked_out():
        return key
    return key if key in snapshot_db.COLUMNS and (key in SHOW_ONLY or key in SHOWN_AS.values() or key in filters.FILTERS) else None


def _parts(tree: dict) -> list[dict]:
    """The rules that must all hold, one by one: what a member can take out on its own."""
    return list(tree["all"]) if "all" in tree else [tree]


def _said(node: dict) -> dict:
    """{"text", "sub"}: one rule in words, and the lines under it when it is a group."""
    head, *under = grammar.explain(node)
    return {"text": head["text"], "sub": ["\u2003" * (r["depth"] - 1) + r["text"] for r in under]}


def _measure(m: dict, problems: list[str]) -> dict:
    """One figure as the page asks for it. A statistic of a field it cannot be worked out for is a problem, by name."""
    stat, key = m.get("stat"), str(m.get("field") or "").strip()
    if stat not in STATS:
        problems.append(f"'{stat}' is not a stat")
    if stat not in STATS or stat == "count":
        return {"stat": "count", "field": None}
    f, wants = filters.field(key), "bool" if stat == "share" else "range"
    if not f:
        problems.append(f"'{key}' is not a field{_near(key, _fields())}")
    elif f["type"] != wants:
        problems.append(f"{stat} of {key}: {key} is not a {'yes/no field' if wants == 'bool' else 'number'}")
    return {"stat": stat, "field": key}


def _set_to(raw: dict, widgets: list[dict], problems: list[str]) -> dict:
    """One widget and what it is set to: a key the page offered, fields that exist, figures that can be worked out."""
    out = {"widget": str(raw.get("widget") or "").strip(), "fields": [str(k).strip() for k in raw.get("fields") or [] if str(k).strip()][:4]}
    if out["widget"] not in {w["type"] for w in widgets}:
        problems.append(f"'{out['widget']}' is not one of the WIDGETS")
    if out["widget"] in option_widgets.KINDS:
        opts, stock, wrong = option_widgets.read(out["widget"], raw.get("options"))
        problems += [f"options: {w}" for w in wrong]
        return {**out, "fields": [], "measures": [], "past_days": 0, "changes": False, "options": opts, "stock": stock}
    problems += [f"'{k}' is not a field{_near(k, _fields())}" for k in out["fields"] if not filters.field(k)]
    out.update(past_days=max(0, int(raw.get("past_days") or 0)), changes=bool(raw.get("changes")))
    return {**out, "measures": [_measure(m, problems) for m in (raw.get("measures") or [])[:MAX_MEASURES]]}


def _board(raw: dict, widgets: list[dict], screens: list[str] | None, user_id, problems: list[str], screen: dict | None = None, own: bool = False) -> dict:
    """{"board": its widgets, each with the number of the list it is about, "more": the lists beside its own, each a plan}."""
    more = []
    # Lists side by side are searched among the same stocks: one of rules takes the pool of the board's own.
    pool = raw.get("pool") if raw.get("pool") in ("all", "uct") else next(
        (f.get("value") for f in (screen or {}).get("filters") or [] if raw.get("from_open") and f.get("key") == "universe"), "default")
    for i, one in enumerate((raw.get("more_lists") or [])[:MAX_MORE_LISTS], 2):
        best = int(one.get("top_n") or 0) if one.get("sort_key") else 0
        rank = [{"key": one["sort_key"], "weight": 1, "lower_is_better": one.get("sort_dir") == "asc"}] if best > 0 else []
        sub, wrong = check({"kind": "screen", **{k: one.get(k) for k in ("name", "criteria", "own_rules", "sort_key", "sort_dir")}, "rank": rank, "top_n": best,
                            "pool": "default" if one.get("screen") else pool, "screens": [one["screen"]] if one.get("screen") else []}, screen=None, widgets=[], screens=screens, user_id=user_id, own=own)
        problems += [f"list {i}: {w}" for w in wrong]
        more.append(sub)
    items = []
    for one in (raw.get("board") or [])[:MAX_BOARD]:
        at = int(one.get("of_list") or 1)
        if not 1 <= at <= 1 + len(more):
            problems.append(f"'{one.get('widget')}' is about list {at}, and the board has {1 + len(more)}")
        items.append({**_set_to(one, widgets, problems), "of_list": at})
    if not items:
        problems.append("board is empty: it needs its widgets")
    return {"board": items, "more": more}


def _named(names: list[str], known: list[str], problems: list[str]) -> list[str]:
    by_name = {k.strip().lower(): k for k in reversed(known)}
    out = []
    for n in names:
        hit = by_name.get(n.strip('"').lower())
        if hit is None:
            problems.append(f"'{n}' is not one of the SCREENS{_near(n, known)}")
        elif hit not in out:
            out.append(hit)
    return out[:2]


def _today() -> date:
    return datetime.now(ZoneInfo("America/New_York")).date()


def _past_day(said: str, problems: list[str]) -> str | None:
    """The past day a list is asked for. Today's list is the plain one."""
    from . import asof_scan
    if not said:
        return None
    try:
        ymd, today = asof_scan.ymd_int(said), asof_scan.ymd_int(_today().isoformat())
    except ValueError:
        problems.append(f"day '{said[:20]}' is not a date like 2026-12-01")
        return None
    if ymd == today:
        return None
    if ymd > today or ymd < asof_scan.EARLIEST_YMD:
        problems.append(f"day must be a past day, from {asof_scan.ymd_text(asof_scan.EARLIEST_YMD)} on")
        return None
    return asof_scan.ymd_text(ymd)


def _own(asked: list, allowed: bool, problems: list[str]) -> dict | None:
    """The rules of its own as ONE scan filter (a list reads a scan by its name; several must all hold), or None. Each keeps its words,
    and what it was read as, taken from what will run and never from the words."""
    asked = [r for r in asked or [] if isinstance(r, dict) and str(r.get("rule") or "").strip()]
    if not asked:
        return None
    if not allowed:
        problems.append("own_rules cannot be used on this page: answer kind formula, with the request in formula")
        return None
    if len(asked) > own_rules.MAX_RULES:
        problems.append(f"at most {own_rules.MAX_RULES} own_rules: join the ones that belong together with and")
    out = {}
    for i, r in enumerate(asked[:own_rules.MAX_RULES], 1):
        name = str(r.get("name") or "").strip().strip('"')[:60] or "My rule"
        try:
            doc = own_rules.definition(str(r["rule"]), name)
        except own_rules.RuleError as e:
            problems.append(f"own_rules {i}: {e}")
            continue
        out.setdefault(own_rules.handle(doc), {"handle": own_rules.handle(doc), "name": name, "rule": str(r["rule"]).strip(), "lines": own_rules.say(doc["compute"]["ast"])})
    return _scan_filter(list(out.values()), []) if out else None


def _scan_filter(own: list[dict], saved: list[str]) -> dict:
    names = [*[r["handle"] for r in own], *[h for h in saved if h not in {r["handle"] for r in own}]]
    return {"key": "scan", "op": "in", "value": names[0] if len(names) == 1 else names, "label": " and ".join(r["name"] for r in own), "own": own}


def check(raw: dict, *, screen: dict | None, widgets: list[dict], screens: list[str] | None = None, user_id=None, boards: bool = False,
          own: bool = False) -> tuple[dict, list[str]]:
    """The model's plan -> (what the page places, what is wrong with it). `problems` empty = every part runs."""
    problems: list[str] = []
    text = lambda k: str(raw.get(k) or "").strip()      # noqa: E731
    many = lambda k: [str(v).strip() for v in raw.get(k) or [] if str(v).strip()]      # noqa: E731
    kind = raw.get("kind")
    plan: dict[str, Any] = {"kind": kind, "name": text("name").strip('"')[:60], "notes": [n[:240] for n in many("notes")][:8]}
    if kind not in KINDS:
        return plan, [f"kind must be one of {', '.join(KINDS)}"]
    if kind == "cannot":
        return {**plan, "say": text("say")[:240] or "That isn't something the Screener can show."}, []
    if kind == "formula":
        return {**plan, "formula": text("formula")[:600]}, [] if text("formula") else ["formula is empty"]

    if kind == "board" and not boards:
        return plan, ["a whole board cannot be made on this page: send the one screen or widget the request is most about, and say in notes what was left out"]

    columns = []
    for key in many("columns"):
        if key == "ticker":
            continue                                    # always shown
        col = _column(key)
        if col is None:
            problems.append(f"'{key}' is not a column{_near(key, [*_fields(), *SHOW_ONLY])}")
        elif col not in columns:
            columns.append(col)
    rows = raw.get("rows") if raw.get("rows") in ("list", "charts") or (raw.get("rows") == "table" and columns) else None
    plan.update(columns=columns[:MAX_COLUMNS], rows=rows, day=_past_day(text("day"), problems) if kind not in ("widget", "board") else None)
    if kind == "columns":
        return plan, problems or ([] if columns or rows or plan["day"] else ["columns, rows and day are all empty"])
    if kind == "widget":
        plan.update(_set_to(raw, widgets, problems))
    if kind == "board":
        plan.update(_board(raw, widgets, screens, user_id, problems, screen, own), list_name=text("list_name").strip('"')[:60])
    named = plan["screens"] = _named(many("screens"), screens or [], problems)

    # Built on a screen of another name, it is not a change to the open one.
    from_open = bool(raw.get("from_open") and screen and not named)
    flat: list[dict] = []
    tree = said_tree = None
    kept, kept_tree = [], None
    if from_open:
        _rules, kept, kept_tree = _split_open(screen)
    if text("criteria"):
        try:
            said_tree = grammar.parse(text("criteria"))
            logic.validate(said_tree)
            if not from_open:  # a member's own rule on the open screen stays as they wrote it
                nl_compile.check_sides(said_tree)
            tree = settle_values(said_tree, problems)
        except ValueError as e:
            problems.append(f"criteria: {e}")
            tree = None
    simple = nl_compile.flatten_to_filters(tree) if tree else None
    if simple:
        flat, tree = simple, None
    ruled = _own(raw.get("own_rules"), own, problems)
    if ruled:
        scans = [f for f in kept if f.get("key") == "scan"]
        kept = [f for f in kept if f.get("key") != "scan"]
        flat = [*flat, _scan_filter(ruled["own"], [h for f in scans for h in _scans(f)])]
    rules = [_said(n) for n in _parts(said_tree)] if tree else []
    if kept_tree:
        rules = [{"text": "Your own calculation or scan, as it was", "sub": []} for _ in _parts(kept_tree)] + rules
        tree = {"all": _parts(kept_tree) + (_parts(tree) if tree else [])}
    pool = raw.get("pool")
    if pool in ("all", "uct"):
        flat.append({"key": "universe", "op": "eq", "value": pool})
    elif from_open:
        flat += [f for f in screen.get("filters") or [] if f.get("key") == "universe"]
    tickers = list(dict.fromkeys(t.upper().lstrip("$") for t in many("tickers")))[:MAX_TICKERS]
    lists = many("lists")
    for name in lists:
        try:
            flat += grammar.resolve_scopes([[{"kind": "list", "value": name.lower().lstrip("#").replace(" ", "_")}]], user_id)
        except ValueError:
            raise CompileError(f'You have no single list called "{name[:60]}". Use its exact name, or leave it out.') from None
    if tickers:
        flat.append({"key": "tickers", "op": "in", "values": tickers})
    said = {f["key"] for f in flat}
    flat += [f for f in kept if f.get("key") not in said or f.get("key") == "scan"]

    rank = None
    if raw.get("rank"):
        try:
            asked = {"criteria": [{"key": c.get("key"), "weight": c.get("weight") or 1, "ascending": bool(c.get("lower_is_better"))}
                                  for c in raw["rank"]], **({"top_n": raw["top_n"]} if raw.get("top_n") else {})}
            ranking.parse(asked)
            rank = asked
        except ValueError as e:
            problems.append(f"rank: {e}")
    sort = None
    if text("sort_key"):
        sort = {"key": text("sort_key"), "dir": "asc" if raw.get("sort_dir") == "asc" else "desc"}
        if sort["key"] not in snapshot_db.COLUMNS and sort["key"] not in filters.worked_out():
            problems.append(f"'{sort['key']}' cannot be sorted by{_near(sort['key'], _fields())}")
        elif rank and sort["key"] not in [c["key"] for c in rank["criteria"]]:
            sort["in_rank"] = True                      # "the top 20 by RS, sorted by today's change": the ranking picks them
    elif from_open and (not rank or (screen.get("sort") or {}).get("in_rank")):
        sort = screen.get("sort")
    spec = {"filters": flat, "logic": tree, "sort": sort, "rank": rank}
    has_screen = bool(tree or rank or sort or [f for f in flat if f["key"] != "universe"])
    if kind == "screen" and not has_screen and not (from_open or named or pool in ("all", "uct")):
        problems.append("a screen needs at least one rule, ranking, order, ticker or list")
    asked_for = bool(text("criteria") or ruled or rank or tickers or lists)
    if kind == "widget" and plan["widget"] in option_widgets.KINDS:
        # It is about contracts: a set of stocks is another widget's. Symbols are in its options too, and need no second say.
        if text("criteria") or ruled or rank or lists or (named and named != [(screen or {}).get("name")]):
            problems.append("an options widget holds no list of stocks: plan a board with that list, this widget with of=list, and a chart")
        elif plan["options"].get("of") == "list" and not screen:
            problems.append("of=list, and no list is open: name the stocks, leave of= out, or plan a board with the list it is about")
        return {**plan, "screens": []}, problems
    if kind == "board" and not (has_screen or screen or named) and any(w["of_list"] == 1 and (w.get("options") or {}).get("of") == "list" for w in plan["board"]):
        problems.append("of=list, and this board has no list of its own: fill the screen parts, or leave of= out")
    if kind == "board" and from_open and not asked_for:
        plan["from_open"] = True                        # its list stays as it is, and the page has it
    elif kind == "screen" or asked_for or (kind == "board" and has_screen):
        plan.update(spec=spec, rules=rules, lists=lists, from_open=from_open, kept=bool(kept or kept_tree or (ruled and scans)))
    return plan, problems


# ── the call ──────────────────────────────────────────────────────────────────────────────────────────

def _call(messages: list[dict]) -> dict:
    """One ask: {"id", "input"} of the plan the model emitted. CompileError when it emitted none."""
    from api.services import capped_call, door_call_shape
    from api.services.engine import _get_anthropic_client
    client = _get_anthropic_client().with_options(max_retries=0, timeout=CALL_TIMEOUT_S)
    ends = time.monotonic() + TURN_S
    msg = door_call_shape.create(lambda **r: client.messages.create(**r), dict(
        model=model(), max_tokens=MAX_TOKENS, system=_system(), tools=[_TOOL], tool_choice={"type": "tool", "name": TOOL_NAME},
        output_config={"effort": "low"}, messages=messages), lambda: ends - time.monotonic())
    if not capped_call.is_cut(msg):
        for block in getattr(msg, "content", None) or []:
            if getattr(block, "type", None) == "tool_use" and block.name == TOOL_NAME:
                return {"id": block.id, "input": dict(block.input or {})}
    raise CompileError("That could not be read as a request for the Screener. Try saying it another way.")


def create(text: str, *, screen: dict | None = None, widgets: list[dict] | None = None, screens: list[str] | None = None, user_id=None,
           boards: bool = False, board: dict | None = None, own: bool = False, widget: dict | None = None,
           caller: Callable[[list[dict]], dict] | None = None) -> dict[str, Any]:
    """The sentence -> a plan (see `check`). Raises CompileError with a sentence for the member. Does not meter.
    `board`, `widget`: the board or the options widget of the plan on show, for a sentence that changes it."""
    text = (text or "").strip()
    if not text:
        raise CompileError("Say what you want to see.")
    if len(text) > nl_compile.MAX_ENGLISH:
        raise CompileError(f"Keep it under {nl_compile.MAX_ENGLISH} characters.")
    caller, widgets = caller or _call, widgets or []
    messages = [{"role": "user", "content": _message(text, screen, widgets, screens or [], board if boards else None, own, widget)}]
    out = caller(messages)
    plan, problems = check(out["input"], screen=screen, widgets=widgets, screens=screens, user_id=user_id, boards=boards, own=own)
    if problems:
        messages = messages + [
            {"role": "assistant", "content": [{"type": "tool_use", "id": out["id"], "name": TOOL_NAME, "input": out["input"]}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": out["id"], "is_error": True,
                                          "content": "The screener refused this plan:\n- " + "\n- ".join(problems)
                                                     + "\nSend the whole plan again, corrected."}]}]
        out = caller(messages)
        plan, problems = check(out["input"], screen=screen, widgets=widgets, screens=screens, user_id=user_id, boards=boards, own=own)
        if problems:
            raise CompileError(f"That could not be turned into something the Screener can run ({problems[0]}). Try saying it another way.")
    return plan
