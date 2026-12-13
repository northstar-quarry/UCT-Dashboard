"""⭐⭐ (2026-12-12, plan-beat-deepvue S2 / S3 / S4) EVERY CONSTANT A MEMBER MIGHT CHANGE IS A SETTING, AND AN EDIT KEEPS THEM.

A mechanical pass over the JavaScript lane's program after every build (``script_js_conversation.js_turn``), never a model
call and never a refusal:

* S2. Each tunable literal inside ``compute`` becomes a named setting with the SAME default, read back as
  ``bar.input.<key>``: a helper's length, multiplier or factor (``bar.ta.ema('close', 21)``), a lookback
  (``bar.past(x, 5)``), a level a value is compared with (``r > 70``), a multiplier (``atr * 1.5``), a drawing's line width,
  and an ``hline``'s fixed price (``price: 70`` names the new setting, ``price: 'ob'``, so the guide follows it). One value
  used in one role in several places (Bollinger's 20 in the average and the deviation) stays ONE setting. Structural
  numbers (0, 1, 100, unit conversions) stay literals.
* S3. Each colour literal inside ``compute`` becomes a colour setting; a colour chosen per state (``up ? '#26a69a' :
  '#ef5350'``) becomes one setting per state, named for the state ("Histogram rising colour", "Histogram falling colour").
* S4. An edit keeps every earlier setting: a setting the writer renamed (same type, same label or default) gets its old
  key back, so the member's chosen value still applies; one that is gone while the ask did not remove it is reported
  (``lost_settings``) for one repair.

⛔ VALUES NEVER CHANGE. The program is the same program: a literal is replaced by a setting whose default is that literal,
character for character. Where QuickJS is installed the two programs are RUN on the probe bars and must give the same
columns and drawings, else the original ships unchanged (``exposed``). Names read like a person wrote them: from the
helper ("RSI length"), the variable it is stored in ("Fast EMA length"), the output it colours ("Volume spike colour").
"""
from __future__ import annotations

import json
import math
import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

# ── a JavaScript tokenizer: enough to tell code from strings, templates, comments and regular expressions ──────────────

_PUNCT = sorted(["===", "!==", ">>>=", "**=", "...", "<<=", ">>=", ">>>", "&&=", "||=", "??=", "=>", "==", "!=", "<=",
                 ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<",
                 ">>", "{", "}", "(", ")", "[", "]", ";", ",", "<", ">", "+", "-", "*", "/", "%", "&", "|", "^", "!",
                 "~", "?", ":", "=", ".", "@", "#"], key=len, reverse=True)
_REGEX_AFTER_WORDS = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw",
                      "instanceof", "yield", "await"}
_NUM_RX = re.compile(r"(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)n?")
_IDENT_RX = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")


class Tok:
    __slots__ = ("kind", "text", "start", "end")

    def __init__(self, kind: str, text: str, start: int, end: int):
        self.kind, self.text, self.start, self.end = kind, text, start, end

    def __repr__(self) -> str:  # pragma: no cover - debugging
        return f"{self.kind}:{self.text!r}"


def _skip_string(src: str, i: int) -> int:
    q = src[i]
    i += 1
    while i < len(src):
        c = src[i]
        if c == "\\":
            i += 2
            continue
        if c == q or c == "\n":
            return i + 1
        i += 1
    return i


def _skip_template(src: str, i: int) -> int:
    i += 1
    while i < len(src):
        c = src[i]
        if c == "\\":
            i += 2
            continue
        if c == "`":
            return i + 1
        if c == "$" and src.startswith("${", i):
            i = _skip_code_until_brace(src, i + 2)
            continue
        i += 1
    return i


def _skip_code_until_brace(src: str, i: int) -> int:
    depth = 0
    while i < len(src):
        c = src[i]
        if c in "'\"":
            i = _skip_string(src, i)
            continue
        if c == "`":
            i = _skip_template(src, i)
            continue
        if src.startswith("//", i):
            j = src.find("\n", i)
            i = len(src) if j < 0 else j
            continue
        if src.startswith("/*", i):
            j = src.find("*/", i + 2)
            i = len(src) if j < 0 else j + 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            if depth == 0:
                return i + 1
            depth -= 1
        i += 1
    return i


def tokenize(src: str) -> List[Tok]:
    """Every significant token (comments and white space dropped). Never raises: an unknown character is one token."""
    out: List[Tok] = []
    i, n = 0, len(src)
    while i < n:
        c = src[i]
        if c.isspace():
            i += 1
            continue
        if src.startswith("//", i):
            j = src.find("\n", i)
            i = n if j < 0 else j
            continue
        if src.startswith("/*", i):
            j = src.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c in "'\"":
            j = _skip_string(src, i)
            out.append(Tok("str", src[i:j], i, j))
            i = j
            continue
        if c == "`":
            j = _skip_template(src, i)
            out.append(Tok("tmpl", src[i:j], i, j))
            i = j
            continue
        if c.isdigit() or (c == "." and i + 1 < n and src[i + 1].isdigit()):
            m = _NUM_RX.match(src, i)
            j = m.end() if m and m.end() > i else i + 1
            out.append(Tok("num", src[i:j], i, j))
            i = j
            continue
        m = _IDENT_RX.match(src, i)
        if m:
            out.append(Tok("ident", m.group(0), i, m.end()))
            i = m.end()
            continue
        if c == "/":
            prev = out[-1] if out else None
            regex_ok = (prev is None or (prev.kind == "punct" and prev.text not in (")", "]", "}"))
                        or (prev.kind == "ident" and prev.text in _REGEX_AFTER_WORDS))
            if regex_ok:
                j, in_class = i + 1, False
                while j < n and src[j] != "\n":
                    if src[j] == "\\":
                        j += 2
                        continue
                    if src[j] == "[":
                        in_class = True
                    elif src[j] == "]":
                        in_class = False
                    elif src[j] == "/" and not in_class:
                        break
                    j += 1
                j += 1
                while j < n and (src[j].isalnum() or src[j] == "_"):
                    j += 1
                out.append(Tok("regex", src[i:j], i, j))
                i = j
                continue
        for p in _PUNCT:
            if src.startswith(p, i):
                out.append(Tok("punct", p, i, i + len(p)))
                i += len(p)
                break
        else:
            out.append(Tok("punct", c, i, i + 1))
            i += 1
    return out


def _pairs(toks: List[Tok]) -> Dict[int, int]:
    """Matching bracket indexes, both ways."""
    stack: List[int] = []
    out: Dict[int, int] = {}
    match = {")": "(", "]": "[", "}": "{"}
    for k, t in enumerate(toks):
        if t.kind != "punct":
            continue
        if t.text in "([{":
            stack.append(k)
        elif t.text in ")]}":
            if stack and toks[stack[-1]].text == match[t.text]:
                o = stack.pop()
                out[o] = k
                out[k] = o
    return out


def _is(t: Optional[Tok], text: str) -> bool:
    return t is not None and t.text == text and t.kind in ("punct", "ident")


def _num_value(text: str) -> Optional[float]:
    try:
        t = text.replace("_", "")
        if t.endswith("n"):
            return None
        if t[:2].lower() in ("0x", "0b", "0o"):
            return float(int(t, 0))
        return float(t)
    except ValueError:
        return None


def _str_value(tok: Tok) -> Optional[str]:
    if tok.kind != "str":
        return None
    try:
        return json.loads('"' + tok.text[1:-1].replace('"', '\\"').replace("\\'", "'") + '"')
    except Exception:  # noqa: BLE001
        return None


_HEX_RX = re.compile(r"^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")


# ── the program's shape: indicator({...}), its inputs, outputs and compute body ────────────────────────────────────────

