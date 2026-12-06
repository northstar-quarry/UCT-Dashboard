"""The model's STUDY GUIDE: what it needs to WRITE a study.run plan, in the same request that offers study.run.

Live failure (2026-12-02, planner v1, an armed admin): the request carried study.catalog + study.run, but study.run's
summary only said "a plan of steps from study.catalog". Planner v1 is one model call: study.catalog's answer goes to the
member, never back to the model, so the model never saw a dataset id, a field, an operator or the plan format. It could
not write a plan, so a research question fell through to the "can't answer from UCT's data yet" rule.

This text closes that gap on EVERY path that renders the action catalog (turn._catalog_lines: v1, NL-1, compact; handed
over by the gateway as study.run's Kind.guide while the kind is activated): when study.run is offered, the request carries
the armed datasets (EXACTLY UCT_AGENT_STUDY_DATASETS with their gates open, read through the door:
`policy.project_for_model("catalog.describe", ...)`), the operators (from the operator registry), the plan and series-reference
formats, and worked plans that `plan.validate` accepts (pinned by tests/test_uct_agent_study_guide.py, so the guide
cannot drift from the validator).

VALUE-FREE (S1, design §6.1): schema only — dataset ids, titles, key names, field keys, operator names. Nothing here
reads a store or calls a provider. It is a pure function of the registries and the study env, like catalog.describe.
"""
from __future__ import annotations

import json
import os

