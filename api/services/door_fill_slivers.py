"""(2027-01-01) A FILL THAT HOLDS ON ONE BAR AT A TIME DRAWS NOTHING.

"Only every fifth bar" was built by returning the fill's colour on every fifth bar and null between. A fill shades BETWEEN two
neighbouring bars, so a bar with none beside it is a sliver nobody can see: the chart lost the whole picture and the check said
the build was fine. What was meant is one upright line per chosen bar. Never raises."""
from __future__ import annotations

from typing import Any, List, Mapping

CODE = "fill-slivers"
#: a fill seen on fewer bars than this says nothing about how it was meant
MIN_BARS = 8


def findings(meta: Any, columns: Any) -> List[Any]:
    """One `Finding` per fill that is on for `MIN_BARS` bars or more, never on two in a row."""
    try:
        from api.services import door_self_verify as dsv
        out: List[Any] = []
        for key, spec in dsv._outputs(meta if isinstance(meta, Mapping) else {}).items():
            if spec.get("type") != "fill" or spec.get("hidden"):
                continue
            # a fill keeps its value on every bar; its colour, where it gives one, is null on the bars it is not shaded
            shade = (columns or {}).get(f"{key}__color")
            on = ([i for i, v in enumerate(shade) if v is not None] if shade and any(v is not None for v in shade)
                  else dsv._fired((columns or {}).get(key)))
            if len(on) >= MIN_BARS and dsv._stretches(on) == len(on):
                out.append(dsv.Finding(
                    CODE, key, f"`{dsv._label(key, spec)}` is shaded on single bars with none beside them, which shows nothing on the chart",
                    detail=(f"A fill shades between neighbouring bars. Take the fill `{key}` out and draw one upright line on each "
                            "chosen bar instead: bar.line('b' + bar.index, bar.index, from, bar.index, to, { color, width }), its "
                            "colour and width worked out as the fill's look was, the newest 200 kept.")))
        return out
    except Exception:                                  # noqa: BLE001 -- nothing is said
        return []