class Program:
    def __init__(self, src: str):
        self.src = src
        self.toks = tokenize(src)
        self.pair = _pairs(self.toks)
        self.obj: Optional[Tuple[int, int]] = None      # the indicator object's braces
        self.props: Dict[str, Tuple[int, int, int]] = {}  # name -> (key token, value start, value end exclusive)
        self.body: Optional[Tuple[int, int]] = None     # compute's body braces
        self.param: Optional[str] = None
        self._find()

    def _find(self) -> None:
        t = self.toks
        for k in range(len(t) - 2):
            if t[k].kind == "ident" and t[k].text == "indicator" and _is(t[k + 1], "(") and _is(t[k + 2], "{"):
                if k > 0 and t[k - 1].text in (".", "function"):
                    continue
                close = self.pair.get(k + 2)
                if close is None:
                    return
                self.obj = (k + 2, close)
                break
        if not self.obj:
            return
        self.props = self._object_props(*self.obj)
        c = self.props.get("compute")
        if not c:
            return
        key, vs, ve = c
        # compute(bar) {  |  compute: function (bar) {  |  compute: (bar) => {  |  compute: bar => {
        j = vs
        if _is(t[j], "function"):
            j += 1
            if t[j].kind == "ident":
                j += 1
        if _is(t[j], "("):
            close = self.pair.get(j)
            if close is None:
                return
            names = [x.text for x in t[j + 1:close] if x.kind == "ident"]
            self.param = names[0] if names else None
            j = close + 1
        elif t[j].kind == "ident":
            self.param = t[j].text
            j += 1
        if _is(t[j], "=>"):
            j += 1
        if _is(t[j], "{") and j in self.pair:
            self.body = (j, self.pair[j])

    def _object_props(self, o: int, c: int) -> Dict[str, Tuple[int, int, int]]:
        """Each top-level property of the object between braces o..c: name -> (key token, value start, value end)."""
        t = self.toks
        out: Dict[str, Tuple[int, int, int]] = {}
        k = o + 1
        while k < c:
            key = t[k]
            name = key.text if key.kind == "ident" else (_str_value(key) if key.kind == "str" else None)
            if name is None:
                k += 1
                continue
            if _is(t[k + 1], ":"):
                vs = k + 2
            elif _is(t[k + 1], "("):            # a method: compute(bar) { ... }
                vs = k + 1
            else:                                   # shorthand or something else: skip to the next comma
                vs = None
            j = vs if vs is not None else k + 1
            while j < c and not _is(t[j], ","):
                if t[j].kind == "punct" and t[j].text in "([{" and j in self.pair:
                    j = self.pair[j] + 1
                    continue
                j += 1
            if vs is not None:
                out[name] = (k, vs, j)
            k = j + 1
        return out

    def sub_object(self, name: str) -> Optional[Tuple[int, int]]:
        p = self.props.get(name)
        if not p:
            return None
        _, vs, ve = p
        if _is(self.toks[vs], "{") and self.pair.get(vs) == ve - 1:
            return vs, ve - 1
        return None

    def literal_fields(self, o: int, c: int) -> Dict[str, Tuple[int, int]]:
        """name -> (value start, value end) of an object literal's top-level properties."""
        return {n: (vs, ve) for n, (_, vs, ve) in self._object_props(o, c).items()}


# ── words ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

_HELPER_LABEL = {"sma": "SMA", "ema": "EMA", "rma": "RMA", "wma": "WMA", "hma": "HMA", "vwma": "VWMA", "rsi": "RSI",
                 "atr": "ATR", "macd": "MACD", "bb": "Bollinger", "stoch": "Stochastic", "wpr": "Williams %R",
                 "cci": "CCI", "mfi": "MFI", "highest": "Highest", "lowest": "Lowest", "stdev": "Deviation",
                 "sum": "Sum", "median": "Median", "percentile": "Percentile", "percentrank": "Percent rank",
                 "linreg": "Regression", "correlation": "Correlation", "change": "Change", "roc": "Rate of change",
                 "supertrend": "Supertrend", "dmi": "DMI", "zigzag": "Zigzag", "vwapBands": "VWAP band",
                 "obv": "OBV", "tr": "True range", "highestbars": "Highest", "lowestbars": "Lowest"}
_PROPER = {"Bollinger", "Supertrend", "Williams %R"}
#: helpers whose one length is one setting when they read one source (Bollinger's average and deviation)
_BAND_FAMILY = {"bb", "stdev", "sma"}
_PARAM_ROLE = {"len": ("length", "int"), "length": ("length", "int"), "atrLen": ("ATR length", "int"),
               "diLen": ("DI length", "int"), "adxSmooth": ("ADX smoothing", "int"),
               "fast": ("fast length", "int"), "slow": ("slow length", "int"), "signal": ("signal length", "int"),
               "mult": ("multiplier", "float"), "factor": ("factor", "float"), "p": ("percentile", "float"),
               "k": ("lookback", "int"), "pct": ("reversal %", "float")}
_GENERIC_NAMES = {"v", "x", "y", "e", "r", "s", "a", "b", "c", "d", "m", "n", "t", "val", "value", "tmp", "res",
                  "result", "out", "ret", "o", "h", "l", "p", "q", "z", "w", "u", "f", "g"}
_COLOUR_NAMES = {"col", "color", "colour", "c", "clr", "fill", "bg", "barcolor", "barcol", "paint", "tone", "shade",
                 "hue", "cl"}
_STATE_PAIRS = {"up": "down", "down": "up", "bull": "bear", "bear": "bull", "bullish": "bearish",
                "bearish": "bullish", "long": "short", "short": "long", "rising": "falling", "falling": "rising",
                "buy": "sell", "sell": "buy", "positive": "negative", "negative": "positive", "above": "below",
                "below": "above", "inside": "outside", "outside": "inside", "on": "off", "off": "on",
                "high": "low", "low": "high", "strong": "weak", "weak": "strong", "green": "red", "red": "green",
                "rise": "fall", "fall": "rise", "gain": "loss", "loss": "gain", "uptrend": "downtrend",
                "downtrend": "uptrend"}
_PAST_WORDS = {"prev", "previous", "prior", "last", "old", "before", "yesterday"}
_DRAW_CALL = {"label": "Label", "box": "Box", "line": "Line", "table": "Table", "rows": "Table"}
_DRAW_PROP = {"color": "", "textColor": "text", "bg": "background", "border": "border", "up": "up", "down": "down"}
_SKIP_SUBJECT = {"index", "i", "j", "k", "n", "minute", "weekday", "isNew", "time", "count_", "length", "abs"}
#: a level or guide at these is structural (the plan's rule), never a setting
_STRUCTURAL = {0.0, 1.0, -1.0, 100.0, -100.0}
#: ⛔ (2026-12-13, the settings round: 62 against 64) what a member never tunes, whatever its name: a guide at the middle of a
#: 0-100 scale, a transparency, a calendar or index key, a position in a list
_HLINE_STRUCTURAL = _STRUCTURAL | {50.0, -50.0}
_LOGIC_WORDS = {"alpha", "opacity", "transparency", "transp", "transparent", "idx", "index", "month", "year", "quarter",
                "day", "days", "hour", "minute", "weekday", "week", "key", "code", "id", "pos", "position", "slot", "row",
                "col", "column", "cell", "len", "length", "size", "count", "num", "digits", "decimals", "precision",
                "step", "steps", "loop", "iter", "shade", "tone", "hue", "byte", "fade", "dir", "direction", "sign",
                "state", "mode", "type", "kind", "phase", "bucket", "rank", "nz", "na", "flag", "bit", "level"}
#: a multiple a trader tunes is a multiple of a VOLATILITY measure ("ATR multiple"); every other product is a formula
_VOLATILITY_WORDS = {"atr", "true range", "range", "deviation", "stdev", "std", "sigma", "volatility", "adr", "band",
                     "dev", "tr", "spread"}