#: worked plans, one per common shape. Placeholders only (a symbol key, thresholds); never a market value.
EXAMPLES = (
    ("what a series did in the N sessions after another series' event, since a year (an event study across datasets)",
     {"v": 1, "dates": {"from": "2015"}, "nodes": [
         {"id": "n1", "op": "find", "in": {"x": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}},
          "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all"}},
         {"id": "n2", "op": "forward", "in": {"s": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": ["pct_above_50sma"]},
                                             "at": "$n1"},
          "args": {"horizons": [{"sessions": 20}], "kind": "change"}},
         {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "pct_above_50sma.20s"}}],
      "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}),
    ("a series' value on each event day, and a stock's return after it",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "find", "in": {"x": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}},
          "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "episodes": "all"}},
         {"id": "n2", "op": "values_at", "in": {"s": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": ["pct_above_50sma"]},
                                               "at": "$n1"}, "args": {}},
         {"id": "n3", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}, "at": "$n1"},
          "args": {"horizons": [{"sessions": 30}], "kind": "return"}},
         {"id": "n4", "op": "stats", "in": {"t": "$n3"}, "args": {"of": "close.30s"}}],
      "show": {"tables": ["$n2", "$n3", "$n4"], "summary": "stats.v1"}}),
    ("a company's results over its last periods, with year-over-year change",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "read_periods",
          "args": {"ds": "fundamentals.quarterly", "symbols": ["NVDA"], "fields": ["revenue", "net_margin"], "last": 12}},
         {"id": "n2", "op": "period_change", "in": {"t": "$n1"}, "args": {"fields": ["revenue", "net_margin"], "basis": "yoy", "last": 8}}],
      "show": {"tables": ["$n2"], "summary": "period_change.v1"}}),
    # ── multi-dataset research (JAN1 12-14): the condition from one dataset, the outcome or filter from another ──
    ("days one series moved while another dataset's reading held (a condition across two datasets), and what followed",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "find", "in": {"x": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"},
                                          "b": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "net_new_high_low"}},
          "args": {"cond": {"all": [{"s": "x", "op": "lte", "v": -2}, {"s": "b", "op": "gt", "v": 0}]}, "episodes": "all"}},
         {"id": "n2", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}, "at": "$n1"},
          "args": {"horizons": [{"sessions": 20}], "kind": "return"}},
         {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.20s"}}],
      "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}),
    ("what a stock did after its company results turned (a fundamentals condition, a price outcome)",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "read_periods",
          "args": {"ds": "fundamentals.quarterly", "symbols": ["NVDA"], "fields": ["sec.eps_growth_yoy_q"], "last": 24}},
         {"id": "n2", "op": "period_events", "in": {"t": "$n1"},
          "args": {"when": {"s": "sec.eps_growth_yoy_q", "op": "lt", "v": 0}, "turned": True}},
         {"id": "n3", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "NVDA"}, "field": "close"}, "at": "$n2"},
          "args": {"horizons": [{"sessions": 60}], "kind": "return"}},
         {"id": "n4", "op": "stats", "in": {"t": "$n3"}, "args": {"of": "close.60s"}}],
      "show": {"tables": ["$n2", "$n3", "$n4"], "summary": "stats.v1"}}),
    ("outcomes after an event, compared between two regimes read from another series on each event day",
     {"v": 1, "dates": {"from": "2010"}, "nodes": [
         {"id": "n1", "op": "find", "in": {"b": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}},
          "args": {"cond": {"s": "b", "op": "cross_above", "v": 80}, "episodes": "first", "cooldown": "20S"}},
         {"id": "n2", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}, "at": "$n1"},
          "args": {"horizons": [{"sessions": 20}], "kind": "return"}},
         {"id": "n3", "op": "values_at", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "pct_from_sma",
                                                     "params": {"n": 200}}, "at": "$n1"}, "args": {}},
         {"id": "n4", "op": "join", "in": {"a": "$n2", "b": "$n3"}, "args": {"on": "date"}},
         {"id": "n5", "op": "stats", "in": {"t": "$n4"},
          "args": {"of": "close.20s", "split": {"s": "pct_from_sma", "op": "gt", "v": 0}}}],
      "show": {"tables": ["$n4", "$n5"], "summary": "stats.v1"}}),
    # ── calendar studies (P3 seasonality, 2026-12-04): a calendar rule's windows, measured close to close ──
    ("how a symbol did in one month (or quarter, a holiday's week, the sessions before a holiday) every year, "
     "optionally in election years only (a calendar study)",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "calendar_events", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}},
          "args": {"rule": "month", "month": 12}},
         {"id": "n2", "op": "stats", "in": {"t": "$n1"}, "args": {"of": "close.window"}}],
      "show": {"tables": ["$n1", "$n2"], "summary": "stats.v1"}}),
    ("what a symbol did over the N sessions after every Monday (one-session calendar events, measured by forward)",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "calendar_events", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}},
          "args": {"rule": "weekday", "weekday": "mon"}},
         {"id": "n2", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}, "at": "$n1"},
          "args": {"horizons": [{"sessions": 1}], "kind": "return"}},
         {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.1s"}}],
      "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}),
    # ── breadth thrust (P3, 2026-12-04): a fast swing in breadth, and what SPY did after it ──
    ("what SPY did after a Zweig breadth thrust (a named thrust; NYSE breadth)",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "find", "in": {"b": {"ds": "breadth.daily", "key": {"universe": "nyse"}, "field": "adv_share_ema",
                                                "params": {"n": 10}}},
          "args": {"name": "zweig", "episodes": "all"}},
         {"id": "n2", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}, "at": "$n1"},
          "args": {"horizons": [{"sessions": 20}, {"sessions": 60}], "kind": "return", "baseline": True}},
         {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.20s"}}],
      "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}),
    # ── analog studies (2026-12-04): sessions most like a reference, and what followed ──
    ("when a series looked most like today (analogs), with each session's readings, and what followed",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "similar",
          "in": {"a": {"ds": "breadth.daily", "key": {"universe": "us"},
                       "field": ["pct_above_50sma", "pct_above_200sma", "net_new_high_low"]},
                 "fwd": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}},
          "args": {"ref": "today", "top_n": 5, "min_gap": "20S", "profile": True,
                   "horizons": [{"sessions": 20}, {"sessions": 60}], "kind": "return"}}],
      "show": {"tables": ["$n1"], "summary": "similar.v1"}}),
    # ── event -> outcome (research slice, 2026-12-05): a breadth STATE as the event, price as the outcome ──
    ("what SPY did in the N sessions after a breadth reading crossed a level (e.g. US % above the 50-day SMA fell "
     "below 20), against all sessions",
     {"v": 1, "nodes": [
         {"id": "n1", "op": "find", "in": {"b": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}},
          "args": {"cond": {"s": "b", "op": "cross_below", "v": 20}, "episodes": "first", "cooldown": "10S"}},
         {"id": "n2", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}, "at": "$n1"},
          "args": {"horizons": [{"sessions": 10}], "kind": "return", "baseline": True}},
         {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.10s"}}],
      "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}),
)

