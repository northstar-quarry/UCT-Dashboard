"""The answer key's vocabulary, and a checker for one saved label.

The lab's label page (owner_review_local/site/label.html, private) offers exactly these choices. They are restated here
because the page is outside this repo; tests/test_chart_iq_v5_eval.py pins that the page's lists equal these when the
page is reachable, and a label carrying a name outside them is refused by validate() rather than silently scored as a miss.
"""
BASE_TYPES = ["Cup with handle", "Cup", "Flat base", "Double bottom", "VCP", "Ascending base", "High tight flag", "Flag at highs",
              "Consolidation", "Other"]
CYCLE_STATES = ["Reversal extension", "Wedge pop", "EMA crossback", "Base n' break", "Exhaustion extension",
                "Wedge drop", "Downtrend (no long)", "Unclear"]
SETUP_NAMES = ["Oops reversal", "UnR", "HVC", "Wedge pop", "EMA crossback", "MA remount", "Launch pad", "ER gap",
               "Mid-range pivot", "Breakout", "Inside day", "Episodic pivot", "Pocket pivot", "Reversal extension", "Tight closes",
               "Other"]


def validate(doc: dict, dates: set) -> list[str]:
    """Problems with one saved label (empty list = usable). dates: the chart's bar dates."""
    out = []
    for b in doc.get("bases") or []:
        if b.get("type") not in BASE_TYPES:
            out.append("base type %r" % b.get("type"))
        for k in (b.get("start"), b.get("end"), (b.get("pivot") or {}).get("d")):
            if k not in dates:
                out.append("base date %r not a bar" % k)
    for lv in doc.get("levels") or []:
        if lv.get("kind") == "gap":
            if not (isinstance(lv.get("lo"), (int, float)) and isinstance(lv.get("hi"), (int, float)) and lv["lo"] <= lv["hi"]):
                out.append("bad gap zone")
        elif not isinstance(lv.get("p"), (int, float)):
            out.append("bad level")
    if doc.get("cycle") is not None and doc["cycle"] not in CYCLE_STATES:
        out.append("cycle %r" % doc["cycle"])
    for st in doc.get("setups") or []:
        if st.get("name") not in SETUP_NAMES:
            out.append("setup %r" % st.get("name"))
        if st.get("d") not in dates:
            out.append("setup date %r not a bar" % st.get("d"))
    return out
