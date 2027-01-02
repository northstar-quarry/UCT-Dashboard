"""EVERY PROGRAM IS RUN BEFORE IT IS SAID, WHATEVER IT READS: does it stop with an error?

(2027-01-01, stats_table-007 of the h60 run.) `script_js_conversation.program_check` runs a program on smooth made-up bars, where no
bar ever opens away from the last close and no earnings report falls. The self-check runs on the member's own bars, but not while a
figure is not in hand, and its run with empty reads (`door_unfed_run`) counts no throw. An earnings-gap table whose markers
returned `{ value, color }` undeclared passed all three, and the chart refused it: nothing drew.

`stop` runs the program on made bars that hold the things programs wait for (gaps both ways, wide and narrow bars, volume
spikes, trends and ranges, an earnings report every 40 bars), with every declared read supplied: a data series, another symbol, a
higher timeframe, the bars inside each bar. Twice: as written, and with every switch turned and every menu on its next
option, since a member turns them.

⛔ The numbers are made up, so nothing a run COUNTED is read: no silence, no scale, no value. Only a stop is, and only of the kinds
a program is the cause of (`KINDS`). It is a finding of the self-check (`with_stop`), so the mends that cost no call and the one
repair both meet it. Never raises.
"""
from __future__ import annotations

import logging
import math
import os
import re
import zlib
from typing import Any, Dict, List, Mapping, Optional, Tuple

