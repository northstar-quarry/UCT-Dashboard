"""The server port of the browser's saved-screen name match (design §3 `scan.find`; S5).

Two tiers are the browser's own rules, with the vectors they share in
`app/src/agent/contract/studyScanNames.contract.json` (pytest and vitest both read them):
  * `norm_text` / `edit_distance` / `allowed_edits` / `match_name` port `app/src/agent/nl/match.js` (N2): normalized
    equality, else ONE name uniquely closest within the per-word Damerau-Levenshtein threshold, else a tie (`several`),
    else nothing;
  * `resolve` ports `capabilities/screener.js resolveSaved`: an exact name (also `<words> screen`) among the member's
    screens and the starters, else ONE clear fuzzy match.
One tier is the SERVER'S and never picks on its own (it only asks):
  * `contains`: every word the member said appears, in order, in a name ("my momentum scan" and a screen named
    "Momentum Leaders"). One or more such names are offered as a question with the candidates, never run.
The member's leading "my" / "the" and a trailing "scan" / "screen" are not part of a name (the browser fast path drops
them with its own regex), so when the words as given match nothing, both browser tiers run again on what is left.
Pure: no I/O, no model, no number.
"""
from __future__ import annotations

import re
from typing import Iterable, Optional

_QUOTES = re.compile(r"[“”\"'`‘’]")
_OTHER = re.compile(r"[^a-z0-9$.&+\- ]+")
_SPACES = re.compile(r"\s+")
_FILLER = re.compile(r"^(?:(?:my|the|our)\s+)+|(?:\s+(?:scan|screen|screener))+$")


def norm_text(s) -> str:
    """match.js normText."""
    t = _QUOTES.sub("", str(s or "").lower())
    return _SPACES.sub(" ", _OTHER.sub(" ", t)).strip()


def norm_name(s) -> str:
    """screener.js `norm` (case, quotes, spacing; punctuation kept)."""
    return _SPACES.sub(" ", _QUOTES.sub("", str(s or "").lower())).strip()


def edit_distance(a: str, b: str, max_: int = 3) -> int:
    """Optimal-string-alignment distance; returns max_+1 as soon as it is exceeded (match.js editDistance)."""
    if a == b:
        return 0
    if abs(len(a) - len(b)) > max_:
        return max_ + 1
    d = [[i] + [0] * len(b) for i in range(len(a) + 1)]
    for j in range(1, len(b) + 1):
        d[0][j] = j
    for i in range(1, len(a) + 1):
        row_min = float("inf")
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            v = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                v = min(v, d[i - 2][j - 2] + 1)
            d[i][j] = v
            row_min = min(row_min, v)
        if row_min > max_:
            return max_ + 1
    return d[len(a)][len(b)]


def allowed_edits(word: str, level: str = "safe") -> int:
    n = len(word)
    if word.isdigit():
        return 0
    if level == "strict":
        return 1 if n >= 5 else 0
    return 0 if n <= 3 else 1 if n <= 7 else 2


def _words_distance(q: str, n: str, level: str) -> Optional[int]:
    qw, nw = q.split(" "), n.split(" ")
    if len(qw) != len(nw):
        return None
    total = 0
    for a, b in zip(qw, nw):
        allow = allowed_edits(b if len(b) < len(a) else a, level)
        dist = edit_distance(a, b, allow)
        if dist > allow:
            return None
        total += dist
    return total


def match_name(query, names: Iterable, level: str = "safe") -> dict:
    """match.js matchName: {kind: exact|fuzzy|several|none, name?, names?, distance?}."""
    q = norm_text(query)
    if not q:
        return {"kind": "none"}
    seen, lst = set(), []
    for n in names or ():
        if n and n not in seen:
            seen.add(n)
            lst.append(n)
    exact = [n for n in lst if norm_text(n) == q]
    if len(exact) == 1:
        return {"kind": "exact", "name": exact[0]}
    if len(exact) > 1:
        return {"kind": "several", "names": exact}
    scored = [(n, _words_distance(q, norm_text(n), level)) for n in lst]
    scored = [(n, d) for n, d in scored if d is not None and d > 0]
    if not scored:
        return {"kind": "none"}
    best = min(d for _n, d in scored)
    top = [n for n, d in scored if d == best]
    if len(top) > 1:
        return {"kind": "several", "names": top}
    return {"kind": "fuzzy", "name": top[0], "distance": best}


def _contains(q_words: list, name: str) -> bool:
    nw = norm_text(name).split(" ")
    i = 0
    for w in nw:
        if i < len(q_words) and (w == q_words[i] or (len(q_words[i]) >= 4 and w.startswith(q_words[i]))):
            i += 1
    return i == len(q_words)


MAX_CANDIDATES = 8


def resolve(words, screens: list) -> dict:
    """screens: [{"id", "name", "kind": "yours" | "starter"}] in the browser's order (the member's own first).
    -> {"kind": "one", "screen", "tier"} | {"kind": "ask", "candidates": [names], "tier"} | {"kind": "miss", "names"}."""
    names = [s["name"] for s in screens if isinstance(s.get("name"), str)]
    w = str(words or "")
    exact = [s for s in screens if norm_name(s.get("name")) in (norm_name(w), norm_name(f"{w} screen"))]
    if len(exact) == 1:
        return {"kind": "one", "screen": exact[0], "tier": "exact"}
    if len(exact) > 1:
        return {"kind": "ask", "candidates": _uniq(s["name"] for s in exact)[:MAX_CANDIDATES], "tier": "exact"}
    f = match_name(w, names)
    if f["kind"] == "fuzzy":
        one = [s for s in screens if s.get("name") == f["name"]]
        if len(one) == 1:
            return {"kind": "one", "screen": one[0], "tier": "fuzzy"}
        return {"kind": "ask", "candidates": [f["name"]], "tier": "fuzzy"}
    if f["kind"] == "several":
        return {"kind": "ask", "candidates": f["names"][:MAX_CANDIDATES], "tier": "fuzzy"}
    # the member's filler words ("my", "the", a trailing "scan" / "screen") are not part of a name: the browser's fast
    # path drops them with its own regex before it matches, so the same two tiers run again on what is left
    core = norm_text(_FILLER.sub("", norm_text(w)))
    if core and core != norm_text(w):
        again = resolve(core, screens)
        if again["kind"] != "miss":
            return again
    if core:
        # the server's own tier: ask, never run
        hits = _uniq(n for n in names if _contains(core.split(" "), n))
        if hits:
            return {"kind": "ask", "candidates": hits[:MAX_CANDIDATES], "tier": "contains"}
    return {"kind": "miss", "names": _uniq(names)[:12]}


def _uniq(it) -> list:
    out = []
    for x in it:
        if x not in out:
            out.append(x)
    return out