#: calendar studies (P3 seasonality, 2026-12-04): the closed rule set, and what UCT states with every answer
CALENDAR_RULE = (
    "STUDY CALENDAR (seasonality): calendar_events turns ONE calendar rule into dated events on the NYSE calendar, "
    "from a price close series (field close). rule month {month: 1-12} | quarter {quarter: 1-4} | first_sessions or "
    "last_sessions {n: 1-10, of: month|quarter|year} | before_holiday or after_holiday {n: 1-10, holiday} | "
    "holiday_week {holiday} | weekday {weekday: mon|tue|wed|thu|fri}; optional years: election|midterm (election = "
    "presidential years). holiday is one of new_year, mlk, presidents, good_friday, memorial, juneteenth, "
    "independence, labor, thanksgiving, christmas, or any (every scheduled NYSE holiday); pass a holiday the member "
    "names that is not on this list as its own snake_case name (UCT refuses it by name). Every rule but weekday "
    "measures each window close to close as column close.window: stats {of: close.window} summarises it. weekday "
    "events are single sessions: measure them with forward (a window rule has no close.Ns column). \"the first 5 "
    "sessions of each month\" = rule first_sessions {n: 5, of: month}; sessions are always NYSE trading sessions. Opex, "
    "index rebalances and intraday seasonality are not calendar rules.")


#: R3 2026-12-05 (live: a crossing was asked, every session below the level was studied): what an event IS
EVENTS_RULE = (
    "STUDY EVENTS (find): \"crosses / falls below / drops under X\" = op cross_below (only the session it goes from at "
    "or above X to below; cross_above mirrors it); \"while / when below X\" = op lt (lte, gt, gte: the level). For a "
    "level, episodes first (the default) is the first session of each stretch the condition holds, episodes all is "
    "EVERY session of it; a crossing is one session already. cooldown \"NS\" = at least N sessions between events "
    "(no repeats after a brief bounce); forward non_overlapping: true skips an event inside an earlier event's window. "
    "A return after events is shown against all sessions by default (forward baseline; false to leave it out). UCT "
    "states the event definition in the answer.")


#: breadth thrust (P3, 2026-12-04): the leaf, the derived fields and the one named thrust
THRUST_RULE = (
    "STUDY THRUST (breadth thrust): a find leaf {\"s\": x, \"op\": \"thrust\", \"v\": [from, to], \"within\": N} is the "
    "session x reaches `to` or more after standing at `from` or less within the N sessions before (e.g. % above the "
    "50-day SMA from 20 to 80 within 10 sessions). breadth.daily also has adv_share (advancers / (advancers + "
    "decliners)) and adv_share_ema (its EMA; params {n: 2-50}). A Zweig thrust is find {name: zweig} with no cond, "
    "reading adv_share_ema n 10 on the universe the member names (NYSE when none is named; never swap it). "
    "Measure what followed with forward on price.daily (SPY for the market). One thrust or one calendar rule per "
    "plan.")


#: analog studies (2026-12-04): how to write one; UCT states the similarity criteria to the member
ANALOG_RULE = (
    "STUDY ANALOGS (\"when has breadth looked like today\", \"similar periods\"): one similar step; its inputs are the "
    "measures to compare (1-16 fields of series datasets that list similar) plus \"fwd\": the one series whose outcome "
    "follows, with horizons; args ref (today or a date token), top_n, min_gap (NS: how far apart the sessions are), "
    "weights {field: weight} only when the member says one measure matters more; each similar session's readings are "
    "shown beside today's by default (\"profile\": false only when the member asks for dates alone). The plan's dates "
    "limit which sessions may be similar. UCT "
    "states the similarity criteria (measures, weights, how closeness is measured, the sessions compared) in the answer. "
    "Inputs: at most 5 in all, fwd included; one input carries up to 4 fields of one dataset (16 fields at most). ref today is each "
    "dataset's LATEST available final session (\"the latest readings\"). Summary similar.v1. "
    "One analog step per plan, and never with a calendar rule or a thrust.")

