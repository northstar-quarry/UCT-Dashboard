"""(2026-12-25, rig ask capability N189) A DISTRIBUTION CLUSTER IS THE COUNT, IN ANY MARKET STATE.

The member asked for distribution days "with clusters"; the builds read `bar.ta.marketCycle` once a bar (as they
should) and then drew the cluster output as ``m.state === 'pressure'``. That state is an UPTREND with the member's number
of live distribution days (`prelude.js` marketCycle: a distribution day is counted in every state, and ``pressure`` is
only entered from ``uptrend``), so a run of five or more live distribution days in a correction or a rally attempt was
never marked, and the reply's own rule ("5 or more live distribution days") was false on the chart. On the saved rig
builds of 2026-12-24/25 the shape stood on 12 of the 14 failing builds of that ask, on 1 of its 12 passing ones, and on
no other build of the period (the control, N496, reads the same state for "on until the rally low is undercut": a state
output, which this never judges).

`findings` makes it ONE finding (`CODE`) for the turn's one self-check repair (`script_js_conversation.js_turn`), with
ONE repair (`REPAIR`): drive that output from ``distributionCount`` against the member's number, in every state.
A build that still ships with it says so in one plain sentence (`with_said`).

Narrow on purpose, by what the saved builds can prove:
* the member's words ask for a cluster or a count of distribution days (`ASKED`);
* an output the program declares as the cluster (its key or label says cluster) is driven, in what ``compute``
  returns for it (a local followed to what it was set to), by the ``pressure`` state of a ``marketCycle`` read, with
  no read of ``distributionCount`` or ``distributionBars`` in it;
* a NEW build only (no working program, no pasted code): a cluster the member has been looking at is never redrawn
  unasked.
One helper has a state derived from a count today (`COUNTED_STATES`); a second is a row there, never a new rule.

Kill switch: ``DOOR_CLUSTER_FROM_COUNT=off``. Route tags (`definition_conversation.JS_STEP_FLAGS`):
``cluster_count_repaired`` (the repair took the finding away), ``cluster_count_said`` (the build ships with it said).
Pure text reads; never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, Iterable, List, Mapping, Optional

ENV = "DOOR_CLUSTER_FROM_COUNT"
CODE = "cluster-from-state"

#: ⭐ the helper states that are a count under one condition: (helper, the state, the count's fields, the count's option,
#: the option's default, what the state also needs). One row today.
COUNTED_STATES = (
    ("marketCycle", "pressure", ("distributionCount", "distributionBars"), "distMax", 6, "an uptrend"),
)

#: the member's words for a cluster or a count of distribution days
ASKED = re.compile(
    r"\bdistribution\b[^.;!?]{0,60}?\b(?:clusters?|clustered|clustering|counts?|count(?:ed|ing))\b|"
    r"\b(?:clusters?|counts?)\s+of\s+(?:\w+\s+)?distribution\b|"
    r"\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:or\s+more\s+)?distribution\s+days?\b", re.I)
#: an output that is the cluster, by its key or its label
_CLUSTER_NAME = re.compile(r"clust", re.I)
_IDENT = r"[A-Za-z_$][\w$]*"
_ALIAS = re.compile(r"\b(?:const|let|var)\s+(" + _IDENT + r")\s*=\s*")
_STRINGS = re.compile(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|`(?:\\.|[^`\\])*`")

REPAIR = ("TO FIX: `{key}` is the cluster the member asked for, and it is on only while the market state is "
          "'{state}', which is {needs} with that many live distribution days. Distribution days are counted in every "
          "state, so a cluster in a correction or a rally attempt is never marked. Drive `{key}` from the count in ANY "
          "state: `{read}.{count} >= {number}` (the member's number, as a setting). Keep the state "
          "itself, every marker and everything else exactly as it is.")

SAID = ("The `{label}` mark shows only while the market is in an uptrend under pressure, so {n} or more live "
        "distribution days during a correction or a rally attempt are not marked: tell me if you want it marked in "
        "every market state.")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def asked(message: Any, earlier: Iterable[Any] = ()) -> bool:
    """Do the member's words (this ask, or an earlier one) ask for a cluster or a count of distribution days?"""
    return any(isinstance(t, str) and ASKED.search(t) for t in (message, *list(earlier or ())))


