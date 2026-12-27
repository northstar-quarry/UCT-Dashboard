"""What a widget about options is set to: as text the planner writes (`nl_create`), and as the page keeps it.

The Screener's options widgets are the page's (`app/src/pages/screener/workspace/options/asks.js`); this is what Create may set
on one. The model writes `key=value` pairs, as it writes a screen's rules as text; what they say is checked by the option
screener's own reader (`options_screener.normalize_query`), so nothing reaches the page that the screen would refuse. A pair
that cannot be read is a problem by name, and goes back to the model with the others.

The numbers are the options log's, one snapshot at each close. Nothing here is a live quote, and nothing places a trade.
"""
from __future__ import annotations

import re

from api.services.research import options_screener as log

CONTRACTS, VOLUME, RANK, INTEREST, CONTRACT = "screenOptList", "screenOptVolume", "screenOptRank", "screenOptInterest", "screenOptContract"
KINDS = (CONTRACTS, VOLUME, RANK, INTEREST, CONTRACT)
#: which stocks a widget can be about: every one, the one being looked at, the ones on the list it is linked to
SCOPES = {CONTRACTS: ("every", "stock", "list"), VOLUME: ("every", "list"), RANK: ("every", "list"), INTEREST: ("every", "stock"), CONTRACT: ("stock",)}
FLOORS = (0, 1000, 5000, 10000, 25000)
SORTS = {CONTRACTS: ("iv", "volume", "open_interest", "spread_pct", "abs_delta", "dte", "otm_pct", "ask", "underlying"),
         VOLUME: ("ratio", "volume", "call_share", "average", "underlying"), RANK: (), INTEREST: ("change", "change_pct", "oi", "underlying"), CONTRACT: ()}
#: the filters of a contract, as the option screener names them
FILTERS = tuple(log._RANGE)
_CHOICES = {VOLUME: {"floor": tuple(map(str, FLOORS))}, RANK: {"end": ("high", "low"), "floor": tuple(map(str, FLOORS))}, INTEREST: {"by": ("stocks", "contracts"), "side": ("call", "put", "any")}}
MOST_STOCKS = log.MAX_UNDERLYINGS
_PAIRS = (("dte_min", "dte_max"), ("otm_min", "otm_max"), ("delta_min", "delta_max"), ("iv_min", "iv_max"), ("bid_min", "ask_max"))
MAX_TEXT = 600

LANGUAGE = """`key=value` pairs with commas between; numbers are plain (iv_min=60 is 60%, ask_max=2 is $2). Every pair may be left out.
In all of them, stocks= names the stocks the person named, with spaces between (stocks=NVDA AMD), and of= says which others: of=stock is the one being looked at, of=list the ones on the list the widget is about, of=every the whole market. Leave out of= when stocks= is there.
- screenOptList, single contracts. type=call or type=put. dte_min, dte_max: days until it expires. otm_min, otm_max: percent out of the money, below zero is in the money. delta_min, delta_max: 0 to 1, without its sign. iv_min, iv_max: percent. bid_min, ask_max: dollars a share. spread_max: percent of the middle. oi_min: open interest. volume_min: contracts that day. sort= iv, volume, open_interest, spread_pct, abs_delta, dte, otm_pct, ask or underlying, with order=desc or order=asc.
- screenOptVolume, the stocks whose options traded far more than usual. floor= the fewest contracts that day: 0, 1000, 5000, 10000 or 25000. sort= ratio, volume, call_share or average, with order=.
- screenOptRank, the stocks by where IV stands in its own range. end=high or end=low. floor= the fewest contracts open: 0, 1000, 5000, 10000 or 25000 (25000 unless it is said).
- screenOptInterest, where contracts were opened and closed since the day before. by=stocks or by=contracts, side=call or side=put, sort= change, change_pct or oi, with order=. One stock at most.
- screenOptContract, one contract up close. Only stocks=, one stock."""


def _sort(kind: str, said: dict, wrong: list[str]) -> dict | None:
    key, order = said.get("sort"), said.get("order", "desc")
    if order not in ("asc", "desc"):
        wrong.append("order must be asc or desc")
        order = "desc"
    if key is None:
        return None
    if key not in SORTS[kind]:
        wrong.append(f"{kind} cannot be sorted by '{key[:30]}'" + (f"; use {', '.join(SORTS[kind])}" if SORTS[kind] else ""))
        return None
    return {"key": key, "dir": order}