#: the one shape a name may take: plain words, no digits, no operators (an ordinal length 'SMA 2 length' excepted)
_PLAIN_LABEL = re.compile(r"^[A-Z][A-Za-z%'-]*( [A-Za-z%'-]+){0,4}$")
_ORDINAL_LABEL = re.compile(r"^[A-Z][A-Za-z%'-]*( [A-Za-z%'-]+){0,2} [1-9] (length|lookback)$")


_SHORT_WORDS = {"up", "on", "off", "in", "of", "to", "by", "at", "vs", "per", "and", "or", "no", "low", "big"}


def _plain_name(label: str, role: str = "") -> bool:
    """Does this read as a person's name for a setting? Plain words only (no digits, operators or formula text), every
    word of three letters or more, or a known acronym."""
    if not label:
        return False
    if not (_PLAIN_LABEL.match(label) or (role in ("length", "lookback") and _ORDINAL_LABEL.match(label))):
        return False
    for w in label.split():
        if w.isdigit():
            continue
        lw = w.lower().strip("%'-")
        if "%" in w or lw in _SHORT_WORDS:
            continue
        if lw in _ACRONYMS or w.upper() in {"ATR", "RSI", "EMA", "SMA", "VWAP", "MACD", "ADX", "DMI", "CCI", "MFI", "OBV",
                                            "HMA", "WMA", "RMA", "VWMA", "DI", "POC", "RSV", "ADR"}:
            continue
        if len(lw) < 3 or not re.search(r"[aeiouy]", lw):
            return False
    return True
#: multiplying by these is a unit, never a setting
_UNIT_FACTORS = {0.0, 1.0, -1.0, 100.0, 1000.0, 1e6, 1e9, 1e3, 60.0, 24.0, 7.0, 52.0, 252.0, 365.0, 0.01, 1440.0,
                 3600.0, 86400.0, 86400000.0, 3600000.0, 60000.0, 0.001, 1e-6}


def _words(name: str) -> List[str]:
    name = re.sub(r"[_$]+", " ", name)
    name = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", name)
    name = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", name)
    return [w for w in name.split() if w]


_ACRONYMS = {"ema", "sma", "rsi", "atr", "macd", "vwap", "adr", "adx", "dmi", "cci", "mfi", "obv", "rs", "hma", "wma",
             "rma", "vwma", "spy", "qqq", "bb", "ma", "dc", "kc", "ttm", "pct"}


#: a trader's short names, read out in full
_ABBREV = {"ob": "overbought", "os": "oversold", "rng": "range", "hh": "higher high", "ll": "lower low",
           "hl": "higher low", "lh": "lower high", "lo": "low", "hi": "high", "vol": "volume", "avg": "average",
           "chg": "change", "ret": "return", "dist": "distance", "thr": "threshold", "thresh": "threshold",
           "sig": "signal", "hist": "histogram", "tol": "tolerance", "op": "open", "cl": "close", "mid": "middle",
           "mi": "middle", "mm": "middle", "frd": "forward", "fwd": "forward", "dn": "down", "lvl": "level",
           "sz": "size", "pos": "position", "neg": "negative", "pct": "percent", "mult": "multiplier",
           "len": "length", "lb": "lookback", "upr": "upper", "lwr": "lower", "bw": "bandwidth", "sl": "stop",
           "tp": "target", "tgt": "target", "rv": "relative volume", "rvol": "relative volume", "dev": "deviation",
           "std": "deviation", "sd": "deviation", "atrp": "ATR percent", "mom": "momentum", "osc": "oscillator",
           "src": "source", "va": "value area", "vavg": "average volume", "poc": "POC", "bull": "bull", "bear": "bear", "rsv": "RSV", "r2": "", "alpha": "alpha"}


def _human(name: str) -> str:
    """'fastEma' -> 'Fast EMA', 'vol_ratio' -> 'Volume ratio', 's200' -> '' (a number in a name is the default's)."""
    raw = [w for w in _words(name) if not re.search(r"\d", w)]
    ws = []
    for w in raw:
        lw = w.lower()
        if lw in _ABBREV:
            if _ABBREV[lw]:
                ws.append(_ABBREV[lw])
        elif lw in _ACRONYMS:
            ws.append(w.upper())
        elif len(lw) <= 2 and lw not in _SHORT_WORDS:
            continue                                # (a two-letter name is a variable's, never a word: 'wr', 'nz')
        else:
            ws.append(lw)
    ws = [w.upper() if w.lower() in _ACRONYMS else w for w in " ".join(ws).split()]
    if not ws:
        return ""
    if ws[0].lower() == "is" and len(ws) > 1:
        ws = ws[1:]
    s = " ".join(ws)
    return s[0].upper() + s[1:]


def _sentence(s: str) -> str:
    s = re.sub(r"\s+", " ", s).strip()
    return (s[0].upper() + s[1:]) if s else s


def _key_of(label: str) -> str:
    ws = [w for w in re.split(r"[^A-Za-z0-9]+", label) if w]
    if not ws:
        return "setting"
    key = ws[0].lower() + "".join(w[:1].upper() + w[1:].lower() for w in ws[1:])
    if key[0].isdigit():
        key = "n" + key
    return key[:40]


def _helper_params() -> Dict[str, List[str]]:
    from api.services import script_server_lane as ssl
    doc = json.loads((ssl.PRELUDE_PATH.parent / "helperTable.json").read_text(encoding="utf-8"))
    out: Dict[str, List[str]] = {}
    for sig, _, _ in doc["ta"]:
        m = re.match(r"([A-Za-z_]\w*)\((.*)\)$", sig)
        if not m:
            continue
        params = [re.split(r"\s*=\s*", p.strip())[0] for p in m.group(2).split(",") if p.strip()]
        out[m.group(1)] = params
    return out


# ── finding the tunable literals ───────────────────────────────────────────────────────────────────────────────────────

class _Setting:
    def __init__(self, role: str, label: str, typ: str, default_text: str, group: Tuple):
        self.role, self.label, self.type, self.default_text, self.group = role, label, typ, default_text, group
        self.spans: List[Tuple[int, int]] = []          # token index ranges [a, b) replaced by bar.input.<key>
        self.key = ""
        self.hline_key: Optional[str] = None


_BOUNDARY = {";", ",", "(", "[", "{", "}", "=", "?", ":", "&&", "||", "??", "return", "=>", "!", "==", "===", "!=",
             "!==", "+=", "-=", "*=", "/="}


