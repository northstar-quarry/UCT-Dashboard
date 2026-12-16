"""⭐⭐ (2026-12-12, change B / J2 of the plan to beat Deepvue) PROVEN PROGRAMS, RETRIEVED PER ASK.

The script lane's writer is handed the two or three complete UCT JavaScript programs from `api/data/js_example_bank.json`
(graded strict PASS on dev set A; built and checked by `tools/js_example_bank.py`) whose asks are closest to the member's,
as DATA in the request, never prose: Deepvue's writer is taught by complete worked programs, and UCT's got worse when it
was taught with more instructions (arm a4cdfa, 56 against 63).

How a program is picked: BM25 over the words of the asks each program answered (lower-cased words, a short stop list, a
plural 's' folded), best first. A program is handed only when its score is at least `MIN_SCORE` and at least half the
best one's (a request that names nothing the bank knows gets none), at most `MAX_PROGRAMS`, and while the programs
together stay under `MAX_CHARS`. A follow-up that edits a program gets none (the program it edits is its example).
Off with `DOOR_JS_EXAMPLES=0` (the "table only" arm).
"""
from __future__ import annotations

import json
import math
import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Tuple

PATH = Path(__file__).resolve().parents[1] / "data" / "js_example_bank.json"
#: ⭐⭐ (2026-12-15) AUTHORED capability exemplars, one program per JavaScript-lane tool (bar.trade, linefill, polyline,
#: gradient, sar, marker barColor, ichimoku), retrieved beside the bank so the writer sees each tool in use. Kept apart from
#: the bank (whose rail is "dev set A passes only") and held to its own rails in tests/test_js_examples.py
EXEMPLARS = Path(__file__).resolve().parents[1] / "data" / "js_capability_examples.json"
MAX_PROGRAMS = 3
MAX_CHARS = 7000
MIN_SCORE = 7.5
K1, B = 1.2, 0.75
_STOP = frozenset((
    "a an and are as at be by can do for from get give i if in into is it its make me my of on or over show so that the "
    "then this to up use when with without want would should please need like each every all any also just only one two "
    "it's i'd i'm build draw plot add create indicator chart script js lane javascript").split())
_WORD = re.compile(r"[a-z0-9%]+")


def enabled() -> bool:
    return os.environ.get("DOOR_JS_EXAMPLES", "1").strip().lower() not in ("0", "false", "off", "no")


def _words(text: Any) -> List[str]:
    out = []
    for w in _WORD.findall(str(text or "").lower()):
        if w in _STOP or len(w) < 2:
            continue
        if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            w = w[:-1]
        out.append(w)
    return out


@lru_cache(maxsize=1)
def _index() -> Tuple[Tuple[Dict[str, Any], ...], Tuple[Dict[str, int], ...], Dict[str, float], float]:
    found: List[Any] = []
    for path in (PATH, EXEMPLARS):
        try:
            found.extend(json.loads(path.read_text(encoding="utf-8")).get("programs") or [])
        except Exception:                             # noqa: BLE001 -- a missing file adds nothing (the turn still runs)
            continue
    if not found:
        return (), (), {}, 0.0
    progs = tuple(p for p in found if isinstance(p, Mapping) and p.get("source") and p.get("asks"))
    tfs = []
    for p in progs:
        tf: Dict[str, int] = {}
        for w in _words(" ".join(p["asks"])):
            tf[w] = tf.get(w, 0) + 1
        tfs.append(tf)
    n = len(progs)
    df: Dict[str, int] = {}
    for tf in tfs:
        for w in tf:
            df[w] = df.get(w, 0) + 1
    idf = {w: math.log(1 + (n - d + 0.5) / (d + 0.5)) for w, d in df.items()}
    avg = sum(sum(tf.values()) for tf in tfs) / n if n else 0.0
    return progs, tuple(tfs), idf, avg


def ranked(message: Any) -> List[Tuple[float, Dict[str, Any]]]:
    """Every bank program with a score above 0 for this request, best first (ties in the bank's order)."""
    progs, tfs, idf, avg = _index()
    q = set(_words(message))
    out = []
    for order, (p, tf) in enumerate(zip(progs, tfs)):
        length = sum(tf.values()) or 1
        s = 0.0
        for w in q:
            f = tf.get(w)
            if f:
                s += idf[w] * f * (K1 + 1) / (f + K1 * (1 - B + B * length / avg))
        if s > 0:
            out.append((round(s, 6), order, p))
    out.sort(key=lambda t: (-t[0], t[1]))
    return [(s, p) for s, _o, p in out]


def programs_for(message: Any, exclude: Optional[set] = None) -> List[Dict[str, Any]]:
    """The programs handed to this request (see the module's docstring), best first."""
    found = [(s, p) for s, p in ranked(message) if not exclude or p.get("id") not in exclude]
    if not found or found[0][0] < MIN_SCORE:
        return []
    best, out, used = found[0][0], [], 0
    for s, p in found:
        if len(out) >= MAX_PROGRAMS or s < max(MIN_SCORE, best / 2):
            break
        if used + len(p["source"]) > MAX_CHARS:
            continue
        out.append(p)
        used += len(p["source"])
    return out


def text(found: List[Mapping[str, Any]]) -> str:
    if not found:
        return ""
    parts = ["PROVEN PROGRAMS (complete UCT programs that passed review, each after the asks it answered):"]
    for p in found:
        asks = " / ".join(str(a) for a in p["asks"])
        parts.append(f"<proven_program asks={json.dumps(asks, ensure_ascii=False)}>\n```javascript\n{p['source'].strip()}\n```\n</proven_program>")
    return "\n".join(parts)


def facts(message: Any) -> str:
    """What the script lane appends to a new build's request: "\\n\\n" + the programs, or ""."""
    if not enabled():
        return ""
    said = text(programs_for(message))
    return f"\n\n{said}" if said else ""
