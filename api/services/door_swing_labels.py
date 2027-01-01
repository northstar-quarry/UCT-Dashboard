"""⭐⭐ (2027-01-01) HH, HL, LH AND LL LABELS HELD TO THE PRICES THEY STAND ON. A program that labels its swings worked the
four names out by hand and got one side backwards: every low above the one before it read LL, every low below it read HL. The
chart drew, every other check passed, and only reading the labels against the lows shows it.

`reads` keeps what each such label of a run says with its bar and price (in the run's own ``drawings``); `findings` compares
each with the label before it on its own side (highs with highs, lows with lows). ⛔ One or two that differ say nothing: a
program may hide a swing between two labels. At least `MIN_WRONG` and half of a side's labels must contradict their prices.
⛔ Never raises. ``DOOR_SWING_LABELS`` (default on) is the switch."""
from __future__ import annotations

import logging
import math
import os
import re
from typing import Any, List, Mapping, Sequence

logger = logging.getLogger(__name__)
ENV = "DOOR_SWING_LABELS"
CODE = "swing-labels-reversed"
MIN_WRONG, SHARE, MAX_READS = 3, 0.5, 400
REPAIR = ("The name of a swing comes from the helper, never from a comparison written here: each swing of "
          "bar.ta.swings(left, right, keep) holds `kind`, which is 'HH' or 'LH' for a high and 'HL' or 'LL' for a low against "
          "the one before it on its own side. Draw `s.kind`, and colour by it.")
_KIND = re.compile(r"^\W*(?:(HH|higher\s+high)|(LH|lower\s+high)|(HL|higher\s+low)|(LL|lower\s+low))\b", re.I)
#: (is it a high, is it above the one before it) of each name, in the order of `_KIND`'s groups
_MEANS = ((True, True), (True, False), (False, True), (False, False))


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def reads(drawings: Any) -> List[List[Any]]:
    """``[bar, is a high, is above the one before, price or None]`` of every label that names its swing, oldest first."""
    out: List[List[Any]] = []
    try:
        for d in drawings if isinstance(drawings, list) else []:
            p = d.get("props") if isinstance(d, Mapping) and d.get("kind") == "label" else None
            if not isinstance(p, Mapping) or not isinstance(p.get("text"), str) or not isinstance(p.get("x"), (int, float)):
                continue
            m = _KIND.match(p["text"])
            if not m:
                continue
            y = p.get("y")
            high, above = _MEANS[next(i for i, g in enumerate(m.groups()) if g)]
            out.append([int(p["x"]), high, above, float(y) if isinstance(y, (int, float)) and math.isfinite(y) else None])
    except Exception:                                  # noqa: BLE001 -- nothing known
        return []
    return sorted(out, key=lambda r: r[0])[-MAX_READS:]


def findings(drawings: Any, bars: Sequence[Mapping[str, Any]]) -> List[Any]:
    """At most one `Finding`, of a run's ``drawings`` (`script_server_lane.run`) on ``bars``."""
    try:
        from api.services import door_self_verify as dsv
        rows = drawings.get("swings") if isinstance(drawings, Mapping) else None
        if not on() or not rows:
            return []
        out: List[str] = []
        for high in (True, False):
            # the bar's own high or low where the label's swing stands on that bar, else the label's price
            side = [(above, y if y is not None else float(bars[x]["h" if high else "l"]))
                    for x, is_high, above, y in rows if is_high is high and (y is not None or 0 <= x < len(bars))]
            pairs = [(above, now > was) for (_, was), (above, now) in zip(side, side[1:]) if now != was]
            wrong = sum(1 for said, is_above in pairs if said is not is_above)
            if wrong >= MIN_WRONG and wrong >= SHARE * len(pairs):
                names, what = ("HH and LH", "highs") if high else ("HL and LL", "lows")
                out.append(f"{wrong} of its {len(pairs)} {names} labels say the opposite of what the prices of those {what} do")
        return [dsv.Finding(CODE, "", " and ".join(out), detail=REPAIR)] if out else []
    except Exception:                                  # noqa: BLE001 -- nothing is said
        logger.info("[self-verify] the swing labels were not read", exc_info=True)
        return []