class _Finder:
    def __init__(self, prog: Program):
        self.p = prog
        self.t = prog.toks
        self.pair = prog.pair
        self.params = _helper_params()
        self.var_helper: Dict[str, str] = {}             # const r = bar.ta.rsi(...) -> r: rsi
        self.settings: Dict[Tuple, _Setting] = {}
        self.taken: set = set()                         # token indexes already turned into a setting
        o = prog.sub_object("outputs")
        self.output_labels: Dict[str, str] = {}
        self.output_types: Dict[str, str] = {}
        if o:
            for name, (vs, ve) in prog.literal_fields(*o).items():
                if _is(self.t[vs], "{") and self.pair.get(vs) == ve - 1:
                    f = prog.literal_fields(vs, ve - 1)
                    lab = f.get("label")
                    if lab and self.t[lab[0]].kind == "str":
                        self.output_labels[name] = _str_value(self.t[lab[0]]) or name
                    ty = f.get("type")
                    self.output_types[name] = (_str_value(self.t[ty[0]]) if ty and self.t[ty[0]].kind == "str" else "line") or "line"

    # (a name a person would read for a variable, a series or an output; "" for a generic one)
    def _name(self, ident: str) -> str:
        if ident in self.output_labels:
            return self.output_labels[ident]
        if ident in self.var_helper:
            return _HELPER_LABEL.get(self.var_helper[ident], _human(self.var_helper[ident]))
        if ident.lower() in _GENERIC_NAMES or len(ident) <= 1:
            return ""
        return _human(ident)

    def _is_param(self, k: int) -> bool:
        return self.t[k].kind == "ident" and self.t[k].text == self.p.param

    def _ta_call(self, k: int) -> Optional[str]:
        """The helper name when tokens k.. read `<param>.ta.<name>(`."""
        t = self.t
        if k + 4 < len(t) and self._is_param(k) and _is(t[k + 1], ".") and _is(t[k + 2], "ta") and _is(t[k + 3], ".") \
                and t[k + 4].kind == "ident" and k + 5 < len(t) and _is(t[k + 5], "("):
            return t[k + 4].text
        return None

    def _args(self, open_paren: int) -> List[Tuple[int, int]]:
        """[a, b) token ranges of a call's top-level arguments."""
        close = self.pair.get(open_paren)
        if close is None:
            return []
        out, a, k = [], open_paren + 1, open_paren + 1
        while k < close:
            if self.t[k].kind == "punct" and self.t[k].text in "([{" and k in self.pair:
                k = self.pair[k] + 1
                continue
            if _is(self.t[k], ","):
                out.append((a, k))
                a = k + 1
            k += 1
        if a < close:
            out.append((a, close))
        return out

    def _single_num(self, a: int, b: int) -> Optional[Tuple[int, int, float]]:
        """The argument is one number literal (or a negated one): (start, end, value)."""
        t = self.t
        if b - a == 1 and t[a].kind == "num":
            v = _num_value(t[a].text)
            return (a, b, v) if v is not None else None
        if b - a == 2 and _is(t[a], "-") and t[a + 1].kind == "num":
            v = _num_value(t[a + 1].text)
            return (a, b, -v) if v is not None else None
        return None

    def _str_arg(self, rng: Tuple[int, int]) -> Optional[str]:
        a, b = rng
        if b - a == 1 and self.t[a].kind == "str":
            return _str_value(self.t[a])
        return None

    def _assigned_name(self, k: int) -> str:
        """`const NAME = ...` or `bar.set('NAME', ...)` around the expression starting near token k ('' if none)."""
        t = self.t
        j = k - 1
        depth = 0
        while j >= self.p.body[0]:
            x = t[j]
            if x.kind == "punct" and x.text in ")]}" :
                depth += 1
            elif x.kind == "punct" and x.text in "([{":
                if depth == 0:
                    # bar.set('name', <here>)
                    if x.text == "(" and j >= 3 and _is(t[j - 1], "set") and _is(t[j - 2], ".") and self._is_param(j - 3) \
                            and t[j + 1].kind == "str":
                        return _str_value(t[j + 1]) or ""
                    if x.text != "(":
                        return ""
                else:
                    depth -= 1
            elif depth == 0 and x.kind == "punct" and x.text == "=" and j >= 1 and t[j - 1].kind == "ident":
                return t[j - 1].text
            elif depth == 0 and x.kind == "punct" and x.text in (";", "}", "{"):
                return ""
            j -= 1
        return ""

    def _add(self, group: Tuple, role: str, label: str, typ: str, default_text: str, span: Tuple[int, int]) -> None:
        if any(i in self.taken for i in range(*span)):
            return
        s = self.settings.get(group)
        if s is None:
            s = self.settings[group] = _Setting(role, label, typ, default_text, group)
        s.spans.append(span)
        self.taken.update(range(*span))

    # S2 (a): a helper's length, multiplier, factor; (b) a lookback
    def helpers(self) -> None:
        t = self.t
        a0, b0 = self.p.body
        for k in range(a0, b0):
            name = self._ta_call(k)
            if name:
                assigned = self._assigned_name(k)
                if assigned:
                    self.var_helper.setdefault(assigned, name)
        for k in range(a0, b0):
            name = self._ta_call(k)
            if name and name in self.params:
                params = self.params[name]
                args = self._args(k + 5)
                src = None
                if params and params[0] in ("src", "a") and args:
                    src = self._str_arg(args[0]) or (" ".join(x.text for x in t[args[0][0]:args[0][1]]) or None)
                qual = self._qual(self._assigned_name(k), name)
                if not qual and src and src not in ("close",) and re.match(r"^[A-Za-z_]\w*$", src):
                    qual = self._name(src) or _human(src)
                for idx, rng in enumerate(args):
                    if idx >= len(params) or params[idx] not in _PARAM_ROLE:
                        continue
                    one = self._single_num(*rng)
                    if not one:
                        continue
                    role, typ = _PARAM_ROLE[params[idx]]
                    v = one[2]
                    if typ == "int" and (v != int(v) or v <= 1):
                        continue
                    if typ == "float" and v in (0.0,):
                        continue
                    helper = _HELPER_LABEL.get(name, _human(name))
                    if qual and helper not in _PROPER and not any(c.isupper() for c in helper[1:]):
                        helper = helper.lower()
                    label = _sentence(f"{qual} {helper} {role}")
                    # ⭐ one length in one role is one setting: the band's average and its deviation on one source
                    fam = name if name not in _BAND_FAMILY else "band"
                    group = ("len", role, v, src, fam if fam == "band" else f"{name}:{qual}") if role == "length" \
                        else ("arg", name, role, v, qual)
                    self._add(group, "length" if typ == "int" else "multiplier", label, typ, self._text(one), (one[0], one[1]))
            # bar.past(x, N)
            if self._is_param(k) and _is(t[k + 1], ".") and _is(t[k + 2], "past") and _is(t[k + 3], "("):
                args = self._args(k + 3)
                if len(args) == 2:
                    one = self._single_num(*args[1])
                    if one and one[2] == int(one[2]) and one[2] > 1:
                        ser = self._str_arg(args[0]) or (t[args[0][0]].text if args[0][1] - args[0][0] == 1 else "")
                        subj = self._name(ser) if ser else ""
                        label = _sentence(f"{subj} lookback" if subj else "Bars back")
                        self._add(("past", ser, one[2]), "lookback", label, "int", self._text(one), (one[0], one[1]))

    def _qual(self, assigned: str, helper: str) -> str:
        if not assigned or assigned.lower() in _GENERIC_NAMES or len(assigned) <= 1:
            return ""
        ws = [w for w in _words(assigned) if w.lower() != helper.lower() and w.lower() not in ("val", "value", "line")]
        if not ws:
            return ""
        q = _human("_".join(ws))
        hl = _HELPER_LABEL.get(helper, helper).lower()
        return "" if q.lower() == hl or q.lower() in hl.split() or hl in q.lower().split() else q

    def _text(self, one: Tuple[int, int, float]) -> str:
        return "".join(x.text for x in self.t[one[0]:one[1]])

    def _operand(self, k: int, step: int) -> Optional[Tuple[int, int]]:
        """The simple operand beside the operator at k, going left (step -1) or right (+1): an identifier chain with
        dots and calls (`bar.volume`, `r`, `bar.ta.rsi('close', 14)`), as [a, b); None for anything else."""
        t = self.t
        a0, b0 = self.p.body
        j = k + step
        if step < 0:
            end = k
            while j > a0:
                x = t[j]
                if x.kind == "punct" and x.text in ")]" and j in self.pair:
                    j = self.pair[j] - 1
                    continue
                if x.kind == "ident" or _is(x, ".") or _is(x, "?."):
                    j -= 1
                    continue
                break
            start = j + 1
            if start >= end:
                return None
            if not (t[start].kind == "ident"):
                return None
            return (start, end)
        start = j
        while j < b0:
            x = t[j]
            if x.kind == "ident" or _is(x, ".") or _is(x, "?."):
                j += 1
                continue
            if x.kind == "punct" and x.text in "([" and j in self.pair and j > start:
                j = self.pair[j] + 1
                continue
            break
        if j <= start or t[start].kind != "ident":
            return None
        return (start, j)

    def _subject(self, rng: Tuple[int, int]) -> Tuple[str, List[str]]:
        t = self.t
        idents = [x.text for x in t[rng[0]:rng[1]] if x.kind == "ident"]
        if not idents:
            return "", idents
        if idents[0] == "Math":
            return "", idents
        helper = self._ta_call(rng[0])
        if helper:
            return _HELPER_LABEL.get(helper, _human(helper)), idents
        last = idents[-1]
        if idents[0] == self.p.param and len(idents) == 2:
            return _human(last), idents
        return self._name(last), idents

    # S2 (c) levels and (d) multipliers
    def comparisons(self) -> None:
        t = self.t
        a0, b0 = self.p.body
        cmp_ops = {">", ">=", "<", "<="}
        for k in range(a0 + 1, b0):
            if t[k].kind != "num" or k in self.taken:
                continue
            v = _num_value(t[k].text)
            if v is None:
                continue
            neg = _is(t[k - 1], "-") and (t[k - 2].kind == "punct" and t[k - 2].text not in (")", "]"))
            a = k - 1 if neg else k
            b = k + 1
            value = -v if neg else v
            before, after = t[a - 1], t[b] if b < len(t) else None
            if after is not None and after.kind == "ident" and "\n" in self.p.src[t[b - 1].end:after.start]:
                after = None                        # (a statement that ends at the line's end, with no semicolon)
            # a level: <operand> OP number (and nothing more on the number's side)
            if before.kind == "punct" and before.text in cmp_ops and (after is None or after.text in _BOUNDARY
                                                                       or after.text in (")", "]", "}")):
                rng = self._operand(a - 1, -1)
                self._level(rng, before.text, value, (a, b), flip=False)
                continue
            if after is not None and after.kind == "punct" and after.text in cmp_ops and before.text in _BOUNDARY:
                rng = self._operand(b, +1)
                self._level(rng, after.text, value, (a, b), flip=True)
                continue
            # a multiplier: <operand> * number  |  number * <operand>
            if _is(before, "*") and (after is None or after.text in _BOUNDARY or after.text in (")", "]", "}", "+", "-",
                                                                                                 ">", "<", ">=", "<=")):
                rng = self._operand(a - 1, -1)
                self._mult(rng, value, (a, b))
                continue
            if after is not None and _is(after, "*") and (before.text in _BOUNDARY or before.text in ("+", "-", "<", ">",
                                                                                                       "<=", ">=")):
                # (never `2 * x ** 2`, never `* x)` inside a larger product we cannot see)
                rng = self._operand(b, +1)
                if rng and rng[1] < len(t) and t[rng[1]].text in ("**", "/", "*"):
                    continue
                self._mult(rng, value, (a, b))

    def _level(self, rng, op: str, value: float, span: Tuple[int, int], flip: bool) -> None:
        if rng is None or value in _STRUCTURAL:
            return
        subj, idents = self._subject(rng)
        if any(i in _SKIP_SUBJECT for i in idents) or (idents and idents[-1] in ("length", "size")):
            return
        if not idents or idents[0] == "Math":
            return
        # ⛔ (2026-12-13) a level is a threshold a person would name: never a generic "Level", never a transparency, a
        # calendar key, a count of a loop or a mode compared to a number
        words = {w.lower() for i in idents for w in _words(i)}
        if words & _LOGIC_WORDS or not subj or not _plain_name(f"{subj} level"):
            return
        # ...and the thing compared is a MEASURE the member knows by name: a helper's value (RSI), an output (its own
        # label) or a bar field (volume), never a working variable ('all', 'rate', 'top')
        last = idents[-1]
        known = (self._ta_call(rng[0]) is not None or last in self.var_helper or last in self.output_labels
                 or (idents[0] == self.p.param and len(idents) == 2 and last in ("open", "high", "low", "close", "volume")))
        if not known:
            return
        upward = (op in (">", ">=")) != flip
        hline = self.hline_prices.get(value)
        if hline is not None:
            self._add(("hline", hline), "level", "", "float", "", span)
            return
        int_like = any(w in " ".join(idents).lower() for w in ("bars", "streak", "since"))
        typ = "int" if int_like and value == int(value) else "float"
        label = _sentence(f"{subj} {'threshold' if int_like else 'level'}") if subj else ("Threshold" if int_like else "Level")
        self._add(("level", subj, value, upward), "level", label, typ, self._span_text(span), span)
        got = self.settings.get(("level", subj, value, upward))
        if got is not None:
            got.upward = upward

    def _mult(self, rng, value: float, span: Tuple[int, int]) -> None:
        if rng is None or value in _UNIT_FACTORS or value <= 0:
            return
        subj, idents = self._subject(rng)
        if not idents or any(i in _SKIP_SUBJECT for i in idents) or idents[0] == "Math":
            return
        # ⛔ (2026-12-13) only a multiple of a volatility measure ("ATR multiple"): a scale factor, a quarter key, a
        # transparency or any other product is the formula's own
        helper = self._ta_call(rng[0])
        said = " ".join([subj.lower()] + [w.lower() for i in idents for w in _words(i)] + ([helper.lower()] if helper else []))
        if not subj or not any(re.search(rf"\b{re.escape(w)}\b", said) for w in _VOLATILITY_WORDS):
            return
        label = _sentence(f"{subj} multiple")
        self._add(("mult", subj, value), "multiplier", label, "float", self._span_text(span), span)

    def _span_text(self, span: Tuple[int, int]) -> str:
        return "".join(x.text for x in self.t[span[0]:span[1]])

    # S2: an hline's fixed price
    def hlines(self) -> None:
        self.hline_prices: Dict[float, str] = {}
        self.hline_spans: List[Tuple[str, str, Tuple[int, int], str]] = []   # output key, label, span, default text
        o = self.p.sub_object("outputs")
        if not o:
            return
        for name, (vs, ve) in self.p.literal_fields(*o).items():
            if not (_is(self.t[vs], "{") and self.pair.get(vs) == ve - 1):
                continue
            f = self.p.literal_fields(vs, ve - 1)
            ty = f.get("type")
            if not ty or _str_value(self.t[ty[0]]) != "hline" or "price" not in f:
                continue
            one = self._single_num(*f["price"])
            if not one or one[2] in _HLINE_STRUCTURAL:   # (a zero line, a 50 or 100 line: structural, never a setting)
                continue
            label = self.output_labels.get(name) or _sentence(f"{_human(name)} level")
            self.hline_prices.setdefault(one[2], name)
            self.hline_spans.append((name, label, (one[0], one[1]), self._text(one)))

    # S2 (e): a drawing's width; S3: every colour literal
    def drawings_and_colours(self) -> None:
        t = self.t
        a0, b0 = self.p.body
        for k in range(a0 + 1, b0):
            x = t[k]
            if k in self.taken:
                continue
            if x.kind == "num" and _is(t[k - 1], ":") and _is(t[k - 2], "width") and t[k + 1].text in (",", "}"):
                v = _num_value(x.text)
                call = self._enclosing_call(k)
                if v and v == int(v) and call in _DRAW_CALL:
                    self._add(("width", call, v), "width", f"{_DRAW_CALL[call]} width", "int", x.text, (k, k + 1))
                continue
            if x.kind != "str":
                continue
            sv = _str_value(x)
            if not sv or not _HEX_RX.match(sv):
                continue
            # never a colour inside a string sum or a comparison (it would be text, not a paint)
            if t[k - 1].text in ("+", "==", "===", "!=", "!==") or t[k + 1].text in ("+", "==", "===", "!=", "!=="):
                continue
            self._colour(k, sv)

    def _enclosing_call(self, k: int) -> str:
        """The drawing call (`bar.label`, `bar.box`, ...) whose argument list holds token k, '' if none."""
        t = self.t
        j, depth = k, 0
        while j > self.p.body[0]:
            j -= 1
            y = t[j]
            if y.kind == "punct" and y.text in ")]}":
                depth += 1
            elif y.kind == "punct" and y.text in "([{":
                if depth:
                    depth -= 1
                elif y.text == "(" and j >= 3 and _is(t[j - 2], ".") and self._is_param(j - 3) and t[j - 1].kind == "ident":
                    return t[j - 1].text
        return ""

    def _slot(self, start: int) -> Tuple[List[str], str, str]:
        """What the expression starting at token `start` fills: ([property keys, innermost first], variable, call)."""
        t = self.t
        keys: List[str] = []
        var, call = "", ""
        j = start - 1
        while j > self.p.body[0]:
            y = t[j]
            if _is(y, ":") and t[j - 1].kind in ("ident", "str") and (_is(t[j - 2], "{") or _is(t[j - 2], ",")):
                keys.append(t[j - 1].text if t[j - 1].kind == "ident" else (_str_value(t[j - 1]) or ""))
                # the object this property sits in: what does it fill?
                o = j - 2
                depth = 0
                while o > self.p.body[0]:
                    z = t[o]
                    if z.kind == "punct" and z.text in ")]}":
                        depth += 1
                    elif z.kind == "punct" and z.text in "([{":
                        if depth == 0:
                            break
                        depth -= 1
                    o -= 1
                if o <= self.p.body[0] or not _is(t[o], "{"):
                    break
                j = o - 1
                if _is(t[j], "(") and j >= 3 and t[j - 1].kind == "ident" and _is(t[j - 2], ".") and self._is_param(j - 3):
                    call = t[j - 1].text
                    break
                if _is(t[j], ","):
                    call = self._enclosing_call(j)
                    break
                continue
            if _is(y, "=") and t[j - 1].kind == "ident":
                var = t[j - 1].text
                break
            if _is(y, "(") or _is(y, ","):
                call = self._enclosing_call(j + 1)
                break
            break
        return keys, var, call

    def _context(self, start: int) -> str:
        keys, var, call = self._slot(start)
        for key in keys:
            if key in self.output_labels or key in self.output_types:
                return self.output_labels.get(key) or _human(key)
        if call in _DRAW_CALL:
            prop = keys[0] if keys else "color"
            return _sentence(f"{_DRAW_CALL[call]} {_DRAW_PROP.get(prop, _human(prop).lower())}")
        if var and var.lower() not in _COLOUR_NAMES and var.lower() not in _GENERIC_NAMES:
            ws = [w for w in _words(var) if w.lower() not in ("color", "colour", "col", "clr")]
            return _human("_".join(ws)) if ws else ""
        for key in keys:
            if key.lower() not in _COLOUR_NAMES and key not in ("value",):
                return _human(key)
        return ""

    def _ternary_of(self, k: int) -> Optional[Tuple[int, int, int, int]]:
        """(cond start, '?', ':', end) when token k is a branch of `cond ? '#a' : '#b'` with both branches colours."""
        t = self.t
        if _is(t[k - 1], "?") and _is(t[k + 1], ":") and t[k + 2].kind == "str":
            q, c, other = k - 1, k + 1, k + 2
        elif _is(t[k - 1], ":") and t[k - 2].kind == "str" and _is(t[k - 3], "?"):
            q, c, other = k - 3, k - 1, k
        else:
            return None
        if not (_HEX_RX.match(_str_value(t[q + 1]) or "") and _HEX_RX.match(_str_value(t[c + 1]) or "")):
            return None
        end = c + 2
        if end < len(t) and t[end].text not in _BOUNDARY and t[end].text not in (")", "]", "}"):
            return None
        j = q - 1
        while j > self.p.body[0]:
            y = t[j]
            if y.kind == "punct" and y.text in ")]" and j in self.pair:
                j = self.pair[j] - 1
                continue
            if y.text in _BOUNDARY and y.text not in ("!", "==", "===", "!=", "!==", "&&", "||", "??"):
                break
            j -= 1
        return (j + 1, q, c, end)

    def _states(self, a: int, b: int) -> Tuple[str, str]:
        """The two states a condition names: ('rising', 'falling'), ('above', 'below'), ('spike', 'not spike')..."""
        t = self.t
        toks = t[a:b]
        neg = False
        while toks and _is(toks[0], "!"):
            neg, toks = not neg, toks[1:]
        if toks and _is(toks[0], "(") and self.pair.get(a + (b - a - len(toks))) == b - 1:
            toks = toks[1:-1]
        # a compound condition (`m !== null && prev !== null && m > prev`) is named by its last comparison
        if any(x.text in ("&&",) for x in toks) and not any(x.text in ("||",) for x in toks):
            depth, cut = 0, 0
            for i, x in enumerate(toks):
                if x.kind == "punct" and x.text in "([{":
                    depth += 1
                elif x.kind == "punct" and x.text in ")]}":
                    depth -= 1
                elif depth == 0 and x.text == "&&":
                    cut = i + 1
            last = toks[cut:]
            if any(x.text in (">", ">=", "<", "<=") for x in last):
                toks = last
        ops = [i for i, x in enumerate(toks) if x.kind == "punct" and x.text in (">", ">=", "<", "<=")]
        pair: Tuple[str, str]
        if len(ops) == 1 and not any(x.text in ("&&", "||") for x in toks):
            i = ops[0]
            rhs = toks[i + 1:]
            lhs_idents = [x.text for x in toks[:i] if x.kind == "ident"]
            rhs_idents = [x.text for x in rhs if x.kind == "ident"]
            up = toks[i].text in (">", ">=")
            if len(rhs) == 1 and rhs[0].kind == "num" and _num_value(rhs[0].text) == 0:
                pair = ("positive", "negative")
            elif "past" in rhs_idents or any(w.lower() in _PAST_WORDS for r in rhs_idents for w in _words(r)) \
                    or "past" in lhs_idents:
                pair = ("rising", "falling")
                if "past" in lhs_idents and "past" not in rhs_idents:
                    up = not up
            else:
                pair = ("above", "below")
            if not up:
                pair = (pair[1], pair[0])
        else:
            idents = [x.text for x in toks if x.kind == "ident"]
            if len(toks) and all(x.kind == "ident" or _is(x, ".") for x in toks) and idents:
                name = idents[-1]
                ws = [w.lower() for w in _words(name) if w.lower() not in ("is", "has", "now")]
                hit = next((w for w in ws if w in _STATE_PAIRS), None)
                if hit:
                    pair = (hit, _STATE_PAIRS[hit])
                else:
                    word = " ".join(ws) or name.lower()
                    pair = (word, f"not {word}")
            else:
                pair = ("on", "off")
        return (pair[1], pair[0]) if neg else pair

    def _colour(self, k: int, value: str) -> None:
        tern = self._ternary_of(k)
        if tern:
            a, q, c, end = tern
            ctx = self._context(a)
            on, off = self._states(a, q)
            for tok, word in ((q + 1, on), (c + 1, off)):
                if tok in self.taken:
                    continue
                v = _str_value(self.t[tok]) or ""
                label = _sentence(f"{ctx} {word} colour")
                self._add(("colour", label, v.upper()), "colour", label, "color", self.t[tok].text, (tok, tok + 1))
            return
        ctx = self._context(k)
        label = _sentence(f"{ctx} colour") if ctx else "Colour"
        self._add(("colour", label, value.upper()), "colour", label, "color", self.t[k].text, (k, k + 1))