def _block(code: str, at: int) -> str:
    from api.services import edit_keeps_rest as ekr
    end = ekr._close(code, at)
    return code[at + 1:end - 1] if end > 0 else ""


def _named_block(code: str, name: str) -> str:
    m = re.search(r"\b" + name + r"\s*:\s*\{", code)
    return _block(code, m.end() - 1) if m else ""


def _pairs(body: str) -> Dict[str, str]:
    """``{key: value}`` of an object literal's top-level entries."""
    from api.services import edit_keeps_rest as ekr
    out: Dict[str, str] = {}
    for part in ekr._split(body):
        m = re.match(r"\s*['\"]?(" + _IDENT + r")['\"]?\s*:(.*)$", part, re.S)
        if m:
            out.setdefault(m.group(1), m.group(2).strip())
    return out


def _aliases(code: str) -> Dict[str, str]:
    """``{name: what it was first set to}`` of the program's locals (to the end of the statement)."""
    from api.services import edit_keeps_rest as ekr
    out: Dict[str, str] = {}
    for m in _ALIAS.finditer(code):
        i, depth = m.end(), 0
        while i < len(code):
            ch = code[i]
            if ch in "'\"`":
                end = _STRINGS.match(code, i)
                i = end.end() if end else i + 1
                continue
            if ch in "{([":
                close = ekr._close(code, i)
                if close < 0:
                    break
                i = close
                continue
            if ch in ";\n" or (ch == "," and depth == 0):
                break
            i += 1
        out.setdefault(m.group(1), code[m.end():i])
    return out


def _expanded(expr: str, aliases: Mapping[str, str], depth: int = 2) -> str:
    """``expr`` with each local it reads followed to what it was set to (twice at most)."""
    if depth <= 0:
        return expr
    bare = _STRINGS.sub(" ", expr)
    more = [aliases[n] for n in dict.fromkeys(re.findall(r"(?<![\w$.])(" + _IDENT + r")", bare)) if n in aliases]
    return " ".join([expr, *(_expanded(a, aliases, depth - 1) for a in more)])


def _number(code: str, call_args: str, option: str, default: int) -> Optional[int]:
    """The member's number the helper was given for ``option``: a literal, or the default of the setting it reads."""
    got = _pairs(call_args).get(option)
    if got is None:
        return default
    if re.fullmatch(r"\d+", got):
        return int(got)
    m = re.fullmatch(r"(?:" + _IDENT + r"\s*\.\s*)+(" + _IDENT + r")", got)
    if m:
        spec = _pairs(_named_block(code, "inputs")).get(m.group(1)) or ""
        d = re.search(r"\bdefault\s*:\s*(\d+)\b", spec)
        if d:
            return int(d.group(1))
    return None


