"""WHERE A PINE SCRIPT'S ALERT CONDITIONS LIVE, SAID ONCE AND IN A WHOLE SENTENCE.

(2026-12-21, rig set d pine_edit-D001, six gradings of PR 5742: "the reply says where the alerts are three times over",
"an extra, ungrammatical sentence ('Its alert conditions ... are under Alerts') repeats what it already said".) A Pine
`alertcondition` draws nothing; the door says where it lives (`door_self_verify.dropped_line`). It appended one fixed
sentence with every alert's name, whatever the reply above it had said:

    Two alerts are added: "VI+ crosses above VI-" fires on ..., and "VI- crosses above VI+" fires on ...
    Its alert conditions ('VI+ crosses above VI-', 'VI- crosses above VI+') are under Alerts, as on TradingView.

`alerts_line` reads the reply first:

* the reply names every alert and says where alerts are set: nothing is added;
* the reply names every alert: one short sentence says where they are, without the names again;
* otherwise: the names and the place, as a sentence that agrees in number ("The alert condition 'Buy' is ...").
"""
from __future__ import annotations

import re
from typing import Any, Optional, Sequence

#: the most alert names one sentence lists (`door_self_verify.DROPPED_MAX`)
NAMED_MAX = 3
WHERE = "listed under Alerts, as on TradingView"
#: the reply already says where an alert is set or found
_WHERE_SAID = re.compile(
    r"\b(?:under|in|from|open|opening)\s+(?:the\s+)?Alerts\b|\balerts?\s+(?:dialog|menu|panel|list|window|tab)\b|"
    r"\b(?:set\s+up|create|creating|add|adding|make)\s+an?\s+alert\b", re.I)
_QUOTES = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"', "`": "'"})


def _plain(text: Any) -> str:
    return re.sub(r"\s+", " ", str(text or "").translate(_QUOTES)).strip().lower()


def names_all(reply: Any, alerts: Sequence[str]) -> bool:
    """Does ``reply`` hold every one of ``alerts`` by its own title (case, spacing and the kind of quote aside)?"""
    said = _plain(reply)
    return bool(alerts) and bool(said) and all(_plain(a) and _plain(a) in said for a in alerts)


def says_where(reply: Any) -> bool:
    return bool(_WHERE_SAID.search(str(reply or "")))


def _listed(alerts: Sequence[str]) -> str:
    quoted = [f"'{a}'" for a in alerts[:NAMED_MAX]]
    if len(alerts) > NAMED_MAX:
        return ", ".join(quoted) + f" and {len(alerts) - NAMED_MAX} more"
    return quoted[0] if len(quoted) == 1 else ", ".join(quoted[:-1]) + " and " + quoted[-1]


def alerts_line(alerts: Sequence[str], reply: Any = None) -> Optional[str]:
    """The one sentence that says where ``alerts`` (their titles, in the script's order) live, for a reply that reads
    ``reply`` so far; None when there is none to say or the reply has said it all. Never raises."""
    try:
        alerts = [str(a) for a in alerts or [] if str(a).strip()]
        if not alerts:
            return None
        one = len(alerts) == 1
        if names_all(reply, alerts):
            if says_where(reply):
                return None
            lead = "That alert is" if one else "Both alerts are" if len(alerts) == 2 else "Those alerts are"
            return f"{lead} {WHERE}."
        lead = "The alert condition" if one else "The alert conditions"
        return f"{lead} {_listed(alerts)} {'is' if one else 'are'} {WHERE}."
    except Exception:                                  # noqa: BLE001 -- a note is never a failure
        return None