def _declared_inputs(prog: Program) -> Dict[str, Dict[str, Any]]:
    """{key: {type, label, default}} of the program's `inputs: {...}` (the texts as written)."""
    o = prog.sub_object("inputs")
    out: Dict[str, Dict[str, Any]] = {}
    if not o:
        return out
    t = prog.toks
    for name, (vs, ve) in prog.literal_fields(*o).items():
        spec: Dict[str, Any] = {"key_tok": prog._object_props(*o)[name][0]}
        if _is(t[vs], "{") and prog.pair.get(vs) == ve - 1:
            f = prog.literal_fields(vs, ve - 1)
            for fld in ("type", "label"):
                if fld in f and t[f[fld][0]].kind == "str":
                    spec[fld] = _str_value(t[f[fld][0]])
            if "default" in f:
                spec["default"] = "".join(x.text for x in t[f["default"][0]:f["default"][1]])
        out[name] = spec
    return out


def _literal(typ: str, text: str) -> str:
    return text


def _decl(s: _Setting) -> str:
    bits = [f"type: '{s.type}'", f"default: {s.default_text}"]
    if s.type == "int" and s.role in ("length", "lookback", "width"):
        bits.append("min: 1")
    bits.append("label: " + json.dumps(s.label).replace("'", "\\'").replace('"', "'"))
    return f"{s.key}: {{ {', '.join(bits)} }}"


