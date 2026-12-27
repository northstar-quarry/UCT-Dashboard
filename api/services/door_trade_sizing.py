"""(2026-12-25, rig set x: X079 x3 and X036 x1 failed, the passing builds of both lost points for it) A BACKTEST WHOSE
RESULTS LEAVE OUT THE SHARE SIZE IT WORKS OUT.

A member asks for a strategy sized by risk (shares from an account, a risk percent and the stop) and for its results.
Every stored build of those asks worked out the share count (`bar.size`, or by hand) and entered every trade with
`bar.trade.enter(side, { stop })`: a full position. The trade book then compounds each trade at the whole account, so
the total return and the drawdown are not the member's sized system, and the reply did not say so.

The engine can carry the size honestly today: `enter`'s ``size`` is a percent of a full position (100 when not given),
a full position is the whole equity at that trade (`close` compounds ``eq *= 1 + pct / 100``, ``pct`` scaled by the
size), so ``size = 100 * shares * fill / (account * bar.trade.equity / 100)`` makes each trade's dollar result
``shares * (exit - fill)`` and every number of ``stats()`` the sized account's (measured: a 0.5% risk run's total
return equals its share-sized dollar result to the cent). (2026-12-25) The size is no longer capped at 100: it was,
because a plain ``bar.trade.exit()`` closed one full position only; since engine PR #6411 it closes everything held
(measured on the lane: an entry of size 250 then ``exit()`` leaves nothing open), and a part exit's ``pct`` is still a
percent of a full position (half of a 250 entry is ``pct: 125``). This module, read off the program's text alone (no
model call):

* `contract_lines`: one line beside the trade tools for a conversation that names risk sizing and a backtest;
* `findings`: a `door_self_verify.Finding` for the lane's one self-check repair round when the program works out a
  risk-based share count, enters with no size, and reads results the size changes (total return, drawdown, average
  trade, profit factor, the equity curve). Win rate and trade counts alone do not depend on the size: no finding;
* `said_line` / `with_said`: the plain sentence for a build that still ships that way, unless the reply says it;
* `scale_out_unsized` (2026-12-25, its rig drive on X036): a build that DOES pass the size and then scales out with a
  pct that is not that size's share (``pct: 50`` sells the whole of a trade entered at 40) gets `SCALE_CODE` in the same
  repair round, and `SCALE_SAID` when it still ships so;
* `book_fact` / `with_over_said` (2026-12-26): a run that took a trade larger than the account says so once, unless
  the reply does (``DOOR_SIZE_OVER_ACCOUNT_SAID=off``: not said).

Anything it cannot read plainly says nothing: an entry whose options are a variable, a size given as a number other
than 100, no results read. ``DOOR_SIZING_NOT_APPLIED_SAID=off``: no line, no finding, no sentence. Never raises."""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional

ENV = "DOOR_SIZING_NOT_APPLIED_SAID"
CODE = "trade-size-unused"

SAID_LEAD = "Not included in the results:"
#: what the results it names are, in member words, by the stats key the program reads (in this order)
_RESULT_WORDS = (("totalPct", "the total return"), ("maxDrawdownPct", "the drawdown"), ("avgPct", "the average trade"),
                 ("profitFactor", "the profit factor"), ("equity", "the equity curve"))

CONTRACT_LINE = (
    "A size worked out from risk (shares from an account, a risk percent and the stop) reaches the results only as "
    "the trade's size, a percent of the account at that trade: bar.trade.enter(side, { stop, size: 100 * shares * "
    "fill / (account * bar.trade.equity / 100) }), fill the entry's price, entering only when shares > 0. "
    "A tight stop can push that size past 100, a position larger than the account (borrowed money): the reply says "
    "so in one plain sentence, naming the risk setting. Only if the member asks for no leverage (cash only), hold it "
    "to 100 at most and say the risk is then smaller than asked. "
    "Keep that size in bar.state when the entry is taken: a part exit's pct is a percent of a FULL position, so half "
    "of this trade is bar.trade.exit({ pct: bar.state.size / 2 }) (pct: 50 is half a FULL position: all of a trade "
    "sized under 50), and a plain bar.trade.exit() closes all of it, whatever its size. A "
    "share count that is only shown leaves every result at the whole account in each trade.")

