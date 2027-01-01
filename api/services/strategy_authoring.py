"""⭐⭐ THE ASSISTANT WRITES STRATEGIES, HELD TO THE BROKER RULES UCT HAS PINNED (2026-11-26, coordinator ruling 1, step 2).

The engine runs `strategy()` scripts: the broker (`app/.../engine/runtime/broker.js`) serves a behaviour only when a
MATCHing TradingView capture pins it (`brokerPins.resolved.json`, the ledger the broker itself reads), and a run that
REACHES an unpinned rule stops there by name (`runtime:strategy-unpinned`). Until now the assistant never wrote one
(`pine_authoring`'s rule 1). Now, on a strategy request only, the script turn is told:

  * the order calls the engine runs -- `pine.js::STRATEGY_ORDER_CALLS`, read through `pine_capabilities`;
  * the broker behaviours it may rely on -- every rule of `brokerRules.js::BROKER_RULES` the ledger pins, in the
    engine's own words (`what`);
  * the behaviours it may NOT rely on -- every rule the ledger does not pin -- and that a request needing one is
    answered `unsupported`, naming the rule.

NOTHING IS RESTATED: the three lists are READ from the engine's files on first use, so a pin landing moves this brief
with no edit here. And the brief is only half: the browser runs every written strategy through the census predicate
(`builder/authoring/strategyGate.js`) before it is offered, so a strategy the broker would refuse is never offered as
built, whatever the brief said. When that gate refuses for an unpinned rule, the refusal comes back marked
(`STRATEGY_WALL_MARK`) and is answered by name with no repair round: the request needs a rule UCT has not confirmed.
"""
from __future__ import annotations

import functools
import json
import os
import re
from typing import Any, Dict, FrozenSet, List, Mapping, Optional, Tuple

_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
_RUNTIME = os.path.join(_ROOT, "app", "src", "components", "chart", "engine", "runtime")
BROKER_RULES_JS = os.path.join(_RUNTIME, "brokerRules.js")
PINS_RESOLVED = os.path.join(_RUNTIME, "brokerPins.resolved.json")

#: The mark a strategy refusal carries back from the browser (`strategyGate.js::STRATEGY_WALL_MARK`).
STRATEGY_WALL_MARK = "strategy-wall"
#: The broker's guard for a rule no capture pins (`brokerRules.js::UNPINNED_GUARD`).
UNPINNED_GUARD = "runtime:strategy-unpinned"

_RULE = re.compile(r"'(B-[A-Z0-9-]+)'\s*:\s*Object\.freeze\(\{\s*capture:\s*(?:'([^']*)'|null)\s*,\s*what:\s*'((?:[^'\\]|\\.)*)'")


@functools.lru_cache(maxsize=1)
def broker_rules() -> Mapping[str, str]:
    """{rule id: what it does}, read from `brokerRules.js::BROKER_RULES`, in the engine's words."""
    src = open(BROKER_RULES_JS, encoding="utf-8").read()
    body = src.split("export const BROKER_RULES", 1)
    if len(body) != 2:
        raise RuntimeError(f"BROKER_RULES not found in {BROKER_RULES_JS}")
    rules = {m.group(1): m.group(3).replace("\\'", "'") for m in _RULE.finditer(body[1])}
    if len(rules) < 20:
        raise RuntimeError(f"only {len(rules)} broker rules read from {BROKER_RULES_JS}: the reader is broken")
    return rules


@functools.lru_cache(maxsize=1)
def pinned_rules() -> FrozenSet[str]:
    """The rules the ledger the broker reads pins (`brokerPins.resolved.json`, `.rules`)."""
    data = json.load(open(PINS_RESOLVED, encoding="utf-8"))
    rules = data.get("rules") if isinstance(data, Mapping) else None
    if not isinstance(rules, Mapping) or not rules:
        raise RuntimeError(f"no pinned rules in {PINS_RESOLVED}")
    return frozenset(rules)


def order_calls() -> List[str]:
    """The order calls the engine runs (`pine.js::STRATEGY_ORDER_CALLS`)."""
    from api.services import pine_capabilities
    return sorted(pine_capabilities.strategy_orders())