#: AUDIT-2 on #3864 (12-04): the split clause of JOIN_RULE
SPLIT_KNOWN = ("A split must be known on each event's own session: split by a regime or reading at the event "
               "(values_at), never by an outcome measured after it (forward / event_study columns are refused).")
#: multi-dataset research (JAN1 12-14): how to join, and the alignment UCT enforces (and states to the member)
JOIN_RULE = (
    "STUDY JOINS (a condition from one dataset, an outcome or filter from another): a find may take inputs from two "
    "datasets (matched session by session; a session where either is unknown is never an event); forward / backward / "
    "values_at measure ANY series at another step's events; company results become events with read_periods (SEC "
    "fields, sec.*) -> period_events {when: <condition on its columns>, turned: true for 'turned negative / became'}, "
    "dated by the day the filing became public (known_on / filed), never the period end, and starting the session "
    "after it (financial-statement fields have no filing date and are refused there); to compare outcomes between "
    "two regimes, values_at the regime series at the same events, join on date, and stats {of, split: <condition>}. "
    + SPLIT_KNOWN + (
        " Leave forward / event_study / similar entry out: UCT picks it (events from data published after the close, "
        "like breadth, enter at the next session's close; event_close is refused there). When the member names an "
        "entry, carry it as written (entry event_close for the event day's close, next_close for the next session's "
        "close): UCT refuses one it can't use before anything runs, and tells the member which entry it used. For \"what happened after "
        "X\", forward keeps an all-sessions baseline by default (event_study and similar too; baseline false leaves it out): UCT shows it beside the events. UCT "
        "states these alignment rules in the answer."))

#: 2026-12-03 (live: "... since 2015?" reported 2007 and 2008 events): the plan carries the member's time bound
DATES_RULE = (
    "STUDY DATES: when the member limits the time, the plan MUST carry it as top-level \"dates\": {\"from\" or \"after\": D, "
    "\"to\" or \"before\": D}, D = YYYY, YYYY-MM, YYYY-MM-DD, or -NY / -NM / -NW / -NS back from the latest session "
    "(from / to include the year or month named; after / before exclude it). since 2015 = {\"from\": \"2015\"}; "
    "from 2015 to 2020 = {\"from\": \"2015\", \"to\": \"2020\"}; after March 2020 = {\"after\": \"2020-03\"}; "
    "before 2010 = {\"before\": \"2010\"}; during 2022 = {\"from\": \"2022\", \"to\": \"2022\"}; "
    "in the last 5 years = {\"from\": \"-5Y\"}. UCT enforces it on every step's events and rows (earlier data is still "
    "read as look-back) and states the dates it used; never drop or widen it. "
    "An EVENT names the date instead (UCT finds it in the data and states it; never guess the date): D = "
    "{\"anchor\": \"low\" or \"high\", \"in\": YYYY or YYYY-MM} (the lowest / highest close; low = low / bottom, high = "
    "high / peak / top) or {\"anchor\": \"correction\", \"depth\": N} (the last N% decline; add \"point\": \"peak\" or "
    "\"low\" only when the member names one, else UCT asks); add \"symbol\": T for another series than SPY (the S&P 500 "
    "stand-in). since the 2020 low = {\"from\": {\"anchor\": \"low\", \"in\": \"2020\"}}; since the March 2020 bottom = "
    "{\"from\": {\"anchor\": \"low\", \"in\": \"2020-03\"}}; after the 2022 peak = {\"after\": {\"anchor\": \"high\", "
    "\"in\": \"2022\"}}; since the last 10% correction = {\"from\": {\"anchor\": \"correction\", \"depth\": 10}}.")

RULE = (
    "STUDIES (study.run is listed: UCT studies are switched on for this member). A quantitative question about what "
    "happened in UCT's own data — what followed an event, since a year, over N sessions, forward or backward changes, "
    "breadth or positioning around events, a company's results over periods — is planned as ONE study.run op whose plan "
    "uses ONLY the datasets, fields and operators below. This outranks the HISTORICAL rule's \"can't answer it yet\", any "
    "other action's line that says a study is NOT available, and agent.capabilities' \"planned\" topics: never decline or "
    "call such a question future or roadmap work while study.run can express it. Asked which data you can study, plan "
    "study.catalog with ids null and match null (UCT lists the datasets to the member). Map a named index to its ETF "
    "symbol (S&P 500 = SPY, Nasdaq 100 = QQQ) and say so in reply in plain words (e.g. using SPY as the S&P 500 proxy); "
    "UCT's answer also names every symbol studied. The reply states no figure: UCT shows the member the answer.")