def expose(source: str) -> Tuple[str, List[Dict[str, Any]]]:
    """``(program, settings added)``: the program with every tunable literal of ``compute`` a setting (S2, S3). The
    program itself, and [], when there is nothing to add or its shape is not one this pass reads. Never raises."""
    try:
        return _expose(source)
    except Exception:  # noqa: BLE001 -- the pass never blocks a build
        return source, []


def _expose(source: str) -> Tuple[str, List[Dict[str, Any]]]:
    if not isinstance(source, str) or "indicator" not in source:
        return source, []
    prog = Program(source)
    if not prog.obj or not prog.body or not prog.param or not re.match(r"^[A-Za-z_$][\w$]*$", prog.param):
        return source, []
    f = _Finder(prog)
    f.hlines()
    f.helpers()
    f.comparisons()
    f.drawings_and_colours()
    have = _declared_inputs(prog)
    used_keys = set(have) | set(re.findall(r"\binput\s*\.\s*([A-Za-z_$][\w$]*)", source))
    used_labels = {str(v.get("label") or "").lower() for v in have.values()}
    edits: List[Tuple[int, int, str]] = []          # (char start, char end, text)
    added: List[_Setting] = []

    def unique_key(base: str) -> str:
        key, n = base, 2
        while key in used_keys:
            key, n = f"{base}{n}", n + 1
        used_keys.add(key)
        return key

    def readable(st: "_Setting") -> bool:
        """⛔ (2026-12-13) a setting with no plain name, or one whose name another setting already has, is not exposed:
        its number stays in the program as written (never "Level 2", never formula text)."""
        if getattr(st, "drop", False) or not _plain_name(st.label, st.role) or st.label.lower() in used_labels \
                or (st.role != "level" and len(st.label.split()) < 2) or st.label.lower() in ("level", "colour"):
            return False
        used_labels.add(st.label.lower())
        return True

    # hline prices: the setting takes the output's key where it is free (the contract's own example: `price: 'ob'`)
    hline_key: Dict[str, str] = {}
    for name, label, span, text in f.hline_spans:
        # (the guide's own label when it is a plain name, else one from its key: 'ob' is "Overbought level"; else none)
        if not _plain_name(label) or label.lower() in ("level", "line", "guide", "value"):
            label = _sentence(f"{_human(name)} level") if name.lower() in _ABBREV and _human(name) else ""
        s = _Setting("level", label, "float", text, ("hline", name))
        if not readable(s):
            continue
        s.key = unique_key(name if name not in used_keys else _key_of(label))
        hline_key[name] = s.key
        t0, t1 = prog.toks[span[0]], prog.toks[span[1] - 1]
        edits.append((t0.start, t1.end, f"'{s.key}'"))
        added.append(s)
    _distinct_labels([st for g, st in f.settings.items() if g[0] != "hline"])
    for group, s in f.settings.items():
        if group[0] == "hline":
            key = hline_key.get(group[1])
            if not key:
                continue
            for a, b in s.spans:
                edits.append((prog.toks[a].start, prog.toks[b - 1].end, f"{prog.param}.input.{key}"))
            continue
        if not readable(s):
            continue
        s.key = unique_key(_key_of(s.label))
        for a, b in s.spans:
            edits.append((prog.toks[a].start, prog.toks[b - 1].end, f"{prog.param}.input.{s.key}"))
        added.append(s)
    if not added:
        return source, []
    decls = [_decl(s) for s in added]
    o = prog.sub_object("inputs")
    t = prog.toks
    if o:
        close = t[o[1]]
        last = t[o[1] - 1]
        indent = _indent_of(source, t[o[0]].start) + "  "
        lead = "" if last.text in (",", "{") else ","
        text = lead + "".join(f"\n{indent}{d}," for d in decls) + "\n" + _indent_of(source, t[o[0]].start)
        # (keep what sat before the brace on its line: an empty `inputs: {}` gets its own lines)
        edits.append((last.end, close.start, text))
    else:
        # after the name and pane (where a person writes them), else first
        after_tok = prog.obj[0]
        for name in ("name", "pane", "shortName"):
            pr = prog.props.get(name)
            if pr and pr[2] < len(t) and _is(t[pr[2]], ","):
                after_tok = max(after_tok, pr[2])
        anchor = t[after_tok]
        indent = _indent_of(source, t[prog.obj[0] + 1].start) if prog.obj[0] + 1 < len(t) else "  "
        if not indent or "\n" not in source[t[prog.obj[0]].end:t[prog.obj[0] + 1].start]:
            indent = "  "
        body = "".join(f"\n{indent}  {d}," for d in decls)
        edits.append((anchor.end, anchor.end, f"\n{indent}inputs: {{{body}\n{indent}}},"))
    out = source
    for a, b, text in sorted(edits, key=lambda e: (e[0], e[1]), reverse=True):
        out = out[:a] + text + out[b:]
    return out, [{"key": s.key, "label": s.label, "type": s.type, "default": s.default_text, "role": s.role}
                 for s in added]