REPAIR = (
    "THE RESULTS LEAVE OUT THE SHARE SIZE. The build works out a share count from the risk but enters every trade with "
    "no size, so the trade book puts the whole account into each trade and its total return and drawdown are not the "
    "member's sized results. Pass the size to the entry as a percent of the account at that trade: "
    "bar.trade.enter(side, { ...its options, size: 100 * shares * fill / (account * bar.trade.equity / 100) }), where "
    "shares is the count it shows for this entry, fill the entry's price (bar.close, or the price it names) and account "
    "the account setting; enter only when shares > 0. Say in `reply` that the results follow that size, and that a "
    "tight stop can make a position larger than the account (borrowed money), naming the risk setting; only if the "
    "member asked for no leverage, hold it to 100 and say the risk is then smaller than asked. Change nothing else.")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


# ------------------------------------------------------------------------------------------------------ the reads
def _plain(source: str) -> str:
    """The program with its comments taken out and every string literal emptied (a label is never code)."""
    code = re.sub(r"//[^\n]*|/\*.*?\*/", " ", source, flags=re.S)
    return re.sub(r"'(?:\\.|[^'\\\n])*'|\"(?:\\.|[^\"\\\n])*\"|`(?:\\.|[^`\\])*`", "''", code)


def _compute(code: str) -> str:
    m = re.search(r"\bcompute\s*(?:\(|:)", code)
    return code[m.start():] if m else ""