logger = logging.getLogger(__name__)
ENV = "DOOR_PROGRAM_PROBE"
#: the sandbox's refusals a program is the cause of whatever the figures were (never a limit: a made year may draw more than a real one)
KINDS = frozenset({"script:runtime", "script:output", "script:colour", "script:object", "script:helper-value"})
BARS = 260
#: the bars a made figure is blank on first, as a short history is
BLANK = 30
EARNINGS = "EV-FRD-D0"
REPORT_EVERY = 40
_DAY_MS = 86_400_000
_FIELD = {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v", "time": "t"}


def enabled() -> bool:
    return (os.environ.get(ENV) or "1").strip().lower() not in ("0", "off", "false", "no")


def bars(n: int = BARS, shift: int = 0, scale: float = 1.0) -> List[Dict[str, Any]]:
    """Daily bars, Monday to Friday, with what programs wait for in them. The same every time."""
    out: List[Dict[str, Any]] = []
    price, day = 100.0 * scale, 0
    for i in range(n):
        k = i + shift
        while day % 7 in (4, 5):                       # the first bar is a Tuesday (2023-11-14): its Saturday and Sunday
            day += 1
        # a report's gap is up, the next one's down; and three ordinary ones between
        gap = {0: 0.06, 20: -0.045, 27: 0.011, 33: -0.012, 40: -0.07}.get(k % (2 * REPORT_EVERY), 0.0)
        o = price * (1 + gap)
        # a rise, a range and a fall, 65 bars each
        drift = (0.006, 0.0, -0.005)[(k // 65) % 3]
        move = drift + 0.011 * math.sin(k * 1.7) + (0.035 if k % 23 == 7 else -0.03 if k % 31 == 11 else 0.0)
        c = o * (1 + move) if k % 17 else o            # every 17th bar closes where it opened
        wick = 0.002 if k % 13 == 5 else 0.006 + 0.012 * abs(math.sin(k))
        out.append({"t": 1_700_000_000_000 + day * _DAY_MS, "o": round(o, 4), "h": round(max(o, c) * (1 + wick), 4),
                    "l": round(min(o, c) * (1 - wick), 4), "c": round(c, 4),
                    "v": float(round(1_000_000 * (1 + 0.4 * math.sin(k / 3.0)) * (4 if k % 23 == 7 or k % REPORT_EVERY == 0 else 1)))})
        price, day = c, day + 1
    return out


def columns(ids: Any, n: int = BARS) -> Dict[str, Any]:
    """Each declared figure: the days since a report for the one `bar.earnings()` reads, else a value that changes now and then and
    passes through zero, blank at first. A list as it stands now keeps the first probe's made entries."""
    from api.services import script_js_conversation as sjs
    names = [str(i) for i in ids or []]
    out: Dict[str, Any] = {k: v for k, v in sjs._probe_data_columns(names, n).items() if k not in names}
    for name in names:
        seed = zlib.crc32(name.encode()) % 7
        if name == EARNINGS:
            out[name] = [None if j < REPORT_EVERY else float(j % REPORT_EVERY) for j in range(n)]
        elif name.endswith("-D1"):                     # only on the bars a new figure came
            out[name] = [round(8.0 * math.sin(j / 9.0 + seed), 4) if j % 13 == seed else None for j in range(n)]
        else:
            out[name] = [None if j < BLANK else round(40.0 * math.sin((j // 5) / 4.0 + seed), 4) for j in range(n)]
    return out


def reads(symbols: List[str], timeframes: List[str], chart: List[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """The other symbols, the higher timeframes and the bars inside each bar, made the same way (``script_server_lane.run``)."""
    if not (symbols or timeframes):
        return None
    from api.services import script_server_lane as ssl

    def read(key: str) -> Dict[str, Any]:
        k = ssl.parse_read_key(key) or {}
        seed = zlib.crc32(f"{k.get('sym')}|{k.get('tf')}".encode())
        rows = bars(len(chart), 1 + seed % 37, 0.4 + (seed % 50) / 25.0)
        at = _FIELD.get(str(k.get("field")))
        if k.get("intrabars"):
            parts = []
            for j, b in enumerate(chart):
                steps = [b["o"], (b["o"] + b["h"]) / 2, (b["l"] + b["c"]) / 2, b["c"]]
                parts.append([b["v"] / 4 if at == "v" else b["t"] + 1_800_000 * q if at == "t" else 570 + 30 * q
                              if k["field"] == "minute" else x for q, x in enumerate(steps)])
            return {"v": parts}
        # a higher timeframe's value is held for a few bars, and blank before its first close
        hold = 5 if k.get("tf") in ("W", "M") else 1
        col = [None if j < hold else rows[j - j % hold - (1 if hold > 1 else 0)][at or "c"] for j in range(len(rows))]
        return {"v": [chart[j]["t"] if at == "t" and x is not None else x for j, x in enumerate(col)]}
    return {"symbols": list(symbols), "timeframes": list(timeframes), "read": read}


def turned(inputs: Any) -> Dict[str, Any]:
    """Every switch turned and every menu on its next option; a number, a colour and a text keep their default."""
    out: Dict[str, Any] = {}
    for key, spec in (inputs if isinstance(inputs, Mapping) else {}).items():
        if not isinstance(spec, Mapping):
            continue
        given, options = spec.get("default"), spec.get("options")
        if isinstance(given, bool):
            out[key] = not given
        elif isinstance(options, (list, tuple)) and len(options) > 1:
            values = [o[0] if isinstance(o, (list, tuple)) and o else o.get("value") if isinstance(o, Mapping) else o for o in options]
            if given in values and all(isinstance(x, (str, int, float)) for x in values):
                out[key] = values[(values.index(given) + 1) % len(values)]
    return out


def stop(source: Any) -> Optional[str]:
    """Why this program stops, in the sandbox's words, or None: it runs, or it cannot be told here."""
    return tried(source)[1]


def tried(source: Any) -> Tuple[bool, Optional[str]]:
    """``(it ran to the end here as written and with its choices turned, why it stopped)``."""
    try:
        from api.services import door_saved_uses
        from api.services import door_self_verify as dsv
        from api.services import script_js_conversation as sjs
        from api.services import script_server_lane as ssl
        if not enabled() or not isinstance(source, str) or "indicator(" not in source or not ssl.available():
            return False, None
        if dsv.BUILT_READ_LIST.search(source):         # a list of reads built in code: nothing here knows what to supply
            return False, None
        chart = bars()
        placed = door_saved_uses.placed(source, chart[-1]["c"])
        given: Dict[str, Any] = {"ticker": sjs.PROBE_TICKER}
        ids = [*sjs.declared_data(source), *door_saved_uses.probe_keys(source)]
        if ids:
            given["data_columns"] = columns(ids, len(chart))
        other = reads(sjs.declared_symbols(source), sjs.declared_timeframes(source), chart)
        if other:
            given["reads"] = other
        meta: Any = {}
        for again in (False, True):
            inputs = turned((meta or {}).get("inputs")) if again else None
            if again and not inputs:
                break
            try:
                meta = ssl.run(placed, chart, **({"inputs": inputs} if inputs else {}), **given).get("meta")
            except ssl.ScriptRefused as refused:
                if refused.guard not in KINDS:
                    return False, None                 # a limit or a rule of its own: said by its own door
                said = str(refused.sentence)[:200]
                return False, f"{said} (with these settings changed: {', '.join(sorted(inputs))[:120]})" if again else said
        return True, None
    except Exception as exc:                           # noqa: BLE001 -- the probe never blocks a turn
        logger.info("[program-probe] not run: %s", type(exc).__name__)
        return False, None


def with_stop(v: Any, source: Any) -> Any:
    """The self-check's verdict ``v``, with a program that stops here as its first finding. One that stopped already stands."""
    try:
        if any(f.code in ("runtime-error", "work-grows") for f in v.findings):
            return v
        ran, why = tried(source)
        if not why:
            if ran and not v.ran:
                v.facts = {**(v.facts or {}), SAMPLED: True}       # said by `said`
            return v
        from api.services import door_self_verify as dsv
        said = dsv.whole_sentences(re.sub(r"\n\s+at\s[\s\S]*?(?= \(with these settings|$)", "", why), 260)
        # (run on the chart's own bars without a stop, it stops elsewhere: another symbol, another day, a setting turned)
        head = "it stops with an error on other bars or settings" if v.ran else "it stops with an error"
        logger.info("[program-probe] stops; the chart's own run: %s", "clean" if v.ran else v.skipped)
        v.findings = [dsv.Finding("runtime-error", "", f"{head} ({said})"), *v.findings]
        v.ran = True
        return v
    except Exception as exc:                           # noqa: BLE001 -- the verdict stands
        logger.info("[program-probe] no finding: %s", type(exc).__name__)
        return v


#: what a verdict that could not run on the chart's bars keeps when the program ran to its end here
SAMPLED = "ran_on_sample_bars"
_NOT_TESTED = re.compile(r"^I couldn't test this one on your chart's bars(?:, because (?P<why>.+?)(?:, so check that it draws)?|, so check that it looks right)\.$")


def said(checked: Any, verdict: Any) -> Any:
    """⭐⭐ (2027-01-01) "I couldn't test this one, so check that it draws" closed one reply in sixteen, over builds that draw: a member
    was handed the check UCT can make. Where the program ran to its end here, the line says that, and what is still unchecked (its
    values on the member's own bars) with the same reason. Every other line, and a program that did not run here: as it was."""
    try:
        m = _NOT_TESTED.match(checked) if isinstance(checked, str) and (getattr(verdict, "facts", None) or {}).get(SAMPLED) else None
        if m is None:
            return checked
        return ("UCT's check ran this on sample bars without an error, and its values on your chart are not checked yet: "
                f"{m.group('why') or 'that check did not finish in time'}.")
    except Exception:                                  # noqa: BLE001 -- the line stands
        return checked
