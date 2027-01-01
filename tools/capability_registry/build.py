"""THE CAPABILITY REGISTRY, GENERATED (plan "capable of anything", 2026-12-10, Phase 1).

``api/data/capabilities.json`` is a machine-readable statement of what Create Indicator can do, per lane (formula,
Pine, JavaScript): what each lane DRAWS, what data UCT SERVES, and what it does NOT serve. It is never written by
hand: every entry is read here from the source of truth the door already runs on, so a capability that ships (or
leaves) changes the registry the next time this runs, and ``tests/test_capability_registry.py`` fails while the
committed file and this generator disagree.

Sources (each named in the file's ``sources``):
  * the formula lane's patch schema (``patchSchema.json``: its ops, its limits, the colour-states cap, the ramp)
    and the colour-states cap the browser enforces (``colorStates.js::MAX_COLOR_STATES``);
  * the ONE style table (``styleCapabilities.json``: which lane draws barcolor, a gradient fill, a marker shape);
  * the JavaScript lane's contract (``api/data/script_lane_contract.md``) and its drawing bounds
    (``drawingBounds.json``);
  * the Pine lane's admitted capabilities (``runtime_definitions.admitted_capabilities()``, with no deny variable:
    what the committed allowlist admits) and its reference document (``pine_authoring.document()``);
  * the data vocabulary every lane reads (``definition_conversation.formula_data_reads()``), the plain trader words
    the door maps to a read (``definition_conversation._DATA_PHRASE_READS``) and the cross-context bounds
    (``crossContext.json``);
  * what nobody holds here (``data_catalogue.IMPOSSIBLE_FAMILIES``, ``definition_conversation.DATA_GAPS``, the
    currency and futures markets ``data_catalogue`` refuses).

    python tools/capability_registry/build.py            # write api/data/capabilities.json
    python tools/capability_registry/build.py --check    # exit 1 when the committed file is stale
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import sys
from typing import Any, Dict, List, Tuple

ROOT = pathlib.Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

OUT_PATH = ROOT / "api" / "data" / "capabilities.json"
AUTHORING = ROOT / "app" / "src" / "components" / "chart" / "builder" / "authoring"
PATCH_SCHEMA = AUTHORING / "patchSchema.json"
COLOR_STATES_JS = AUTHORING / "colorStates.js"
STYLE_TABLE = AUTHORING / "styleCapabilities.json"
DRAWING_BOUNDS = ROOT / "app" / "src" / "components" / "chart" / "engine" / "jsLane" / "drawingBounds.json"
JS_CONTRACT = ROOT / "api" / "data" / "script_lane_contract.md"
SCHEMA = "uct.capabilities/v1"
LANES = ("formula", "pine", "js")
#: the breadth families of the vocabulary (UCT's own, the exchanges', the market indicators')
BREADTH_FAMILIES = ("uct_breadth", "breadth", "mi_breadth", "uct_volume_breadth", "mi_mcclellan", "breadth_library")
#: families counted, never listed one by one (each is asked for by what it is)
COUNTED = ("breadth_library",)

YES, LIMITED, NO = "yes", "limited", "no"


def _rel(p: pathlib.Path) -> str:
    return p.resolve().relative_to(ROOT).as_posix()


def _json(p: pathlib.Path) -> Any:
    return json.loads(p.read_text(encoding="utf-8"))


# ── the drawing side ─────────────────────────────────────────────────────────────────────────────────────────────────
def _formula_facts() -> Dict[str, Any]:
    schema = _json(PATCH_SCHEMA)
    defs = schema["$defs"]
    limits = schema["x-uct-limits"]
    m = re.search(r"export\s+const\s+MAX_COLOR_STATES\s*=\s*(\d+)", COLOR_STATES_JS.read_text(encoding="utf-8"))
    if not m:
        raise SystemExit("colorStates.js no longer declares MAX_COLOR_STATES")
    states = int(m.group(1))
    cs = defs["op_set_color_states"]["properties"]
    ramp = cs.get("ramp") or {}
    table_cells = defs["op_set_table"]["properties"]["cells"].get("maxItems")
    ops = sorted(k[3:] for k in defs if k.startswith("op_"))
    return {"ops": ops, "max_outputs": int(limits["maxOutputs"]), "max_levels": int(limits["maxLevels"]),
            "max_color_states": states, "channels": list(cs["channel"]["enum"]),
            "ramp": bool(ramp), "ramp_output_only": "output only" in str(ramp.get("description", "")).lower(),
            "table_cells": table_cells,
            "marker_text_from": "textFrom" in defs["op_set_marker"]["properties"],
            "marker_shapes": list(defs["op_set_marker"]["properties"]["shape"]["enum"]),
            "conditional_fill": "colorAbove" in json.dumps(defs["op_set_fill"])}


def _js_facts() -> Dict[str, Any]:
    text = JS_CONTRACT.read_text(encoding="utf-8")
    bounds = _json(DRAWING_BOUNDS)
    has = {k: (k in text) for k in ("`barcolor`", "`background`", "`fill`", "barColor: true", "GRADIENT FILL",
                                     "bar.label(", "bar.box(", "bar.line(", "bar.table(", "`candles`", "`arrow`",
                                     "`hline`", "bar.remove(", "polyline")}
    return {"has": has, "max_drawings": int(bounds["maxDrawings"]), "max_table_cells": int(bounds["maxTableCells"]),
            "max_text_chars": int(bounds["maxTextChars"])}


def _pine_facts() -> Dict[str, Any]:
    from api.services import pine_authoring, runtime_definitions
    saved = os.environ.pop(runtime_definitions.CAPABILITY_DENY_ENV, None)   # what the COMMITTED allowlist admits
    try:
        admitted = runtime_definitions.admitted_capabilities()
    finally:
        if saved is not None:
            os.environ[runtime_definitions.CAPABILITY_DENY_ENV] = saved
    doc = pine_authoring.document()
    return {"admitted": sorted(admitted["admitted"]), "history_only": sorted(admitted["historyOnly"]),
            "from_gradient": "from_gradient" in doc, "barcolor": "barcolor" in doc, "bgcolor": "bgcolor" in doc,
            "fill": "fill(" in doc}


def _style(row_id: str) -> Dict[str, str]:
    for r in _json(STYLE_TABLE)["rows"]:
        if r["id"] == row_id:
            return {lane: r[lane] for lane in LANES}
    raise SystemExit(f"styleCapabilities.json has no row {row_id}")


def _cell(status: str, detail: str) -> Dict[str, str]:
    return {"status": status, "detail": detail}


def drawing_topics() -> List[Dict[str, Any]]:
    """Each thing a member asks a chart to draw that a reply has called impossible: the words that name it, and per
    lane whether it is drawn (`yes`), drawn within a limit (`limited`, the limit said) or not drawn (`no`)."""
    f, js, pine = _formula_facts(), _js_facts(), _pine_facts()
    h, adm = js["has"], set(pine["admitted"])
    bar_style = _style("paint.barcolor")
    grad_fill = _style("fill.gradient")
    n = f["max_color_states"]
    yn = lambda ok, detail: _cell(YES if ok else NO, detail)                       # noqa: E731
    topics = [
        {"id": "candle_colours", "feature": "the chart's own candles coloured bar by bar (barcolor)",
         "words": (r"\b(?:candles?|candlesticks?|price\s+bars?)\b[^.;:]{0,60}\b(?:colou?r|paint|shad|tint)|"
                   r"\b(?:colou?r|paint|shad|tint)\w*[^.;:]{0,60}\b(?:candles?|candlesticks?|price\s+bars?)\b|\bbarcolou?r\b"),
         "formula": _cell(LIMITED if "barcolor" in f["channels"] and bar_style["formula"] == "Y" else NO,
                          f"set_color_states channel barcolor: at most {n} colours by state (counting `otherwise`), "
                          "no smooth gradient"),
         "js": yn(h["`barcolor`"], "a `barcolor` output returns ANY colour on every bar: any number of colours, a "
                                   "gradient from any series"),
         "pine": yn(bar_style["pine"] == "Y" and pine["barcolor"],
                    "barcolor(color) with any colour per bar" + (", color.from_gradient" if pine["from_gradient"] else ""))},
        {"id": "background_colours", "feature": "the background shaded bar by bar (bgcolor)",
         "words": (r"\bbackground\b[^.;:]{0,40}\b(?:colou?r|paint|shad|tint)|"
                   r"\b(?:colou?r|paint|shad|tint)\w*[^.;:]{0,40}\bbackground\b|\bbgcolou?r\b"),
         "formula": _cell(LIMITED if "bgcolor" in f["channels"] else NO,
                          f"set_color_states channel bgcolor: at most {n} colours by state, no smooth gradient"),
         "js": yn(h["`background`"], "a `background` output returns ANY colour on every bar"),
         "pine": yn(pine["bgcolor"], "bgcolor(color) with any colour per bar")},
        {"id": "series_colours", "feature": "a line or histogram coloured bar by bar",
         "words": r"\b(?:histograms?|lines?|columns?|bars)\b[^.;:]{0,60}\bcolou?r|\bcolou?r[^.;:]{0,60}\b(?:histograms?|lines?|columns?)\b",
         "formula": _cell(LIMITED, f"set_color_states on an output: at most {n} colours by state; or a ramp by the "
                                   "output's OWN value"),
         "js": yn(h["barColor: true"], "`barColor: true` on a line or histogram returns ANY colour per bar"),
         "pine": yn("core" in adm, "plot(color=...) takes any colour per bar")},
        {"id": "colour_count", "feature": "more colours than a few states",
         "words": (r"\b(?:at\s+most|up\s+to|only|no\s+more\s+than|limited\s+to|max(?:imum)?(?:\s+of)?)\s+(?:\d+|two|"
                   r"three|four|five|six|eight)\s+(?:colou?rs?|shades?|hues?|colou?r\s+states?)\b"),
         "formula": _cell(LIMITED, f"at most {n} colours by state on one output, the candles or the background"),
         "js": yn(h["`barcolor`"] and h["barColor: true"], "any number of colours: each bar's colour is computed"),
         "pine": yn("core" in adm, "any number of colours: each bar's colour is computed")},
        {"id": "gradient", "feature": "a smooth colour gradient, by any series",
         "words": r"\bgradients?\b|\bsmooth(?:ly)?\s+(?:fade|blend|ramp|shad\w*|colou?r\w*)|\bcontinuous\s+(?:fade|ramp|"
                  r"colou?r\w*|intensity|shad\w*)|\bcolou?r\s+intensity\b|\bfades?\b|\bdeepens?\s+smoothly\b",
         "formula": _cell(LIMITED if f["ramp"] else NO,
                          "set_color_states `ramp` colours ONE line or histogram by its OWN value"
                          + (" (output only: not the candles, the background or a fill, not by another series)"
                             if f["ramp_output_only"] else "")
                          + ("; a gradient fill is not drawn" if grad_fill["formula"] == "N" else "")),
         "js": yn(h["barColor: true"] and h["GRADIENT FILL"],
                  "a per-bar colour computed from ANY series, on lines, histograms, fills, the background and the candles"),
         "pine": yn(pine["from_gradient"], "color.from_gradient(value, low, high, from, to) on any series, any drawing")},
        {"id": "text_labels", "feature": "a text label at a bar (a date, a word, a number)",
         "words": r"\b(?:text\s+)?labels?\b|\btext\b[^.;:]{0,30}\b(?:at|on|above|below)\s+(?:each|every|the)\b",
         "formula": _cell(LIMITED, "a marker carries fixed text" + (" or another output's value (textFrom)"
                                                                    if f["marker_text_from"] else "")
                          + "; no free text label"),
         "js": yn(h["bar.label("], f"bar.label(id, x, y, text, ...): the newest {js['max_drawings']} labels are kept, "
                                   f"{js['max_text_chars']} characters each"),
         "pine": yn("obj:label" in adm, "label.new(...)")},
        {"id": "boxes", "feature": "boxes and rectangles (zones, ranges, a volume profile)",
         "words": r"\bbox(?:es)?\b|\brectangles?\b",
         "formula": _cell(NO, "no box"),
         "js": yn(h["bar.box("], f"bar.box(id, x1, y1, x2, y2, ...): the newest {js['max_drawings']} boxes are kept"),
         "pine": yn("obj:box" in adm, "box.new(...)")},
        {"id": "drawn_lines", "feature": "drawn line segments (trendlines, rays, levels from one bar to another)",
         "words": r"\btrend\s*lines?\b|\bline\s+segments?\b|\bdrawn\s+lines?\b|\bvertical\s+lines?\b|\brays?\b",
         "formula": _cell(LIMITED, f"horizontal levels at fixed values (set_levels, at most {f['max_levels']}); no "
                                   "segment between two bars"),
         "js": yn(h["bar.line("], f"bar.line(id, x1, y1, x2, y2, ...): the newest {js['max_drawings']} lines are kept"),
         "pine": yn("obj:line" in adm, "line.new(...)")},
        {"id": "tables", "feature": "a table drawn on the chart",
         "words": r"\btables?\b",
         "formula": _cell(YES if "set_table" in f["ops"] else NO, f"set_table: at most {f['table_cells']} cells"),
         "js": yn(h["bar.table("], f"bar.table(...): at most {js['max_table_cells']} cells in all"),
         "pine": yn("obj:table" in adm, "table.new(...)")},
        {"id": "polylines", "feature": "a polyline (one drawing through many points)",
         "words": r"\bpolylines?\b",
         "formula": _cell(NO, "no polyline"),
         # (2026-12-16) the detail follows the answer: "no polyline primitive" was printed beside a yes
         "js": (_cell(YES, "bar.polyline(id, [[x, y], ...], { color, fill, width, closed, curved })") if h["polyline"]
                else _cell(LIMITED, "no polyline primitive: chained bar.line segments draw one")),
         "pine": _cell(YES if "obj:polyline" in adm else NO, "polyline.new is not admitted on this runtime")},
        # ⭐ (2026-12-11, flip study house_gallery-011: "a flat zero line can't be plotted") a fixed guide line
        {"id": "guide_lines", "feature": "a fixed guide line (zero, 70 and 30, a threshold)",
         # NOT "constant line": "can't draw dotted lines, but a constant line can" names it as the WAY OUT, and the
         # false-limit gate reads the sentence's "can't" against it (test_door_variety_refusals_dec2, stoch chart2)
         "words": r"\b(?:flat|zero|guide|horizontal|reference|threshold)\s+(?:level\s+)?lines?\b|\bhlines?\b",
         "formula": _cell(YES if "set_levels" in f["ops"] else NO,
                          f"set_levels: at most {f['max_levels']} fixed levels, or a constant output"),
         "js": yn(h["`hline`"], "an `hline` output at any price"),
         "pine": yn("core" in adm, "hline(price) or a constant plot")},
        {"id": "fills", "feature": "a fill between two series",
         "words": r"(?<!\byour\s)\bfills?\b(?!['’]?\s+(?:prices?|of\s+(?:your|the)\s+(?:orders?|trades?)))"
                  r"|\bshade\s+between\b|\bclouds?\b",   # (2026-12-11) a trader's fills ("your fills' prices") are not a fill
         "formula": _cell(YES if "set_fill" in f["ops"] else NO,
                          "set_fill between two outputs" + (", two colours by which side is above"
                                                            if f["conditional_fill"] else "")
                          + ("" if grad_fill["formula"] == "Y" else "; no gradient fill")),
         "js": yn(h["`fill`"], "a `fill` output returns any colour per bar (a gradient fill included)"),
         "pine": yn(pine["fill"], "fill(...) with any colour per bar")},
    ]
    return topics


# ── the data side ────────────────────────────────────────────────────────────────────────────────────────────────────
def _short(words: Any) -> str:
    return str(words or "").split(" (")[0].strip()


#: ⭐ The served series a reply has called missing, anchored to the read that proves it served. A row whose read
#: leaves the vocabulary leaves the registry with it (`served_topics`). The breadth rows come from the door's own
#: plain-words map (`_DATA_PHRASE_READS`); these add the families that map does not name.
_SERVED_EXTRA: Tuple[Tuple[str, str, str, Tuple[str, ...]], ...] = (
    ("dark_pool", "dark-pool block prints, notional and zones (each session's, and the current zone)",
     r"\bdark[\s-]*pools?\b", ("EV-FDV-D0", "EV-FDN-D0", "EV-FDK-D0")),
    ("gex", "GEX call wall, put wall and zero gamma level, and open interest and gamma by strike as it stands now (a program's "
            "`bar.options()`)",
     r"\bgex\b|\bgamma\s+(?:exposure|walls?|levels?|flip)\b|\bzero[\s-]+gamma\b|\b(?:call|put)\s+walls?\b|"
     r"\b(?:open\s+interest|gamma|puts?|calls?)\s+(?:by|per|at\s+each)\s+strikes?\b",
     ("EV-FGC-D0", "EV-FGP-D0", "EV-FGZ-D0", "EV-FOS-D0")),
    ("options_flow", "options flow net premium and bullish percent (each session's), and the market tide",
     r"\boptions?\s+flow\b|\bflow\s+premium\b|\bnet\s+premium\b|\bmarket\s+tide\b",
     ("SCR:OPT_NET_PREMIUM_1D", "SCR:OPT_BULL_PCT_1D", "EV-FMT-D0")),
    ("congress", "trades by members of Congress: how many buys and sells were disclosed each session, and each trade as the list "
                 "stands now (a program's `bar.congress()`)",
     r"\bcongress(?:ional|m[ae]n|wom[ae]n)?\b|\bsenat(?:e|ors?)\b|\bpoliticians?\b|\bstock\s+act\b",
     ("EV-FCB-D0", "EV-FCS-D0", "EV-FCX-D0")),
    ("revenue_segments", "revenue by product and by region, each year and quarter, as it stands now (a program's `bar.segments()`)",
     r"\b(?:revenues?|sales)\s+(?:by|per)\s+(?:product|business|region|geograph\w*|segment|country|division)s?\b|"
     r"\b(?:business|product|geographic|revenue|reporting)\s+segments?\b", ("EV-FSG-D0",)),
    ("earnings_calls", "what was said on a company's last 8 earnings calls: how often a word or phrase was said, and the sentence "
                       "(a program's `bar.calls(words)`)",
     r"\btranscripts?\b|\bearnings[\s-]+calls?\b|\bconference\s+calls?\b", ("EV-FCL-D0",)),
    ("listing_day", "the day a stock first traded (its IPO), as the days since it on each bar",
     r"\bipo(?:'?s|ed)?\b|\bwent\s+public\b|\b(?:listing|first\s+trading)\s+(?:date|day)\b", ("EV-FID-D0",)),
    ("headlines", "news headlines about the company, each with its source, day and time (a program's `bar.headlines(words)`)",
     r"\b(?:news\s+)?headlines?\b|\bcompany\s+news\b", ("EV-FHL-D0",)),
    ("dark_pool_blocks", "dark-pool blocks print by print, about 120 sessions (a program's `bar.blocks()`)",
     r"\bdark[\s-]*pool\s+(?:prints?|blocks?|trades?)\b", ("EV-FDB-D0",)),
    ("options_prints", "options-flow prints one by one and what traded in each contract, the last 60 days (a program's "
                       "`bar.prints()`)",
     r"\b(?:options?\s+)?flow\s+prints?\b|\b(?:options?|call|put)\s+sweeps?\b|\bunusual\s+options\s+activity\b", ("EV-FPR-D0",)),
    ("fund_holders", "the largest institutional holders by name, their shares and what each added or cut (a program's "
                     "`bar.holders()`)",
     r"\b(?:institutional|largest|top|biggest)\s+(?:share)?holders?\b", ("EV-FTH-D0",)),
    ("options_chain", "the options chain contract by contract as it stands now: price, volume, open interest, implied volatility, "
                      "Greeks and the expected move, at up to four expirations (a program's `bar.chain()`)",
     r"\boptions?\s+chains?\b|\bexpected\s+moves?\b|\bstraddles?\b|\bgreeks?\b", ("EV-FCH-D0",)),
    ("new_highs_lows", "new highs and new lows counts (52-week and 20-day) and net new highs",
     r"\bnew[\s-]+(?:52[\s-]*w(?:ee)?k[\s-]+|20[\s-]*day[\s-]+)?(?:highs?|lows?)(?:[\s-]+counts?)?\b|"
     r"\bnh[\s-]*[-/][\s-]*nl\b|\bnhnl\b|\bnet\s+new\s+highs\b",
     ("UCTNH", "UCTNL", "UCTNH20", "UCTNL20")),
)


def served_topics(vocabulary: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    from api.services import definition_conversation as dc
    out: List[Dict[str, Any]] = []
    for rx, tickers in dc._DATA_PHRASE_READS:
        reads = [t.replace("{n}", "50") for t in tickers]
        reads = [t for t in reads if t in vocabulary and vocabulary[t].get("family") in BREADTH_FAMILIES]
        if reads:
            out.append({"id": f"breadth:{'+'.join(reads)}",
                        "what": " and ".join(dict.fromkeys(_short(vocabulary[t].get("words")) for t in reads)),
                        "words": rx.pattern, "reads": reads, "source": "definition_conversation._DATA_PHRASE_READS"})
    for tid, what, rx, tickers in _SERVED_EXTRA:
        reads = [t for t in tickers if t in vocabulary]
        if reads:
            out.append({"id": tid, "what": what, "words": rx, "reads": reads, "source": "formula_data_reads"})
    return out


#: ⭐ WHAT UCT TRULY DOES NOT SERVE BESIDE A FAMILY IT DOES: the narrower thing, by its own words. Each row is anchored
#: to the served read it is narrower than (`anchor`): a row whose anchor leaves the vocabulary is dropped, and so is
#: its claim, which is then a plain absence (`not_served` from the families below).
_NARROWER: Tuple[Tuple[str, str, str, str], ...] = (
    # (2026-12-31) dark-pool blocks and options-flow prints are served one by one, and the chain as it stands now (`chart_lists`)
    ("dark_pool_small_prints", "dark-pool prints under $4M (UCT serves the blocks of $4M or more, print by print)",
     r"\b(?:every|each|all)\s+(?:single\s+)?dark[\s-]*pool\s+(?:prints?|trades?)\b|\btime\s+and\s+sales\b", "EV-FDB-D0"),
    # (2026-12-30) open interest and gamma BY STRIKE are served, as they stand now (`EV-FOS-D0`, a program's `bar.options()`)
    ("options_by_contract", "one option contract's price, Greeks or implied volatility on PAST days, or bars of a contract (UCT "
                            "serves the chain as it stands now, contract by contract)",
     r"\b(?:past|historical|history\s+of(?:\s+the)?)\s+(?:options?\s+(?:chains?|prices?|contracts?)|greeks?)\b|"
     r"\b(?:chart|bars?|candles?)\s+of\s+(?:an?|one|the)\s+option\b", "EV-FCH-D0"),
    ("holdings_per_fund", "everything one fund owns, or a fund outside the stock's largest 15 holders (UCT serves the stock's "
                          "largest holders by name, and its institutional holdings in total)",
     r"\bfund[\s-]+level\b|\b(?:funds?|managers?)['’]?s?\s+(?:whole|entire|full|other)\s+(?:portfolio|holdings?|positions?)\b",
     "EV-FTH-D0"),
    ("real_time", "a read inside the forming session (UCT's data reads are each session's value; below a day they read "
                  "the last finished day)",
     r"\breal[\s-]?time\b|\btick[\s-]+by[\s-]+tick\b|\blive\s+(?:feed|ticks?|quotes?)\b", "EV-FDV-D0"),
)


def not_served(vocabulary: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    from api.services import data_catalogue, definition_conversation as dc
    out: List[Dict[str, Any]] = []
    for fid, rx, real, stand_in in data_catalogue.IMPOSSIBLE_FAMILIES:
        if fid == "order_book":
            rx = data_catalogue.ORDER_BOOK_STRONG + r"|\blevel[\s-]*(?:2|ii|two)\b|\bl2\b"
        out.append({"id": fid, "what": real, "words": rx, "stand_in": stand_in,
                    "source": "data_catalogue.IMPOSSIBLE_FAMILIES"})
    for g in dc.DATA_GAPS:
        out.append({"id": g["id"], "what": g["label"],
                    "words": r"\b(?:" + "|".join(re.escape(a) for a in g["asked"]) + r")\b",
                    "stand_in": None, "source": "definition_conversation.DATA_GAPS"})
    out.append({"id": "currency_prices", "what": "price bars of a currency pair", "words": data_catalogue._FOREX.pattern
                + r"|\bforex\b|\bcurrency\s+pairs?\b", "stand_in": None, "source": "data_catalogue._FOREX"})
    out.append({"id": "futures_prices", "what": "price bars of a futures contract (UCT holds its COT positioning)",
                "words": data_catalogue._FUTURES.pattern, "stand_in": None, "source": "data_catalogue._FUTURES"})
    for fid, what, rx, anchor in _NARROWER:
        if anchor in vocabulary:
            out.append({"id": fid, "what": what, "words": rx, "stand_in": None,
                        "source": f"narrower than the served read {anchor}"})
    # ⛔ ONLY WHAT NO CODE PATH PROVIDES IS LISTED AS NOT SERVED: an entry a served read matches fails the build
    from api.services import capability_registry
    readable = capability_registry.readable_not_served(out, vocabulary)
    if readable:
        raise SystemExit(f"a NOT-served entry is in fact readable: {readable[:5]}")
    return out


def data_section() -> Dict[str, Any]:
    from api.services import definition_conversation as dc
    vocabulary = dc.formula_data_reads()
    cc = dc.cross_context()
    families: Dict[str, int] = {}
    for r in vocabulary.values():
        fam = str(r.get("family") or "other")
        families[fam] = families.get(fam, 0) + 1
    breadth = sorted(({"id": t, "name": _short(r.get("words")), "family": r.get("family")}
                      for t, r in vocabulary.items()
                      if r.get("family") in BREADTH_FAMILIES and r.get("family") not in COUNTED),
                     key=lambda x: x["id"])
    events = {k: families[k] for k in sorted(families)
              if k in ("financial", "earnings", "dividends", "splits", "uct_screener_symbol", "uct_universe_symbol")}
    return {
        "symbols": {"chart": "US-listed stocks and ETFs (the chart's own bars)",
                    "other_symbols_max": int(cc["maxOtherSymbols"]),
                    "indexes": sorted(t for t, r in vocabulary.items() if r.get("family") in ("index", "mi_volatility")),
                    "crypto": sorted(t for t, r in vocabulary.items() if r.get("family") == "crypto")},
        "timeframes": {"formula_calculation": list(cc["calculationTimeframes"]), "formula_reads": list(cc["tfCodes"]),
                       "script_reads": list(cc["scriptTimeframes"])},
        "families": dict(sorted(families.items())),
        "reads_total": len(vocabulary),
        "breadth": breadth,
        "breadth_counted": {k: families.get(k, 0) for k in COUNTED},
        "fundamentals_events": events,
        "served_topics": served_topics(vocabulary),
        "not_served": not_served(vocabulary),
    }


def lane_needs() -> List[Dict[str, Any]]:
    """⭐⭐ (2026-12-11) What a request can NEED of the lane that writes it, and which lanes hold it. The formula lane names
    one of these ids in its `note` (`definition_conversation.NEEDS_SCRIPT_NOTE`), and the door's own gates name theirs
    (``gates``), so a request goes to a lane that can hold it by what it needs, never by the words of a reply."""
    f, js, pine = _formula_facts(), _js_facts(), _pine_facts()
    from api.services.ast_budget import LOOKBACK_CAP, LOOKBACK_RECURRENCE
    cap = LOOKBACK_CAP[LOOKBACK_RECURRENCE]
    table = f"a table whose {f['table_cells']} cells each read one formula on the latest bar"
    yes = lambda d: _cell(YES, d)                                                   # noqa: E731
    return [
        {"id": "event_table", "what": "a table with one row per past event or per ranked bar (the last N earnings "
         "reactions, the 5 biggest volume days) or per past period (the same date in each prior year), each row reading "
         "that bar's own date, prices or later bars",
         "gates": [], "formula": _cell(NO, table), "js": yes(f"a list of bars kept in state, {js['max_table_cells']} cells"),
         "pine": yes("arrays and table.new")},
        {"id": "nested_state", "what": "a running value moved by a rule of its own that reads another such value (a "
         "ratcheting stop over an adaptive average), or several that depend on each other; a total, high or low since an event "
         "is a formula's, one inside another too (`cumSince`, `cummaxSince`, `cumminSince`)",
         "gates": [], "formula": _cell(NO, "one value moved by its own rule, never inside another"),
         "js": yes("any number of values in `bar.state`"), "pine": yes("any number of `var` values")},
        {"id": "long_memory", "what": f"a value carried from an event or a start that can be more than {cap} bars back "
         "and moves by a rule of its own (an equity, a position held since an entry), never a total, high or low since it",
         "gates": ["unsupported:running-memory"],
         "formula": _cell(NO, f"a running value restarts a fixed number of bars back, {cap} at most"),
         "js": yes("state carried from the first bar"), "pine": yes("`var` carried from the first bar")},
        {"id": "many_coloured_lines", "what": f"more lines, histograms and fills, each with a colour that changes by "
         f"its own rule, than {f['max_outputs']} columns hold (each such colour takes a second column, so "
         f"{f['max_outputs'] // 2} lines at most)", "gates": ["envelope:column-cap"],
         "formula": _cell(NO, f"{f['max_outputs']} columns, the hidden colour columns counted"),
         "js": yes("each output returns its own colour on every bar"), "pine": yes("plot(color=) on every plot")},
        {"id": "event_text", "what": "text written at a bar that changes from event to event (a date, a price, a count)",
         "gates": [], "formula": _cell(NO, "a marker's text is fixed"),
         "js": yes("a label with any text"), "pine": yes("label.new with any text")},
        {"id": "drawn_shape", "what": "a box, or a line segment that starts and ends at given bars", "gates": [],
         "formula": _cell(NO, "no boxes or segments"), "js": yes("boxes and segments"),
         "pine": yes("box.new and line.new")},
        {"id": "kept_list", "what": "a list kept bar to bar, a median or a rank of past events, a loop over history",
         "gates": [], "formula": _cell(NO, "no lists and no loops"), "js": yes("arrays in `bar.state`"),
         "pine": yes("arrays and for loops")},
        # (2026-12-30) a JavaScript indicator holds these too, and has since its `choice` input and an output's `offset`: read as
        # Pine's alone, a request for a dropdown was sent to Pine
        {"id": "named_choices", "what": "a setting that is a list of named choices (a dropdown)", "gates": [],
         "formula": _cell(NO, "number settings only"), "js": yes("a `choice` input"),
         "pine": yes("input.string(options=...)")},
        {"id": "shifted_back", "what": "a line drawn shifted back in time (the Ichimoku lagging span)", "gates": [],
         "formula": _cell(NO, "an output draws on its own bar"), "js": yes("an output's `offset: -N`"),
         "pine": yes("plot(offset = -N)")},
        # (2026-12-12, canary session_seasonal-023; the reads agreed with lane G) no lane reads a holiday LIST: the session
        # after a holiday is seen by the weekday missing before it; a half day by the day's scheduled close, which Pine
        # reads from the session's first bar. (2026-12-30) JavaScript reads both from the exchange's calendar (`bar.session`)
        {"id": "scheduled_sessions", "what": "the market's scheduled sessions read beyond a day's own close: which sessions "
         "come before or after a day the market is closed, alone or with the half days (half days alone are a formula's: "
         "mod(dayclosetime / 3600, 24) < 19)", "gates": [],
         "formula": _cell(NO, "no count of the weekdays missing between two sessions"),
         "js": yes("bar.session: halfDay, beforeHoliday and afterHoliday"),
         "pine": yes('time_close("D") for a half day, the missing weekday for a holiday')},
        # (2026-12-30: "how many days until the next fed meeting" was answered from days the writer remembered, three of them wrong)
        {"id": "scheduled_events", "what": "the scheduled days the market waits for, past and to come: Fed rate decisions, "
         "the CPI, jobs and PPI reports, monthly options expiration, quad witching, exchange holidays and half days; the days "
         "or sessions until the next one and since the last", "gates": [],
         "formula": _cell(NO, "no list of days"), "js": yes("bar.calendar('fed')"),
         "pine": _cell(NO, "Pine reads no calendar of UCT's")},
        # held by a formula: named so that a decline of one is known to be wrong
        {"id": "restyle", "what": "the colour, size, width, shape, label or place of a mark or line, drawn already or "
         "added now", "gates": [], "formula": yes("set_style, set_marker, set_color_states, set_placement"),
         "js": yes("the output's own fields"), "pine": yes("plot and plotshape arguments")},
        {"id": "latest_table", "what": "a table of values on the latest bar", "gates": [],
         "formula": yes("set_table"), "js": yes("a table"), "pine": yes("table.new")},
    ]


def build() -> Dict[str, Any]:
    f, js, pine = _formula_facts(), _js_facts(), _pine_facts()
    return {
        "schema": SCHEMA,
        "about": ("GENERATED by tools/capability_registry/build.py: never edit by hand. What Create Indicator can do, "
                  "per lane: what each lane draws (yes / limited / no, the limit said), the data UCT serves and what it "
                  "does not. Read by api/services/capability_registry.py (the lanes' prompts and the reply checker)."),
        "sources": [_rel(PATCH_SCHEMA), _rel(COLOR_STATES_JS), _rel(STYLE_TABLE), _rel(JS_CONTRACT),
                    _rel(DRAWING_BOUNDS), "api/services/runtime_definitions.py::admitted_capabilities",
                    "api/services/pine_authoring.py::document", "api/services/definition_conversation.py::formula_data_reads",
                    "api/services/data_catalogue.py", "app/src/components/chart/builder/authoring/crossContext.json"],
        "lanes": {
            "formula": {"ops": f["ops"], "max_outputs": f["max_outputs"], "max_color_states": f["max_color_states"],
                        "max_levels": f["max_levels"], "table_cells": f["table_cells"],
                        "marker_shapes": f["marker_shapes"]},
            "js": {"max_drawings": js["max_drawings"], "max_table_cells": js["max_table_cells"],
                   "max_text_chars": js["max_text_chars"]},
            "pine": {"admitted": pine["admitted"], "history_only": pine["history_only"]},
        },
        "drawing": drawing_topics(),
        "needs": lane_needs(),
        "data": data_section(),
    }


def render(doc: Dict[str, Any]) -> str:
    return json.dumps(doc, indent=1, ensure_ascii=False, sort_keys=False) + "\n"


def main(argv: Any = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="exit 1 when the committed registry is stale")
    args = ap.parse_args(argv)
    text = render(build())
    if args.check:
        have = OUT_PATH.read_text(encoding="utf-8") if OUT_PATH.exists() else ""
        if have != text:
            print(f"STALE: {_rel(OUT_PATH)} differs from the generator; run python tools/capability_registry/build.py")
            return 1
        print("capability registry is current")
        return 0
    tmp = OUT_PATH.with_suffix(".json.tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, OUT_PATH)
    print(f"wrote {_rel(OUT_PATH)} ({len(text)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