def _field_text(f: dict) -> str:
    return f["key"] + ("(N)" if f.get("params") else "")


def _key_text(k: dict) -> str:
    return k["name"] + ("{" + ",".join(k["enum"]) + "}" if "enum" in k else "")


def _describe(ids) -> dict:
    """catalog.describe through THE door (policy.project_for_model, AUDIT D1): the same value-free schema the
    catalog.describe kind returns, never the registry directly (the dataset-ACL rail)."""
    from api.services.uct_agent.study import catalog, policy
    return policy.project_for_model("catalog.describe", catalog.describe(ids, None))


def armed_ids() -> list:
    """The datasets a plan may read right now: listed in UCT_AGENT_STUDY_DATASETS AND every inherited gate open."""
    return [d["id"] for d in _describe(None).get("datasets") or [] if d.get("available") is True]


def dataset_lines() -> list:
    out = []
    for i in armed_ids():
        for d in _describe([i]).get("datasets") or []:
            fields = [_field_text(f) for f in d.get("fields") or [] if f.get("display") is True]
            out.append(f"  {d['id']} [{d['grain']}; key {' '.join(_key_text(k) for k in d.get('keys') or [])}; "
                       f"ops {' '.join(d.get('ops') or [])}] {d['title']}. fields: {', '.join(fields) or 'none'}")
    return out


def operator_lines() -> list:
    from api.services.uct_agent.study import ops as O
    out = []
    for name in sorted(O.OPS):
        spec = O.OPS[name]
        ins = ", ".join(f"{k}: {'|'.join(v)}" for k, v in spec.inputs.items()) or "no inputs"
        out.append(f"  {name}({ins}) -> {spec.out_type}")
    return out


def enabled() -> bool:
    from api.services.uct_agent.study import kinds
    return os.environ.get(kinds.STUDY_ENV, "").strip() == "1"


def guide_lines() -> list:
    """The whole guide, as catalog lines (turn._catalog_lines appends them under study.run). [] while studies are off."""
    if not enabled():
        return []
    ds = dataset_lines()
    lines = [RULE,
             "STUDY DATASETS (exactly these; a plan reading any other dataset is refused):",
             *(ds or ["  (none armed: say studies have no data switched on right now)"]),
             "STUDY PLAN FORMAT: plan = JSON text {\"v\": 1, \"dates\": {...} (optional, below), \"nodes\": [{\"id\": \"n1\", \"op\": <operator>, \"in\": {<input>: "
             "<series ref> | \"$nK\"}, \"args\": {...}}], \"show\": {\"tables\": [\"$nK\", ...], \"summary\": <template>}}. "
             "Ids n1..n99, at most 12 steps, an input names only an EARLIER step. A series ref is {\"ds\": <dataset>, \"key\": "
             "{<key>: <value>}, \"field\": <field> | [<= 4 fields]} (a field listed as name(N) takes a period: add \"params\": {\"n\": N}). "
             "summary templates: stats.v1 (ends in stats), period_change.v1 (ends in period_change), similar.v1 (a similar "
             "step), event_study.v1 (find then event_study), tables.v1 (anything else); a template whose steps the plan "
             "lacks is replaced by the one that fits.",
             DATES_RULE,
             JOIN_RULE,
             CALENDAR_RULE,
             EVENTS_RULE,
             THRUST_RULE,
             ANALOG_RULE,
             "STUDY OPERATORS (inputs -> output):",
             *operator_lines(),
             "STUDY EXAMPLES (valid plans; change datasets, keys, fields, thresholds and horizons to fit the question):"]
    for what, plan in EXAMPLES:
        lines.append(f"  {what}: {json.dumps(plan, separators=(',', ':'))}")
    return lines