def found(source: Any, message: Any, earlier: Iterable[Any] = (), prior: Any = None) -> List[Dict[str, Any]]:
    """⭐ THE FACT: ``[{"key", "label", "state", "count", "read", "option", "given", "number", "needs"}]`` for each cluster
    output driven by a counted state and not by its count (see the module's note). [] otherwise. Never raises."""
    try:
        if not on() or prior or not isinstance(source, str) or not asked(message, earlier):
            return []
        from api.services import edit_keeps_rest as ekr
        from api.services import output_budget
        if output_budget.pasted_code(message):
            return []
        code = ekr._uncomment(source)
        outputs = _pairs(_named_block(code, "outputs"))
        cluster = {}
        for key, spec in outputs.items():
            lab = re.search(r"\blabel\s*:\s*(['\"])(.*?)\1", spec)
            label = lab.group(2) if lab else key
            if _CLUSTER_NAME.search(key) or _CLUSTER_NAME.search(label):
                cluster[key] = label
        if not cluster:
            return []
        aliases = _aliases(code)
        returned: Dict[str, List[str]] = {}
        for m in re.finditer(r"\breturn\s*\{", code):
            for key, expr in _pairs(_block(code, m.end() - 1)).items():
                returned.setdefault(key, []).append(expr)
        out: List[Dict[str, Any]] = []
        for helper, state, counts, option, default, needs in COUNTED_STATES:
            call = re.search(r"\b(" + _IDENT + r")\s*=\s*" + _IDENT + r"\s*\.\s*ta\s*\.\s*" + helper + r"\s*\(\s*\{", code)
            if not call:
                continue
            read = call.group(1)
            args = _block(code, call.end() - 1)
            r = re.escape(read)
            gate = re.compile(r"\b" + r + r"\s*\.\s*state\s*===?\s*['\"]" + state + r"['\"]|['\"]" + state
                              + r"['\"]\s*===?\s*" + r + r"\s*\.\s*state\b")
            counted = re.compile(r"\b(?:" + "|".join(counts) + r")\b")
            for key, label in cluster.items():
                exprs = returned.get(key) or []
                if not exprs:
                    continue
                every = [_expanded(e, aliases) for e in exprs]
                if all(gate.search(e) and not counted.search(e) for e in every):
                    out.append({"key": key, "label": label, "state": state, "count": counts[0], "read": read,
                                "option": option, "given": _pairs(args).get(option),
                                "number": _number(code, args, option, default), "needs": needs})
        return out
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return []


def findings(source: Any, message: Any, earlier: Iterable[Any] = (), prior: Any = None) -> List[Any]:
    """`door_self_verify.Finding`s (`CODE`, at most one) for the JavaScript lane's one self-check repair. Never raises."""
    try:
        got = found(source, message, earlier, prior)
        if not got:
            return []
        from api.services.door_self_verify import Finding
        f = got[0]
        sentence = (f"the cluster `{f['label']}` is on only while the market state is '{f['state']}', so a cluster of "
                    f"distribution days in a correction or a rally attempt is never marked")
        detail = REPAIR.format(key=f["key"], state=f["state"], needs=f["needs"], read=f["read"], count=f["count"],
                               number=f["given"] or f["number"])
        return [Finding(CODE, f["key"], sentence, detail=detail)]
    except Exception:                                  # noqa: BLE001
        return []


def said_line(source: Any, message: Any, earlier: Iterable[Any] = (), prior: Any = None) -> Optional[str]:
    """The member's ONE sentence for a build that still ships with the finding; None for none. Never raises."""
    try:
        got = found(source, message, earlier, prior)
        if not got:
            return None
        f = got[0]
        n = f["number"] if f["number"] is not None else "that many"
        return SAID.format(label=f["label"], n=n)
    except Exception:                                  # noqa: BLE001
        return None


def with_said(said: Any, source: Any, message: Any, earlier: Iterable[Any] = (), prior: Any = None,
              trace: Any = None) -> Any:
    """``said`` with `said_line` after it while the shipped build still holds the finding (``cluster_count_said``), or
    the ``cluster_count_repaired`` tag where the turn's repair named it and the build is clear of it. Never raises."""
    try:
        if not isinstance(said, str):
            return said
        line = said_line(source, message, earlier, prior)
        if line:
            if line not in said:
                said = f"{said} {line}".strip()
            if isinstance(trace, dict):
                trace["cluster_count_said"] = True
        elif isinstance(trace, dict) and CODE in (trace.get("verify_repaired") or []):
            trace["cluster_count_repaired"] = True
        return said
    except Exception:                                  # noqa: BLE001
        return said