def _rules(said: dict, wrong: list[str]) -> dict:
    """The filters of a contract list, read by the option screener itself."""
    asked = {k: said[k].rstrip("%").lstrip("$") for k in FILTERS if k in said}
    if said.get("type"):
        asked["type"] = said["type"]
    out = {}
    for k, v in asked.items():
        try:
            out.update(log.normalize_query({k: v}))
        except log.BadQuery as e:
            wrong.append(str(e))
    wrong += [f"{k} is without its sign, from 0 to 1" for k in ("delta_min", "delta_max") if not 0 <= out.get(k, 0) <= 1]
    wrong += [f"{lo} is above {hi}: no contract could pass" for lo, hi in _PAIRS if lo in out and hi in out and out[lo] > out[hi]]
    return {k: int(v) if isinstance(v, float) and v.is_integer() else v for k, v in out.items()}


def read(kind: str, text) -> tuple[dict, str | None, list[str]]:
    """The planner's text -> (what the page sets the widget to, the one stock to look at or None, what is wrong with it)."""
    said, wrong, opts = {}, [], {}
    for part in str(text or "")[:MAX_TEXT].split(","):
        if not part.strip():
            continue
        key, eq, value = part.partition("=")
        key, value = key.strip().lower(), value.strip().strip("\"'")
        if not eq or not re.fullmatch(r"[a-z_]+", key):
            wrong.append(f"options: '{part.strip()[:40]}' is not a key=value pair")
        elif value:
            said[key] = value if key == "stocks" else value.lower()
    choices = _CHOICES.get(kind, {})
    known = {"stocks", "of", *(("type", *FILTERS) if kind == CONTRACTS else ()), *(("sort", "order") if SORTS[kind] else ()), *choices}
    wrong += [f"{kind} has no option '{k[:30]}'" for k in said if k not in known]

    stock, scope = None, said.get("of")
    if said.get("stocks"):
        try:
            names = log._symbols(re.sub(r"[\s$]+", ",", said["stocks"]))
        except log.BadQuery as e:
            names = []
            wrong.append(str(e))
        if len(names) == 1 and "stock" in SCOPES[kind]:
            stock, scope = names[0], "stock"            # the whole board turns to it, and follows the next one selected
        elif names and "every" in SCOPES[kind] and kind != INTEREST:
            scope = None
            opts.update(of="named", stocks=names)
        elif names:
            wrong.append(f"{kind} is about one stock at a time")
    if scope is not None and scope not in SCOPES[kind]:
        wrong.append(f"of={scope[:20]} is not one {kind} has: {', '.join(SCOPES[kind])}")
    elif scope not in (None, "every") and kind != CONTRACT:
        opts["of"] = scope

    if kind == CONTRACTS:
        rules = _rules(said, wrong)
        if rules:
            opts["rules"] = rules
    for key, allowed in choices.items():
        if key in said and said[key] not in allowed:
            wrong.append(f"{key} must be one of {', '.join(allowed)}")
        elif key in said and said[key] not in ("any", "high", "stocks"):    # what it is by itself is not written down
            opts[key] = int(said[key]) if key == "floor" else said[key]
    sort = _sort(kind, said, wrong)
    if sort:
        opts["sort"] = sort
    return opts, stock, wrong


def write(kind: str, opts: dict | None, stock: str | None = None) -> str:
    """A widget's settings as the page has them, in the planner's words: `read(kind, write(kind, opts))` gives them back."""
    if kind not in KINDS or not isinstance(opts, dict):
        return ""
    said, of = [], opts.get("of")
    names = [s for s in opts.get("stocks") or [] if isinstance(s, str) and log._SYM.match(s)][:MOST_STOCKS] if of == "named" else [stock] if stock and log._SYM.match(str(stock)) else []
    if names:
        said.append(f"stocks={' '.join(names)}")
    elif of in SCOPES[kind]:
        said.append(f"of={of}")
    rules = opts.get("rules") if kind == CONTRACTS and isinstance(opts.get("rules"), dict) else {}
    if rules.get("type") in ("call", "put"):
        said.append(f"type={rules['type']}")
    said += [f"{k}={rules[k]:g}" for k in FILTERS if isinstance(rules.get(k), (int, float)) and not isinstance(rules.get(k), bool)]
    said += [f"{k}={opts[k]}" for k, allowed in _CHOICES.get(kind, {}).items() if str(opts.get(k)) in allowed]
    sort = opts.get("sort")
    if isinstance(sort, dict) and sort.get("key") in SORTS[kind]:
        said += [f"sort={sort['key']}", f"order={'asc' if sort.get('dir') == 'asc' else 'desc'}"]
    return ", ".join(said)
