"""Each drawing's track record: how often its kind worked on random liquid charts, against a matched random baseline.

The table (odds.json) is built in the lab by outcome_scoreboard.py + build_odds.py: random (ticker, as-of) charts 2019-2025, v5
run on the bars up to the as-of, then what price did next. Aggregate rates only. The tests are named in odds.json["tests"].
`type_of` is the ONE definition of a drawing's type: the lab scoreboard imports it, so the table and the lookup cannot drift.
"""
from __future__ import annotations

import json
import os

_TABLE = None


def table():
    global _TABLE
    if _TABLE is None:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "odds.json"), encoding="utf-8") as f:
            _TABLE = json.load(f)
    return _TABLE


LEVEL_FAMILIES = (("Volume gap", "volume gap line"), ("Recent hold", "recent hold"), ("Power gap", "power gap"),
                  ("Gap support", "gap zone"), ("Unfilled gap", "gap zone"), ("HVC", "HVC level"),
                  ("Base breakout", "base breakout level"), ("Flat-top", "flat top"), ("Buy point", "flat top"),
                  ("Support", "swing level"), ("Resistance", "swing level"))


def level_family(ptype):
    p0 = ptype.split(" · ")[0]
    for pre, name in LEVEL_FAMILIES:
        if p0.startswith(pre):
            return name + (" (" + ptype.split(" · ")[-1] + ")" if pre == "Volume gap" else "")
    return p0.split(" (")[0]


def setup_family(ptype):
    return ptype.split(" · ")[0].split(" (")[0]


def type_of(o, close):
    """The scoreboard type of one drawing, or None (plans and trendlines are scored elsewhere or not at all)."""
    k, p = o["kind"], o.get("ptype") or ""
    if k in ("hline", "zone"):
        if p.startswith("Plan "):
            return None
        sup = o.get("role") == "Support"
        px = o["price"] if k == "hline" else (o["top"] if sup else o["bot"])
        if (sup and px >= close) or (not sup and px <= close):
            return None
        return ("support: " if sup else "resistance: ") + level_family(p)
    if k == "candle":
        return "setup: " + setup_family(p)
    if k == "base" and o.get("state") == "forming" and o.get("buy_point"):
        return "base: forming, broke out and +10% before -8%"
    return None


def plan_type(plan):
    if not plan or not plan.get("entry"):
        return None
    return "plan: " + (plan["trigger"] if plan["trigger"] in ("pivot", "flat top", "inside day", "UnR") else "setup today")


def lookup(t):
    return table()["rows"].get(t) if t else None


def attach(clean, close, plan=None):
    """Put the record on each drawing it covers (o["odds"]) and return the plan's."""
    for o in clean:
        r = lookup(type_of(o, close))
        if r:
            o["odds"] = r
    return lookup(plan_type(plan))