def _hue_name(hex_text: str) -> str:
    """A colour's plain name ('#26a69a' -> 'teal'), for telling two colour settings of one thing apart."""
    h = hex_text.strip("'\"").lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    try:
        r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    except ValueError:
        return ""
    import colorsys
    hue, light, sat = colorsys.rgb_to_hls(r, g, b)
    if sat < 0.15 or max(r, g, b) - min(r, g, b) < 0.08:
        return "white" if light > 0.85 else "black" if light < 0.15 else "grey"
    deg = hue * 360
    for top, name in ((15, "red"), (45, "orange"), (65, "yellow"), (150, "green"), (195, "teal"), (255, "blue"),
                      (290, "purple"), (335, "pink"), (361, "red")):
        if deg < top:
            return name
    return ""


def _distinct_labels(settings: List[_Setting]) -> None:
    """Two settings never share a label: two colours of one thing are told apart by their hue ('Label red colour'),
    two lengths of one helper by number ('SMA 1 length', 'SMA 2 length'), two levels of one value by side ('RSI upper
    level'); anything else left alike is not exposed (`_expose`)."""
    by: Dict[str, List[_Setting]] = {}
    for st in settings:
        by.setdefault(st.label.lower(), []).append(st)
    for same in by.values():
        if len(same) < 2:
            continue
        same.sort(key=lambda x: x.spans[0][0] if x.spans else 0)
        head, _, last = same[0].label.rpartition(" ")
        last = last if head else last.lower()
        if same[0].role == "colour":
            # each colour whose hue is its own is named by it; colours of one hue have no name that tells them apart and
            # none of them is exposed, so a second pass meets the same group and adds nothing
            hues = [_hue_name(x.default_text) for x in same]
            for x, hue in zip(same, hues):
                if hue and hues.count(hue) == 1:
                    x.label = _sentence(f"{head} {hue} {last}")
                else:
                    x.drop = True
            continue
        if same[0].role == "level":
            sides = [getattr(x, "upward", None) for x in same]
            if len(same) == 2 and None not in sides and sides[0] != sides[1]:
                for x in same:
                    x.label = _sentence(f"{head} {'upper' if x.upward else 'lower'} {last}")
                continue
            for x in same:
                x.drop = True
            continue
        if same[0].role in ("length", "lookback") and head:
            for n, x in enumerate(same, 1):
                x.label = _sentence(f"{head} {n} {last}")
            continue
        for x in same:                              # (no plain name tells them apart: none is exposed)
            x.drop = True