#: 2026-12-05 (owner goal: build what Deepvue's agent builds). A request that needs an unconfirmed broker behaviour
#: (a trailing stop, a partial exit, ...) is no longer a bare decline: it is written as a SELF-SIMULATING INDICATOR
#: (the reference's worked example `simulated-backtest`, proven by the paste path when the reference is generated),
#: and the member is told it is a simulation, how a bar that hits both levels is resolved, and that it has no costs.
SIMULATION_RULES = (
    "an entry signalled on one bar's close fills at the NEXT bar's open (never at the signal bar's close); an exit "
    "SIGNAL (a rule read on the close, a time stop) fills at that bar's close, as the worked example does; stops, "
    "targets and a trailing stop are checked against each bar's low and high, the stop first when one bar reaches "
    "both; no new entry on the bar a trade exits; equity starts at its stated value on the first bar and compounds "
    "every bar from there, the exit bar's move included (never a rolling window of bars); profit factor is gross "
    "winning returns over gross losing returns, shown blank (never infinity) with no losing trade, and any reference "
    "line for it sits at 1.0; max drawdown is the largest fall of the close-marked equity from its running peak, in "
    "percent; the equity is DRAWN as a line in its own pane (never only a hidden value); say each stat's formula in reply"
)
#: ⭐⭐ (2026-12-05, capability matrix value oracle IM070_t3 / IM069) THE ONE SIMULATION RULE, read by the Pine brief
#: below and by the JavaScript lane (`script_js_conversation._request_text`): a JS backtest filled at the signal
#: close and re-entered on its exit bar, and a formula equity was a rolling 750-bar product.
SIMULATION_FALLBACK = (
    "If the request cannot be met without one of those unconfirmed behaviours, "
    "do NOT decline and do NOT write `strategy(...)`: write an `indicator(...)` that SIMULATES the trades "
    "bar by bar as the worked example `simulated-backtest` does (var position state; an entry signalled on one bar "
    "follows the simulation rule: " + SIMULATION_RULES + "; equity plotted in its own pane; a table of trades, win rate, profit factor, net return and max drawdown). In `reply` "
    "say plainly that it is a simulation inside an indicator, not the broker's backtest; that when one bar reaches "
    "both the stop and the target the stop is taken first; and that it charges no commissions or slippage unless "
    "the member asked for them (then subtract them per trade and say how)."
)


#: ⭐⭐ (2027-01-01, lane_specific-011) "see the equity" used to send the request to the simulation above. The broker's own
#: figures are values the script reads, on every bar, so a strategy draws its equity line and its table itself.
STATS_IN_THE_STRATEGY = (
    "A MEMBER WHO ASKS TO SEE THE EQUITY OR THE RESULTS ON THE CHART GETS THEM FROM THE STRATEGY'S OWN FIGURES, never from "
    "an account kept by hand: `plot(strategy.equity, \"Equity\")` with `overlay=false`, and a table written on "
    "`barstate.islast` from `strategy.closedtrades`, `100 * strategy.wintrades / strategy.closedtrades`, "
    "`strategy.grossprofit / strategy.grossloss`, `strategy.netprofit_percent` and `strategy.max_drawdown_percent` "
    "(blank, never a division by zero, while no trade has closed or none has lost). One script holds one pane: with the "
    "equity asked for, the entries and exits are marked on the equity line, and the reply says so. State "
    "`initial_capital`, `default_qty_type` and `default_qty_value`, and say in `reply` what is bet on each trade, that an "
    "order fills at the next bar's open, and that no commission or slippage is charged unless asked for."
)


#: ⭐⭐ (2027-01-01, strategy-004 of the h60 run) the chart's settings hold them (`runtime/strategyProperties.js`); a reply that said
#: so was untrue until it did, and an input of the script's own beside one would be the same number twice.
PROPERTIES_ARE_SETTINGS = (
    "WHAT A STRATEGY TRADES WITH IS IN THE INDICATOR'S SETTINGS ALREADY, read from its `strategy(...)` line: starting capital, "
    "order size and its unit (where an entry states no `qty`), pyramiding, commission and its unit, slippage. So state the member's "
    "numbers in `strategy(...)` and leave `qty` out of the entries, never write an `input` for one of these, and a request to "
    "change one is that number changed in the line."
)