def _args(code: str, start: int) -> Optional[str]:
    """The text inside the call's parentheses, from the one at ``start``; None when unbalanced."""
    depth, i = 0, start
    while i < len(code):
        ch = code[i]
        depth += {"(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1}.get(ch, 0)
        if depth == 0:
            return code[start + 1:i]
        i += 1
    return None


def _top_split(text: str) -> List[str]:
    out, depth, cur = [], 0, ""
    for ch in text:
        depth += {"(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1}.get(ch, 0)
        if ch == "," and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    out.append(cur)
    return [p.strip() for p in out]


_HELPER = re.compile(r"\bbar\s*\.\s*size\s*\(")
_RISK = re.compile(r"[\w$]*risk[\w$]*", re.I)
_ACCOUNT = re.compile(r"[\w$]*(?:acct|account|capital|balance|equity)[\w$]*", re.I)


def risk_sized(compute: str) -> bool:
    """Does the program work out a share count from risk: `bar.size(...)`, or one statement that divides a risk amount
    by something with an account in it (``Math.floor(i.risk / 100 * i.acct / dist)``)? The trade book's own equity is
    never the account here."""
    if _HELPER.search(compute):
        return True
    text = re.sub(r"\bbar\s*\.\s*trade\s*\.\s*equity\b|\.\s*stats\s*\(\s*\)\s*\.\s*equity\b", " ", compute)
    for stmt in re.split(r"[;\n]", text):
        if "=" in stmt and "/" in stmt and _RISK.search(stmt) and _ACCOUNT.search(stmt):
            return True
    return False


def entries_unsized(compute: str) -> Optional[bool]:
    """True when every `.enter(` takes a full position (no size, or size 100); False when one passes a size; None when
    there is no entry or one cannot be read plainly (its options are a variable, a size given as another number)."""
    calls = list(re.finditer(r"\.\s*enter\s*(\()", compute))
    if not calls:
        return None
    for m in calls:
        args = _args(compute, m.start(1))
        if args is None:
            return None
        parts = _top_split(args)
        if len(parts) < 2 or not parts[1]:
            continue                                   # no options: a full position
        opts = parts[1]
        if not opts.startswith("{"):
            return None                                # options kept in a variable: cannot tell
        if re.search(r"\.\.\.", opts):
            return None
        size = re.search(r"(?:^|[{,])\s*size\s*(?::\s*([^,}]+))?\s*(?=[,}])", opts)
        if not size:
            continue
        value = (size.group(1) or "").strip()
        if re.fullmatch(r"100(?:\.0*)?", value):
            continue
        if re.fullmatch(r"\d+(?:\.\d*)?", value):
            return None                                # a fixed share of a full position: not "the whole account"
        return False                                   # a size it works out: passed to the trade
    return True


def results_read(compute: str) -> List[str]:
    """The member words of the results the size changes that the program reads off the trade book, in order."""
    stats = r"[\w$.]*\.\s*stats\s*\(\s*\)"
    held = set(re.findall(r"\b([A-Za-z_$][\w$]*)\s*=\s*" + stats, compute))       # const s = bar.trade.stats()
    named = {k.strip().split(":")[0].strip()                                        # const { totalPct } = ...stats()
             for body in re.findall(r"\{([^{}]*)\}\s*=\s*" + stats, compute) for k in body.split(",")}
    out = []
    for key, words in _RESULT_WORDS:
        reads = [stats + r"\s*\." + key + r"\b"] + [r"\b" + re.escape(v) + r"\s*\.\s*" + key + r"\b" for v in held]
        if key == "equity":
            reads.append(r"\bbar\s*\.\s*trade\s*\.\s*equity\b")
        if key in named or any(re.search(rx, compute) for rx in reads):
            out.append(words)
    return out


def unapplied(source: Any) -> List[str]:
    """The results (member words) a program shows that leave out the risk-based share size it works out; [] when it
    is off, the program sizes nothing, passes the size, reads none of those results, or cannot be read plainly."""
    try:
        if not on() or not isinstance(source, str) or "enter" not in source:
            return []
        compute = _compute(_plain(source))
        if not compute or not re.search(r"\bbar\s*\.\s*trade\b|\.\s*enter\s*\(", compute):
            return []
        if not risk_sized(compute) or entries_unsized(compute) is not True:
            return []
        return results_read(compute)
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return []


# ------------------------------------------------------------------------------- a scale-out on a sized trade
#: ⭐⭐ (2026-12-25, rig drive of this module on set x X036: all three builds passed the size, then sold "half" with
#: ``bar.trade.exit({ pct: 50 })`` and said the rest was moved to breakeven and trailed) A PART EXIT'S ``pct`` IS A PERCENT
#: OF A FULL POSITION (`prelude.js` ``__trades``: ``part = pct / 100`` against ``left = size / 100``), never a share of what
#: is held: on a trade entered at a size under 50, ``pct: 50`` closes ALL of it and nothing is left to manage.
SCALE_CODE = "trade-size-scale-out"
SCALE_REPAIR = (
    "THE SCALE-OUT SELLS THE WHOLE SIZED POSITION. bar.trade.exit's pct is a percent of a FULL position, not of what is "
    "held, and this trade is entered with a size under a full position, so exit({ pct: 50 }) closes all of it and nothing "
    "is left to move the stop on or trail. Keep the entry's size where the exit can read it (bar.state.size = size when "
    "the entry is taken) and scale out that share of it: half is bar.trade.exit({ pct: bar.state.size / 2 }); a plain "
    "bar.trade.exit() still closes the rest. Change nothing else.")
SCALE_SAID = ("Not included in the results: a part held after the scale-out, which sells the whole sized position, so "
              "no part is kept to move the stop on or trail.")
_ENGINE_SHARE = re.compile(r"\.\s*(?:size|left)\b")      # the open trade's own size / what is still held


def _entry_size(compute: str) -> Optional[tuple]:
    """``(True, name)`` when an entry passes a size it works out (``name`` the variable holding it, or None when it is
    written inline); None when no entry passes one."""
    for m in re.finditer(r"\.\s*enter\s*(\()", compute):
        args = _args(compute, m.start(1))
        parts = _top_split(args) if args is not None else []
        opts = parts[1] if len(parts) >= 2 else ""
        if not opts.startswith("{") or "..." in opts:
            continue
        value = _option(opts, "size")
        if value is None:
            continue
        if re.fullmatch(r"\d+(?:\.\d*)?", value):
            continue                                   # a fixed size: not one worked out
        return True, (value if re.fullmatch(r"[A-Za-z_$][\w$]*", value) else None)
    return None


def _option(opts: str, key: str) -> Optional[str]:
    """The value of ``key`` in an options object written out (``{ stop, size: Math.min(100, x) }``), the key itself for
    a shorthand; None when it is not there."""
    for part in _top_split(opts.strip()[1:-1]):
        m = re.fullmatch(key + r"\s*(?::\s*(.+))?", part, flags=re.S)
        if m:
            return (m.group(1) or key).strip()
    return None


def _last_words(text: str) -> set:
    return {w.split(".")[-1] for w in re.findall(r"[A-Za-z_$][\w$.]*", text)}


def _derived_names(compute: str, name: str) -> set:
    """``name`` and every name assigned from it, hop after hop (``st.size = size``, ``const half = st.size / 2``,
    ``const part = half``), each by its last word."""
    out = {name}
    pairs = []
    for stmt in re.split(r"[;\n{}]", compute):
        for part in _top_split(stmt):
            m = re.search(r"([A-Za-z_$][\w$.]*)\s*=(?![=>])\s*(.+)", part)
            if m:
                pairs.append((m.group(1).split(".")[-1], _last_words(m.group(2))))
    grew = True
    while grew:
        grew = False
        for target, words in pairs:
            if target not in out and words & out:
                out.add(target)
                grew = True
    return out


def scale_out_unsized(source: Any) -> bool:
    """Does a program that enters with a risk size it works out scale out with a pct that is not that size's share:
    a number under 100, a setting, or (where the size is kept in a variable) anything not worked out from it? False when
    off, unread, no partial exit, no size passed, or the pct reads the size (or the open trade's own size or holding)."""
    try:
        if not on() or not isinstance(source, str) or "exit" not in source:
            return False
        compute = _compute(_plain(source))
        if not compute or not risk_sized(compute):
            return False
        sized = _entry_size(compute)
        if not sized:
            return False
        derived = _derived_names(compute, sized[1]) if sized[1] else set()
        inputs = set(re.findall(r"\b([A-Za-z_$][\w$]*)\s*=\s*bar\s*\.\s*input\b", compute)) | {"bar.input"}
        for m in re.finditer(r"\.\s*exit\s*(\()", compute):
            args = _args(compute, m.start(1))
            opts = (args or "").strip()
            if not opts.startswith("{") or "..." in opts:
                continue
            value = _option(opts, "pct")
            if not value or value == "pct":
                continue                               # a plain exit: the rest (a shorthand pct cannot be read)
            if re.fullmatch(r"\d+(?:\.\d*)?", value):
                if 0 < float(value) < 100:
                    return True
                continue
            if _ENGINE_SHARE.search(value):
                continue
            words = _last_words(value)
            if derived and words & derived:
                continue
            setting = re.fullmatch(r"(?:" + "|".join(re.escape(a) for a in inputs) + r")\s*\.\s*[\w$]+", value)
            if derived or setting:
                return True
        return False
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return False


# -------------------------------------------------------------------------------------------------- the writer
_ASK_BACKTEST = re.compile(r"backtest|strateg|\btrades?\b|win.?rate|drawdown|total return|profit factor|equity curve")
_ASK_RISK = re.compile(r"\brisk")
_ASK_SIZE = re.compile(r"\bshares?\b|position.?siz|\bqty\b|quantity|\bsiz(?:e|ed|ing)\b")


def contract_lines(keys: Any, named: Any) -> List[str]:
    """``["- <line>"]`` for the trade tools' block when the conversation names a backtest sized by risk; else []."""
    try:
        if not on() or "trade.enter" not in (keys or ()) or not isinstance(named, str):
            return []
        low = named.lower()
        if _ASK_BACKTEST.search(low) and _ASK_RISK.search(low) and _ASK_SIZE.search(low):
            return [f"- {CONTRACT_LINE}"]
        return []
    except Exception:                                  # noqa: BLE001
        return []


def findings(source: Any) -> List[Any]:
    """At most one `door_self_verify.Finding` (code `CODE`, or `SCALE_CODE` for a sized scale-out) for the JavaScript lane's one self-check repair round; the
    repair alone is told. Never raises."""
    try:
        words = unapplied(source)
        from api.services.door_self_verify import Finding
        if not words and scale_out_unsized(source):    # (2026-12-25) a sized trade's scale-out that sells all of it
            return [Finding(SCALE_CODE, "size", "its scale-out sells the whole sized position, so no part is kept",
                            detail=SCALE_REPAIR)]
        if not words:
            return []
        said = ("it works out a share size from the risk but enters every trade with no size, so "
                + _joined(words) + " put the whole account into each trade")
        return [Finding(CODE, "size", said, detail=REPAIR)]
    except Exception:                                  # noqa: BLE001
        return []


# -------------------------------------------------------------------------------------------------- the member
def _joined(words: List[str]) -> str:
    words = words[:3]
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


#: a reply that already says the results leave the size out (or are for the whole account): said once, by the writer
#: (one sentence: a decimal point is no sentence end)
_IN_SENTENCE = r"(?:[^.!?]|(?<=\d)\.(?=\d)){0,120}"
_REPLY_SAYS = re.compile(
    r"(?is)\b(?:shares?|share (?:size|count)|position siz\w*|siz(?:e|ing))\b" + _IN_SENTENCE + r"\b(?:not (?:used|"
    r"applied|included|in the results)|only (?:shown|displayed)|ignor\w*|left out|leaves? out|unsized)\b"
    r"|\b(?:results?|return|drawdown|stats)\b" + _IN_SENTENCE + r"\b(?:full position|whole account|fully invested|"
    r"all of the account|unsized|ignor\w* (?:the )?(?:share|position|siz))")


def reply_says(reply: Any) -> bool:
    return isinstance(reply, str) and bool(_REPLY_SAYS.search(reply))


#: a reply that already says its scale-out closes the whole trade
_SAYS_WHOLE = re.compile(r"(?i)\b(?:sells?|clos(?:es|e)|exits?)\b[^.!?]{0,60}\b(?:whole|entire|all of the)\b[^.!?]{0,20}"
                         r"\bposition\b")


def said_line(source: Any) -> Optional[str]:
    words = unapplied(source)
    if not words:
        return None
    return (f"{SAID_LEAD} the share size worked out from the risk per trade, so {_joined(words)} "
            f"{'is' if len(words) == 1 else 'are'} figured as if the whole account went into every trade.")


def with_said(said: Any, source: Any, trace: Any = None) -> Any:
    """``said`` with `said_line` after it, unless it already says so. ``sizing_said`` in the trace. Never raises."""
    try:
        line = said_line(source)
        if not line and isinstance(said, str) and SCALE_SAID not in said and not _SAYS_WHOLE.search(said) \
                and scale_out_unsized(source):
            line = SCALE_SAID                           # (2026-12-25) the scale-out on a sized trade, still shipped
        elif not line or not isinstance(said, str) or line in said or reply_says(said):
            return said
        if isinstance(trace, dict):
            trace["sizing_said"] = True
        return f"{said} {line}".strip()
    except Exception:                                  # noqa: BLE001
        return said


# ------------------------------------------------------------------------------ a position larger than the account
#: ⭐⭐ (2026-12-26, the rig drive of the uncapped size, set x X079) A RISK SIZE WITH A TIGHT STOP CAN PASS THE ACCOUNT. With
#: the cap gone, a trade's size is above 100 whenever the shares the risk buys cost more than the account holds; a grade
#: faulted a reply that never said so. The self-check run's trade book carries each trade's size (`prelude.js`
#: ``__trades``: ``size`` a share of a full position, 1 = the whole account; `script_server_lane.run`'s ``trades``):
#: `book_fact` keeps the largest one above 100 as a fact, and `with_over_said` says it in one sentence when the reply
#: is silent about it. ``DOOR_SIZE_OVER_ACCOUNT_SAID=off`` (or the module's switch off): no fact, no sentence.
OVER_ENV = "DOOR_SIZE_OVER_ACCOUNT_SAID"
OVER_FACT = "size_max_pct"
OVER_SAID = ("UCT's check: some trades on this chart take a position larger than the account (up to {pct}% of it, so "
             "the results assume borrowed money); a lower {risk} or a wider stop makes them smaller.")
#: a reply that already says a position can be larger than the account (or capped at it)
_SAYS_OVER = re.compile(r"(?i)\b(?:larger|bigger|more|greater)\s+than\s+(?:the|your)\s+(?:whole\s+)?account\b|"
                        r"\bexceeds?\s+(?:the|your)\s+account\b|\blever(?:age|ed)\b|\bmargin\b|\bborrow\w*")
#: the member's own risk setting, by its label (``riskPct: { ..., label: 'Risk per trade %' }``)
_RISK_LABEL = re.compile(r"\blabel\s*:\s*(['\"])([^'\"\n]{0,40}\brisk\b[^'\"\n]{0,40})\1", re.I)


def over_on() -> bool:
    try:
        return on() and (os.environ.get(OVER_ENV) or "on").strip().lower() not in {"0", "off", "false", "no"}
    except Exception:                                  # noqa: BLE001
        return True


def book_fact(book: Any) -> Dict[str, int]:
    """``{OVER_FACT: n}``, the largest trade size in the run's ``book`` as a whole percent of the account, when it is
    above 100; ``{}`` otherwise (no book, every trade within the account, off). Never raises."""
    try:
        if not over_on() or not isinstance(book, dict):
            return {}
        trades = [t for t in (book.get("closed") or []) if isinstance(t, dict)]
        if isinstance(book.get("open"), dict):
            trades.append(book["open"])
        sizes = [t["size"] for t in trades if isinstance(t.get("size"), (int, float)) and not isinstance(t["size"], bool)]
        top = round(100 * max(sizes)) if sizes else 0
        return {OVER_FACT: top} if top > 100 else {}
    except Exception:                                  # noqa: BLE001
        return {}


def with_over_said(said: Any, facts: Any, source: Any = None, trace: Any = None) -> Any:
    """``said`` with `OVER_SAID` after it when the run took a trade larger than the account and the reply does not say
    so. ``size_over_said`` in the trace. Never raises."""
    try:
        pct = facts.get(OVER_FACT) if isinstance(facts, dict) else None
        if not over_on() or not isinstance(said, str) or not isinstance(pct, int) or pct <= 100 \
                or _SAYS_OVER.search(said):
            return said
        labels = [m.group(2).strip() for m in _RISK_LABEL.finditer(source)] if isinstance(source, str) else []
        label = next((x for x in labels if not re.search(r"(?i)reward|\brr\b|r:r", x)), None)   # never a target's
        line = OVER_SAID.format(pct=pct, risk=f"'{label}'" if label else "risk per trade")
        if isinstance(trace, dict):
            trace["size_over_said"] = True
        return f"{said} {line}".strip()
    except Exception:                                  # noqa: BLE001
        return said