def _indent_of(src: str, at: int) -> str:
    line_start = src.rfind("\n", 0, at) + 1
    m = re.match(r"[ \t]*", src[line_start:])
    return m.group(0) if m else ""


# ── the pass as the door runs it: proven by a run where QuickJS is installed ───────────────────────────────────────────

def _run_record(source: str) -> Any:
    from api.services import script_server_lane as ssl
    from api.services import script_js_conversation as sjc
    bars = sjc._probe_bars()
    cols = sjc._probe_data_columns(sjc.declared_data(source), len(bars))
    try:
        r = ssl.run(source, bars, data_columns=cols or None, raw_drawings=True)
    except ssl.ScriptRefused as refused:
        return ("refused", refused.guard)
    drawings = r.get("drawings")
    return ("ran", {k: [None if v is None or (isinstance(v, float) and math.isnan(v)) else round(float(v), 9)
                        for v in col] for k, col in (r.get("columns") or {}).items()},
            json.dumps(drawings, sort_keys=True, default=str))


def exposed(source: Any, trace: Optional[Dict[str, Any]] = None) -> Any:
    """THE DOOR'S CALL: ``source`` with its tunable constants as settings, or ``source`` itself (nothing to add, a shape
    this pass does not read, or a run that disagrees). ⛔ Never refuses, never raises."""
    if not isinstance(source, str):
        return source
    out, added = expose(source)
    if not added or out == source:
        return source
    try:
        from api.services import script_server_lane as ssl
        if ssl.available():
            from api.services import script_js_conversation as sjc
            # the new settings must be declared as the schema says (a new build's own check), and compute the same
            try:
                ssl.run(out, sjc._probe_bars(20), strict=True)
            except ssl.ScriptRefused as refused:
                if refused.guard == ssl.GUARD_INPUT:
                    raise
            if _run_record(out) != _run_record(source):
                if trace is not None:
                    trace["settings_pass"] = "differs"
                return source
    except Exception:  # noqa: BLE001 -- a pass that cannot be proven ships the program as written
        if trace is not None:
            trace["settings_pass"] = "unproven"
        return source
    if trace is not None:
        trace["settings_pass"] = len(added)
    return out


# ── S4: an edit keeps every setting ────────────────────────────────────────────────────────────────────────────────────

_REMOVE_RX = re.compile(r"\b(remove|removing|drop|dropping|delete|deleting|without|get rid of|no longer|lose|take out|"
                        r"take away|strip|ditch|hide the setting|fewer settings)\b", re.I)


def _rename(source: str, old: str, new: str) -> str:
    """Every reference of the setting key `old` renamed to `new`: its declaration, `.input.old`, `input['old']` and an
    hline's `price: 'old'` (only where `old` is not also an output's own key)."""
    prog = Program(source)
    t = prog.toks
    edits: List[Tuple[int, int, str]] = []
    decl = _declared_inputs(prog).get(old)
    if decl and "key_tok" in decl:
        kt = t[decl["key_tok"]]
        edits.append((kt.start, kt.end, new if kt.kind == "ident" else f"'{new}'"))
    for k in range(2, len(t)):
        x = t[k]
        if x.kind == "ident" and x.text == old and _is(t[k - 1], ".") and _is(t[k - 2], "input"):
            edits.append((x.start, x.end, new))
        elif x.kind == "str" and _str_value(x) == old and _is(t[k - 1], "[") and _is(t[k - 2], "input"):
            edits.append((x.start, x.end, f"'{new}'"))
        elif x.kind == "str" and _str_value(x) == old and _is(t[k - 1], ":") and _is(t[k - 2], "price"):
            edits.append((x.start, x.end, f"'{new}'"))
    out = source
    for a, b, text in sorted(edits, reverse=True):
        out = out[:a] + text + out[b:]
    return out


def kept_settings(prior_source: Any, source: Any) -> Any:
    """⭐⭐ (S4) An edit's program with each earlier setting the writer RENAMED given its old key back (the same type, and
    the same label or the same default: one match only), so the member's value for it still applies. Never raises."""
    if not isinstance(prior_source, str) or not isinstance(source, str):
        return source
    try:
        before = _declared_inputs(Program(prior_source))
        out = source
        for _ in range(len(before)):
            after = _declared_inputs(Program(out))
            gone = [k for k in before if k not in after]
            new = [k for k in after if k not in before]
            renamed = False
            for k in gone:
                b = before[k]
                same = [n for n in new if after[n].get("type") == b.get("type")
                        and ((b.get("label") and str(after[n].get("label") or "").lower() == str(b["label"]).lower())
                             or (b.get("default") is not None and after[n].get("default") == b.get("default")))]
                if len(same) == 1:
                    out = _rename(out, same[0], k)
                    renamed = True
                    break
            if not renamed:
                break
        return out
    except Exception:  # noqa: BLE001
        return source


def lost_settings(prior_source: Any, source: Any, message: Any) -> List[Dict[str, str]]:
    """⭐⭐ (S4) The earlier settings an edit dropped or retyped while the ask does not remove them: [{key, label, why}].
    A setting the ask names with a removal word ("remove the signal line setting", "without the length") is the ask's."""
    if not isinstance(prior_source, str) or not isinstance(source, str):
        return []
    try:
        before = _declared_inputs(Program(prior_source))
        after = _declared_inputs(Program(source))
    except Exception:  # noqa: BLE001
        return []
    text = str(message or "")
    removing = bool(_REMOVE_RX.search(text))
    low = text.lower()
    out: List[Dict[str, str]] = []
    for key, spec in before.items():
        label = str(spec.get("label") or key)
        named = key.lower() in low or label.lower() in low or any(
            w in low for w in [x.lower() for x in label.split() if len(x) > 3])
        if removing and named:
            continue
        if key not in after:
            out.append({"key": key, "label": label, "why": "gone"})
        elif spec.get("type") and after[key].get("type") and _base_type(spec["type"]) != _base_type(after[key]["type"]):
            out.append({"key": key, "label": label, "why": f"now a {after[key]['type']} setting, was {spec['type']}"})
    return out


def _base_type(t: Any) -> str:
    from api.services import script_server_lane as ssl
    aliases = ssl.input_schema_doc()["aliases"]
    return aliases.get(str(t), str(t))


def lost_settings_repair(lost: List[Dict[str, str]]) -> str:
    """The one repair note for settings an edit lost."""
    named = ", ".join(f"{x['label']} (`{x['key']}`{', ' + x['why'] if x['why'] != 'gone' else ''})" for x in lost[:6])
    return (f"[js:settings-kept] the edit drops or changes settings the member already has, and the ask does not remove "
            f"them: {named}. Keep every earlier setting under its own key and type (change only what the ask changes), "
            f"so the value the member chose still applies.")