def strategy_brief() -> str:
    """What the script turn is told on a strategy request (in the request, never the cached document)."""
    rules, pins = broker_rules(), pinned_rules()
    may = [f"  - {rid}: {what}" for rid, what in sorted(rules.items()) if rid in pins]
    may_not = [f"  - {rid}: {what}" for rid, what in sorted(rules.items()) if rid not in pins]
    return "\n".join([
        "THIS IS A STRATEGY REQUEST. Rule 1's \"never `strategy(...)`\" does not apply to it: write ONE Pine v5 "
        "`strategy(\"<name>\", overlay=<true|false>)` script that places the orders the member described.",
        "The order calls this engine runs: " + ", ".join(order_calls()) + ".",
        "Broker behaviours confirmed against TradingView (rely on these):",
        *may,
        *(["Broker behaviours NOT yet confirmed (a strategy that needs one does not run here):", *may_not,
           SIMULATION_FALLBACK] if may_not else []),
        STATS_IN_THE_STRATEGY,
        PROPERTIES_ARE_SETTINGS,
        "Keep `strategy(...)` to its title, `overlay`, and settings the confirmed behaviours cover. In `reply`, say in one "
        "or two plain sentences what the strategy buys and sells and which numbers a member can change.",
    ])


def strategy_wall(errors: Any) -> Optional[Tuple[str, Optional[str]]]:
    """(the wall, the unpinned rule or None) when a browser refusal is the strategy gate's, else None."""
    for e in errors or []:
        if not isinstance(e, str) or not e.startswith(STRATEGY_WALL_MARK + " "):
            continue
        wall = e[len(STRATEGY_WALL_MARK) + 1:].split(" ", 1)[0].rstrip(":")
        m = re.search(r"run:" + re.escape(UNPINNED_GUARD) + r":(B-[A-Z0-9-]+)", e)
        return wall, (m.group(1) if m else None)
    return None


def unpinned_reply(rule: str) -> str:
    """What a member is told when their strategy needs a broker rule UCT has not confirmed."""
    what = broker_rules().get(rule)
    detail = f" ({rule}: {what})" if what else f" ({rule})"
    return ("This strategy needs a broker behaviour UCT hasn't confirmed against TradingView yet" + detail +
            ", so the broker's backtest isn't offered. Ask for it as a simulated backtest and the assistant will build an "
            "indicator that works out each trade bar by bar, with a stats table and an equity line.")


#: 2026-12-05 (owner goal, capability 1). A PASTED (or written) strategy the broker refuses for a rule no capture pins is
#: no longer refused by name: it is CONVERTED into the self-simulating indicator (`SIMULATION_FALLBACK`) in one repair
#: round, and the member is told plainly which rule forced the conversion. A pinned-rule wall still refuses as before.
def convertible(walled: Any) -> Optional[str]:
    """The unpinned rule a walled strategy can be converted around, else None."""
    if not walled:
        return None
    rule = walled[1]
    return rule if rule and rule in broker_rules() and rule not in pinned_rules() else None


def conversion_note(rule: str) -> str:
    """The repair round's instruction: rewrite the refused strategy as the self-simulating indicator."""
    what = broker_rules().get(rule, "")
    return (f"[engine:strategy-unpinned] UCT's broker does not run this strategy: it needs {rule} ({what}), a broker "
            "behaviour not yet confirmed against TradingView. CONVERT it: keep every entry and exit rule, input and "
            "number of the script, but write it as an `indicator(...)` (never `strategy(...)`, no `strategy.*` call) "
            "that simulates the trades bar by bar. " + SIMULATION_FALLBACK +
            " Return the WHOLE converted script with disposition script.")


def converted_line(rule: str) -> str:
    """What the member is told about a converted strategy, before the model's own reply."""
    return (f"UCT's broker hasn't confirmed {rule} against TradingView yet, so this strategy was converted into an "
            "indicator that simulates its trades bar by bar (not the broker's backtest; a bar that reaches both the "
            "stop and the target takes the stop; no commissions or slippage unless asked).")
