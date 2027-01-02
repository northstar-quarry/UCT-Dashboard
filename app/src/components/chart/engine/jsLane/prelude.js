// app/src/components/chart/engine/jsLane/prelude.js
//
// ⭐⭐ THE UCT SCRIPT LANE (2026-11-29, owner ruling: "yes do it all" — the 2026-11-20 "second authority" ruling reversed).
// The JavaScript that runs INSIDE the QuickJS sandbox before a member's indicator: the `indicator()` registration, the
// per-bar `bar` object and its helpers, and the runner the host calls once with every bar. Nothing here can reach the
// host: QuickJS has no network, no DOM, no storage, no timers; the host hands bars and data in as JSON and reads
// columns back as JSON.
//
// ⛔ EVERY TA HELPER IS A FUNCTION OF THE SERIES' HISTORY, NEVER OF WHICH BARS IT WAS CALLED ON. A recursive average
// (`ema`, `rma`, `rsi`, `atr`) keeps a memo that CATCHES UP over any bar it was not asked on, so a helper called inside
// an `if` returns exactly what it would have returned called on every bar (Pine keeps such history per call site and
// gets a different number; UCT's runtime refuses that form as `runtime:conditional-history`; here it is simply right).
// ⛔ A value that cannot be computed is `null` (never 0, never carried): a window not yet full, a missing input, a
// division by zero. The host draws nothing there.
// ⭐⭐ (2026-11-30, gap #1) OTHER SYMBOLS AND HIGHER TIMEFRAMES: `bar.symbol(key, src, tf?)` and `bar.tf(code, src)`, each
// declared up front (`symbols: [...]`, `timeframes: [...]`). Their values are the FORMULA LANE'S (`scriptReads.js`):
// the host computes one read when the script first asks for it (`__uctHostRead`, captured here and removed from the
// global scope before the member's code runs) and hands back its whole column; a refusal comes back by name and stops
// the run. A run with no host reader (the builder's check) reads `null` for every one.
export const PRELUDE = String.raw`
"use strict";
var __def = null;
var __hostRead = typeof __uctHostRead === "function" ? __uctHostRead : null;
try { delete globalThis.__uctHostRead; } catch (e) { /* a host that defined it unconfigurable keeps it; it counts its calls */ }
// ⭐ (2026-12-18) NUMBERS AS THE LANGUAGE FORMATS THEM. This engine has no Intl: 'toLocaleString' ignored its options, so
// '(418559.8445).toLocaleString("en-US", { maximumFractionDigits: 2 })' read "418559.8445419643" in a table cell, and
// 'new Intl.NumberFormat(...)' stopped the script. Both write en-US here, as a browser does for these options: grouping,
// minimum / maximum fraction digits, and the percent and currency styles. Nothing else of Intl is offered.
(function () {
  function group(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  function num(o, k) { return o && typeof o[k] === "number" && o[k] >= 0 ? Math.min(20, Math.floor(o[k])) : null; }
  function format(v, o) {
    v = +v;
    if (v !== v) return "NaN";
    if (v === Infinity || v === -Infinity) return (v < 0 ? "-" : "") + "\u221e";
    var style = o && o.style, pct = style === "percent", money = style === "currency";
    if (pct) v = v * 100;
    var mn = num(o, "minimumFractionDigits"), mx = num(o, "maximumFractionDigits");
    if (mn === null) mn = money ? 2 : 0;
    if (mx === null) mx = Math.max(mn, money ? 2 : (pct ? 0 : 3));
    if (mx < mn) mx = mn;
    var s = Math.abs(v).toFixed(mx), d = mx;
    while (d > mn && s.charAt(s.length - 1) === "0") { s = s.slice(0, -1); d--; }
    if (s.charAt(s.length - 1) === ".") s = s.slice(0, -1);
    var dot = s.indexOf("."), whole = dot < 0 ? s : s.slice(0, dot), rest = dot < 0 ? "" : s.slice(dot);
    if (!o || o.useGrouping !== false) whole = group(whole);
    var out = whole + rest;
    if (money) out = (!o.currency || o.currency === "USD" ? "$" : String(o.currency) + " ") + out;
    if (pct) out += "%";
    return (v < 0 && +s !== 0 ? "-" : "") + out;
  }
  Object.defineProperty(Number.prototype, "toLocaleString", { value: function (locales, options) { return format(this, options); }, writable: true, configurable: true });
  if (typeof globalThis.Intl === "undefined") {
    var NumberFormat = function (locales, options) { if (!(this instanceof NumberFormat)) return new NumberFormat(locales, options); var held = options || null; this.format = function (v) { return format(v, held); }; };
    globalThis.Intl = { NumberFormat: NumberFormat };
  }
})();
// ⭐⭐ (2026-11-30, gap #2) A REFUSAL BY NAME: latched before it is thrown, so a script that catches the error still stops
// ('__run' throws the latched one again at its end). The host reads 'UCT-REFUSED[<guard>] <sentence>' off the message.
var __refused = null;
// a column with at least one value, every value a whole number (a count): shown without decimals
function __wholeColumn(col) {
  if (!col) return false;
  var seen = 0;
  for (var q = 0; q < col.length; q++) {
    var v = col[q];
    if (v === null || v === undefined || typeof v !== "number" || !isFinite(v)) continue;
    if (Math.floor(v) !== v) return false;
    seen++;
  }
  return seen > 0;
}
function __refuse(guard, msg) {
  if (!__refused) __refused = { guard: guard, message: msg };
  throw new Error("UCT-REFUSED[" + __refused.guard + "] " + __refused.message);
}
// a colour is '#RGB', '#RRGGBB' or '#RRGGBBAA' (AA the OPACITY: 00 clear, FF solid), normalised to upper-case '#RRGGBB[AA]'
var __HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
// ⭐⭐ (2026-12-19, gap census OUT-46) CSS COLOURS AS A BROWSER READS THEM: rgb(r, g, b) and rgba(r, g, b, a) (a from 0 to 1,
// or a percent), and the common names, are the '#RRGGBB' / '#RRGGBBAA' they mean. A Deepvue paste (every cloud is an
// rgba) and many a written program stopped the whole run on its first rgba colour.
// the 148 CSS colour names (any case: 'darkRed' is darkred), and transparent
var __NAMED = { aliceblue: "F0F8FF", antiquewhite: "FAEBD7", aqua: "00FFFF", aquamarine: "7FFFD4", azure: "F0FFFF",
  beige: "F5F5DC", bisque: "FFE4C4", black: "000000", blanchedalmond: "FFEBCD", blue: "0000FF", blueviolet: "8A2BE2",
  brown: "A52A2A", burlywood: "DEB887", cadetblue: "5F9EA0", chartreuse: "7FFF00", chocolate: "D2691E",
  coral: "FF7F50", cornflowerblue: "6495ED", cornsilk: "FFF8DC", crimson: "DC143C", cyan: "00FFFF",
  darkblue: "00008B", darkcyan: "008B8B", darkgoldenrod: "B8860B", darkgray: "A9A9A9", darkgreen: "006400",
  darkgrey: "A9A9A9", darkkhaki: "BDB76B", darkmagenta: "8B008B", darkolivegreen: "556B2F", darkorange: "FF8C00",
  darkorchid: "9932CC", darkred: "8B0000", darksalmon: "E9967A", darkseagreen: "8FBC8F", darkslateblue: "483D8B",
  darkslategray: "2F4F4F", darkslategrey: "2F4F4F", darkturquoise: "00CED1", darkviolet: "9400D3",
  deeppink: "FF1493", deepskyblue: "00BFFF", dimgray: "696969", dimgrey: "696969", dodgerblue: "1E90FF",
  firebrick: "B22222", floralwhite: "FFFAF0", forestgreen: "228B22", fuchsia: "FF00FF", gainsboro: "DCDCDC",
  ghostwhite: "F8F8FF", gold: "FFD700", goldenrod: "DAA520", gray: "808080", green: "008000", greenyellow: "ADFF2F",
  grey: "808080", honeydew: "F0FFF0", hotpink: "FF69B4", indianred: "CD5C5C", indigo: "4B0082", ivory: "FFFFF0",
  khaki: "F0E68C", lavender: "E6E6FA", lavenderblush: "FFF0F5", lawngreen: "7CFC00", lemonchiffon: "FFFACD",
  lightblue: "ADD8E6", lightcoral: "F08080", lightcyan: "E0FFFF", lightgoldenrodyellow: "FAFAD2",
  lightgray: "D3D3D3", lightgreen: "90EE90", lightgrey: "D3D3D3", lightpink: "FFB6C1", lightsalmon: "FFA07A",
  lightseagreen: "20B2AA", lightskyblue: "87CEFA", lightslategray: "778899", lightslategrey: "778899",
  lightsteelblue: "B0C4DE", lightyellow: "FFFFE0", lime: "00FF00", limegreen: "32CD32", linen: "FAF0E6",
  magenta: "FF00FF", maroon: "800000", mediumaquamarine: "66CDAA", mediumblue: "0000CD", mediumorchid: "BA55D3",
  mediumpurple: "9370DB", mediumseagreen: "3CB371", mediumslateblue: "7B68EE", mediumspringgreen: "00FA9A",
  mediumturquoise: "48D1CC", mediumvioletred: "C71585", midnightblue: "191970", mintcream: "F5FFFA",
  mistyrose: "FFE4E1", moccasin: "FFE4B5", navajowhite: "FFDEAD", navy: "000080", oldlace: "FDF5E6", olive: "808000",
  olivedrab: "6B8E23", orange: "FFA500", orangered: "FF4500", orchid: "DA70D6", palegoldenrod: "EEE8AA",
  palegreen: "98FB98", paleturquoise: "AFEEEE", palevioletred: "DB7093", papayawhip: "FFEFD5", peachpuff: "FFDAB9",
  peru: "CD853F", pink: "FFC0CB", plum: "DDA0DD", powderblue: "B0E0E6", purple: "800080", rebeccapurple: "663399",
  red: "FF0000", rosybrown: "BC8F8F", royalblue: "4169E1", saddlebrown: "8B4513", salmon: "FA8072",
  sandybrown: "F4A460", seagreen: "2E8B57", seashell: "FFF5EE", sienna: "A0522D", silver: "C0C0C0",
  skyblue: "87CEEB", slateblue: "6A5ACD", slategray: "708090", slategrey: "708090", snow: "FFFAFA",
  springgreen: "00FF7F", steelblue: "4682B4", tan: "D2B48C", teal: "008080", thistle: "D8BFD8", tomato: "FF6347",
  turquoise: "40E0D0", violet: "EE82EE", wheat: "F5DEB3", white: "FFFFFF", whitesmoke: "F5F5F5", yellow: "FFFF00",
  yellowgreen: "9ACD32", transparent: "00000000" };
var __RGB_RX = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)(%?)\s*)?\)$/i;
function __cssHex(s) {
  var low = s.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(__NAMED, low)) return "#" + __NAMED[low];
  var m = __RGB_RX.exec(s);
  if (!m) return null;
  var ch = [m[1], m[2], m[3]].map(function (x) { return Number(x); });
  if (ch.some(function (x) { return !(x >= 0 && x <= 255); })) return null;
  var hex = "#" + ch.map(function (x) { var h = Math.round(x).toString(16).toUpperCase(); return h.length < 2 ? "0" + h : h; }).join("");
  if (m[4] === undefined) return hex;
  var a = Number(m[4]) / (m[5] ? 100 : 1);
  if (!(a >= 0 && a <= 1)) return null;
  var aa = Math.round(a * 255).toString(16).toUpperCase();
  return a === 1 ? hex : hex + (aa.length < 2 ? "0" + aa : aa);
}
// (2026-12-21) a run names few colours and asks for them on every bar (a fill's rgba() built each bar): each spelling that IS
// a colour is read once. A spelling that is not one is never kept, so it refuses with its caller's name every time.
var __colourMemo = Object.create(null), __colourMemoN = 0, __packMemo = Object.create(null), __packMemoN = 0;
function __colour(c, who) {
  if (c === undefined || c === null) return null;
  if (typeof c === "string" && __colourMemo[c] !== undefined) return __colourMemo[c];
  var hex = __colourOf(c, who);
  if (typeof c === "string" && __colourMemoN < 4096) { __colourMemo[c] = hex; __colourMemoN++; }
  return hex;
}
function __colourOf(c, who) {
  var s = typeof c === "string" ? c.trim() : "";
  if (!__HEX.test(s) && __cssHex(s) !== null) s = __cssHex(s);
  if (!__HEX.test(s)) __refuse("script:colour", who + ": " + JSON.stringify(c) + " is not a colour; write '#RRGGBB', or '#RRGGBBAA' where AA is the opacity (00 clear, FF solid)");
  s = s.slice(1).toUpperCase();
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  return "#" + s;
}
// the engine's packed colour word 0xTTBBGGRR (TT = 255 - opacity), byte for byte 'runtime/colours.js::objectHexToPacked':
// a colour output's column holds THIS number, so the chart paints it and an alert reads the same number
function __pack(hex) {
  if (hex === null) return null;
  var hit = __packMemo[hex];
  if (hit !== undefined) return hit;
  var w = __packOf(hex);
  if (__packMemoN < 4096) { __packMemo[hex] = w; __packMemoN++; }
  return w;
}
function __packOf(hex) {
  var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  var tb = hex.length === 9 ? 255 - parseInt(hex.slice(7, 9), 16) : 0;
  return tb * 16777216 + b * 65536 + g * 256 + r;
}
var __BUILTIN = ["open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4"];
var __OUT_TYPES = ["line", "histogram", "marker", "value", "candles", "fill", "background", "hline", "area", "step", "barcolor", "arrow"];
// ⭐⭐ (gap #2) each declared output, checked once at indicator(): what it draws and the columns it fills
// (2026-12-11, dev set A, fix lane U: volatility_regime-005 declared "Choppy level" 61.8 and drew its guide at a
// literal 61.8, so the setting moved nothing) A LEVEL CAN BE A SETTING: an hline's price names a declared number input
// (price: "hi"), and the guide line follows that setting on the chart (the stored plot's levels read "$hi").
var __NUM_INPUTS = ["int", "float", "number"];
function __levelInput(price, inputs) {
  return typeof price === "string" && !!inputs && Object.prototype.hasOwnProperty.call(inputs, price)
    && !!inputs[price] && __NUM_INPUTS.indexOf(String(inputs[price].type)) >= 0;
}
// ⭐⭐ (2026-12-13, path 69-99 M3) AN OUTPUT DRAWN SHIFTED (Pine's 'plot(x, offset = -26)', Ichimoku's lagging span):
// 'offset: -26' draws each bar's value 26 bars back, 'offset: 'shift'' at a declared int setting's value. Where it is DRAWN,
// never what it is: the column keeps each value on the bar that computed it ('plots[].displace' / 'displaceInput'). A
// positive literal is the tree's 'x[N]': the column itself moves N bars later. (2026-12-16) What falls past the newest bar
// is drawn by the drawing layer ('ahead:' paths, '__run').
var __OFFSET_MAX = 500;
var __OFFSET_TYPES = ["line", "step", "area", "histogram", "marker"];
// (2026-12-14, set d drawing_set-D001) '-right' is that setting's value BACK: a pivot confirmed 'right' bars later is
// drawn on the pivot's own bar when 'right' is a setting ('right' alone moves it that many bars later)
function __offsetOf(v, inputs) {
  if (typeof v === "number") return isFinite(v) && Math.floor(v) === v && Math.abs(v) <= __OFFSET_MAX ? v : null;
  var k = typeof v === "string" && v.charAt(0) === "-" ? v.slice(1) : v;
  return typeof k === "string" && !!inputs && Object.prototype.hasOwnProperty.call(inputs, k) && !!inputs[k]
    && String(inputs[k].type) === "int" ? v : null;
}
// a marker's size as the chart's multiplier (Pine's five named sizes, 'pine.js' PINE_MARKER_SIZES), or a number 0.25..4
var __MARKER_SIZES = { tiny: 0.5, small: 0.8, normal: 1, large: 1.5, huge: 2 };
function __markerSize(v) {
  if (typeof v === "string") return Object.prototype.hasOwnProperty.call(__MARKER_SIZES, v) ? __MARKER_SIZES[v] : null;
  return typeof v === "number" && isFinite(v) && v >= 0.25 && v <= 4 ? v : null;
}
// (2026-12-12, plan V1) the pane an output or a drawing may name: the price chart, the indicator's own pane, or a further own pane
// (2026-12-31) "under": the foot of the price chart, on a hidden scale of its own, as volume bars stand there
// a declared setting a plot's width (a whole number from 1 to 10) or dash style (a pick of solid, dashed, dotted) may follow
function __lookInput(v, decl, what) {
  var d = typeof v === "string" && decl && Object.prototype.hasOwnProperty.call(decl, v) ? decl[v] : null;
  if (!d) return false;
  if (what === "width") return d.type === "int" && d.min >= 1 && d.max <= 10;
  return d.type === "choice" && (__choiceOptions(d) || [""]).every(function (o) { return ["solid", "dashed", "dotted"].indexOf(o) >= 0; });
}
var __PANES = ["price", "own", "own2", "own3", "own4", "under"];
var __UNDER_TYPES = ["line", "step", "area", "histogram", "hline", "fill", "marker", "value"];
function __paneOf(od, home) { return od && od.pane !== undefined ? od.pane : home; }
function __checkOutputs(outs, inputs, home) {
  var keys = Object.keys(outs);
  for (var q = 0; q < keys.length; q++) {
    var k = keys[q], od = outs[k] || {}, t = String(od.type || "line"), who = "outputs." + k;
    if (k.indexOf("__") >= 0) __refuse("script:output", who + ": an output's name may not contain '__' (UCT names its own columns with it)");
    // (2026-12-20, OUT-36) drawn only while a true/false setting is on (a line the member switches on in the settings)
    if (od.showWhen !== undefined) {
      var sw = inputs && typeof od.showWhen === "string" ? inputs[od.showWhen] : null;
      if (!sw || sw.type !== "bool") __refuse("script:output", who + ".showWhen names a true/false setting of this indicator, not " + JSON.stringify(od.showWhen));
      if (["line", "step", "histogram", "area", "marker"].indexOf(t) < 0) __refuse("script:output", who + ".showWhen is for a line, step, histogram, area or marker; this output is a " + t);
    }
    if (od.pane !== undefined && __PANES.indexOf(od.pane) < 0) __refuse("script:output", who + ".pane is one of " + __PANES.join(", ") + " (the pane it draws in), not " + JSON.stringify(od.pane));
    if (od.pane === "under" && __UNDER_TYPES.indexOf(t) < 0) __refuse("script:output", who + ": pane: 'under' stands a " + __UNDER_TYPES.join(", ") + " at the foot of the price chart; a " + t + " draws in 'price'");
    // (a plain line / histogram / marker keeps any CSS colour it was written with; a colour UCT packs must be hex)
    if (od.barColor === true || t === "fill" || t === "background" || t === "barcolor") __colour(od.color, who + ".color");
    __colour(od.colorUp, who + ".colorUp"); __colour(od.colorDown, who + ".colorDown");
    // ⭐⭐ (2026-12-15, JS capability: Pine's plotshape takes a series colour) a MARKER may be coloured bar by bar too
    if (od.barColor !== undefined && od.barColor !== false && !(od.barColor === true && (t === "line" || t === "step" || t === "histogram" || t === "marker"))) {
      __refuse("script:output", who + ": barColor: true colours a line, a step, a histogram or a marker bar by bar; this output is a " + t);
    }
    if (t === "hline" && !(typeof od.price === "number" && isFinite(od.price)) && !__levelInput(od.price, inputs)) {
      __refuse("script:output", who + ": an hline needs price: <a number>, or the name of a declared number input (price: 'level') so the line follows that setting");
    }
    // (2026-12-13, path 69-99 M3) Pine's plot offset and a plotshape at a price with a size: checked once, by name
    if (od.offset !== undefined && od.offset !== 0 && __offsetOf(od.offset, inputs) === null) {
      __refuse("script:output", who + ": offset is a whole number of bars from -" + __OFFSET_MAX + " to " + __OFFSET_MAX + " (negative draws it that many bars back), or the name of a declared int input");
    }
    if (od.offset !== undefined && od.offset !== 0 && __OFFSET_TYPES.indexOf(t) < 0) {
      __refuse("script:output", who + ": offset shifts a line, step, area, histogram or marker; this output is a " + t);
    }
    // (2027-01-01) a pane read in multiples: two growth curves 100 times apart are both lines one can read
    if (od.hollow !== undefined && (typeof od.hollow !== "boolean" || t !== "candles")) __refuse("script:output", who + ": hollow: true is for candles, whose up bars are then outlines");
    if (od.logScale !== undefined && od.logScale !== false) {
      if (od.logScale !== true || ["line", "step", "area"].indexOf(t) < 0) __refuse("script:output", who + ": logScale: true is for a line, a step or an area");
      var lp = __paneOf(od, home);
      if (lp === "price" || lp === "under") __refuse("script:output", who + ": logScale draws an own pane on a logarithmic axis; on the price chart the member picks the axis (the L button)");
    }
    // (2027-01-02) two things of different size in one pane: this one is drawn on a scale of its own
    if (od.ownScale !== undefined && od.ownScale !== false) {
      if (!(od.ownScale === true || (typeof od.ownScale === "string" && /^[A-Za-z][A-Za-z0-9_]{0,19}$/.test(od.ownScale)))) __refuse("script:output", who + ": ownScale is true, or a short name given by each output that shares the scale");
      if (["line", "step", "area", "histogram"].indexOf(t) < 0) __refuse("script:output", who + ": ownScale is for a line, a step, an area or a histogram");
      if (od.logScale === true) __refuse("script:output", who + ": logScale is the pane's own axis and ownScale leaves that axis; keep one of them");
      var op = __paneOf(od, home);
      if (op === "under") __refuse("script:output", who + ": an output under the bars already has a scale of its own; leave ownScale out");
      if (op !== "price" && !keys.some(function (k2) { var o2 = outs[k2] || {}; return __paneOf(o2, home) === op && !o2.ownScale && ["line", "step", "area", "histogram", "candles"].indexOf(String(o2.type || "line")) >= 0; })) {
        __refuse("script:output", who + ": every line of its pane has a scale of its own, so the pane's axis would be empty; leave ownScale out of the one the axis is for");
      }
    }
    if (t === "marker" && od.size !== undefined && __markerSize(od.size) === null) {
      __refuse("script:output", who + ": a marker's size is 'tiny', 'small', 'normal', 'large', 'huge' or a number from 0.25 to 4");
    }
    if (t === "fill") {
      var bt = od.between;
      if (!Array.isArray(bt) || bt.length !== 2 || bt[0] === bt[1]) __refuse("script:output", who + ": a fill needs between: [<edge>, <edge>], two different outputs or built-in series");
      for (var e = 0; e < 2; e++) {
        var edge = bt[e], eo = outs[edge];
        var ok = __BUILTIN.indexOf(edge) >= 0 || (eo && ["line", "histogram", "value", "area", "step"].indexOf(String(eo.type || "line")) >= 0 && edge !== k);
        if (!ok) __refuse("script:output", who + ": the fill edge '" + edge + "' is neither a line, histogram, area, step or value output nor one of " + __BUILTIN.join(", "));
        if (eo && eo.ownScale) __refuse("script:output", who + ": the fill edge '" + edge + "' has a scale of its own, and a fill is drawn on the pane's; leave ownScale out of both edges");
        if (eo && __paneOf(eo, home) !== __paneOf(od, home)) __refuse("script:output", who + ": the fill edge '" + edge + "' draws in the " + __paneOf(eo, home) + " pane and the fill in the " + __paneOf(od, home) + " pane; give them the same pane");
      }
    }
  }
}
function __declList(v, what) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every(function (x) { return typeof x === "string" && x.trim(); })) throw new Error("indicator()'s " + what + " must be a list of names");
  var out = [];
  for (var q = 0; q < v.length; q++) { var u = v[q].trim().toUpperCase(); if (out.indexOf(u) < 0) out.push(u); }
  return out;
}
// ⭐⭐ (2026-12-13, rank 4) A SYMBOL SETTING ({ type: 'symbol', default: 'QQQ', label: 'Benchmark' }) IS A READ: its value
// (the member's choice, else its default) joins the declared symbols, so bar.symbol(bar.input.<key>) reads it. The host
// fetched it too (scriptReads.js::scriptDocumentAt, alert_user_series.script_document_at).
function __inputSymbols(decl, vals) {
  var out = [];
  for (var k in decl || {}) {
    var d = decl[k];
    if (!d || typeof d !== "object" || d.type !== "symbol") continue;
    var v = vals && Object.prototype.hasOwnProperty.call(vals, k) ? vals[k] : d["default"];
    if (typeof v === "string" && v.trim() && !__dvReadOf(v)) out.push(v.trim());   // (a port's breadth is a data read)
  }
  return out;
}
// ⭐⭐ (2026-12-13) A CHOICE SETTING ({ type: 'choice', options: ['SMA', 'EMA', 'WMA'], default: 'EMA' }) is a list the member
// picks from (MA type, mode, style); its value is the option's text. A SOURCE SETTING ({ type: 'source', default: 'close' })
// is the series the member picks (open, high, low, close, hl2, hlc3, ohlc4, volume): its value is that series' name, read
// as bar.ta.ema(bar.input.src, 20) or bar.past(bar.input.src, 1). Checked once, by name.
var __CHOICE_MAX = 30, __CHOICE_CHARS = 40;
// ⭐⭐ (2026-12-19) a TEXT SETTING ({ type: 'text', default: 'Breakout', label: 'Caption' }): words the member types (a
// label's caption, a title), at most this many characters
var __TEXT_INPUT_MAX = 64;   // defSchema: a string setting's maxLength is 1 to 64
function __choiceOptions(d) {
  return Array.isArray(d.options) ? d.options : null;
}
// (2026-12-20, PAR-17) a setting the panel greys out unless another setting has a value:
// activeWhen: { key: 'showLine', equals: true } | { key: 'mode', notEquals: 'Off' } | { key: 'mode', in: ['A', 'B'] }
var __AW_IN_MAX = 12;
function __awValue(v) { return typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && isFinite(v)); }
function __checkActiveWhen(decl, k, aw) {
  var who = "inputs." + k + ".activeWhen";
  if (!aw || typeof aw !== "object" || Array.isArray(aw)) throw new Error(who + " is { key, equals } / { key, notEquals } / { key, in: [...] }");
  if (typeof aw.key !== "string" || !decl[aw.key] || aw.key === k) throw new Error(who + ".key names another setting of this indicator, not " + JSON.stringify(aw.key));
  var forms = ["equals", "notEquals", "in"].filter(function (f) { return Object.prototype.hasOwnProperty.call(aw, f); });
  if (forms.length !== 1) throw new Error(who + " has exactly one of equals, notEquals or in");
  if (forms[0] === "in" ? !(Array.isArray(aw["in"]) && aw["in"].length >= 1 && aw["in"].length <= __AW_IN_MAX && aw["in"].every(__awValue)) : !__awValue(aw[forms[0]])) {
    throw new Error(who + "." + forms[0] + " is " + (forms[0] === "in" ? "a list of 1 to " + __AW_IN_MAX + " values" : "a text, number or true/false"));
  }
}
function __checkInputs(decl) {
  for (var k in decl || {}) {
    var d = decl[k], who = "inputs." + k;
    if (!d || typeof d !== "object") continue;
    if (d.activeWhen !== undefined) __checkActiveWhen(decl, k, d.activeWhen);
    if (d.type === "choice") {
      var o = __choiceOptions(d);
      if (!o || o.length < 2 || o.length > __CHOICE_MAX || !o.every(function (x) { return typeof x === "string" && x.trim() && x.length <= __CHOICE_CHARS; })) {
        throw new Error(who + ": a choice setting needs options: a list of 2 to " + __CHOICE_MAX + " texts (each at most " + __CHOICE_CHARS + " characters)");
      }
      if (o.indexOf(d["default"]) < 0) throw new Error(who + ": its default must be one of its options (" + o.join(", ") + "), not " + JSON.stringify(d["default"]));
    } else if (d.type === "session") {
      __sessionSpec(d["default"], who + "'s default");
    } else if (d.type === "date") {
      if (!__isDay(d["default"])) throw new Error(who + ": a date setting's default is a calendar day spelled YYYY-MM-DD (as bar.session.day spells it), not " + JSON.stringify(d["default"]));
    } else if (d.type === "price") {
      if (d["default"] !== undefined && d["default"] !== null && !(typeof d["default"] === "number" && isFinite(d["default"]))) {
        throw new Error(who + ": a price setting's default is a number, or left out: it then has no value (null) until it is set on the chart. Not " + JSON.stringify(d["default"]));
      }
    } else if (d.type === "text") {
      if (typeof d["default"] !== "string" || d["default"].length > __TEXT_INPUT_MAX) throw new Error(who + ": a text setting's default is a text of at most " + __TEXT_INPUT_MAX + " characters");
    } else if (d.type === "source") {
      if (__BUILTIN.indexOf(d["default"]) < 0) throw new Error(who + ": a source setting's default is one of " + __BUILTIN.join(", ") + ", not " + JSON.stringify(d["default"]));
    }
  }
}
// (2026-12-13) a DATE SETTING ({ type: 'date', default: '2026-01-02', label: 'Start date' }) is a calendar day, spelled as
// bar.session.day spells it, so a script compares the two as text: bar.session.day >= bar.input.start
function __isDay(v) {
  var m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  var t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3];
}
// the member's value of a choice or source setting, held to the setting's own list (else its default)
function __inputValue(d, has, v) {
  // ⭐ (2026-12-30) A PRICE SETTING ({ type: 'price', label: 'Level' }) is a level the member places on the chart: null until then
  if (d && d.type === "price") return has && typeof v === "number" && isFinite(v) ? v : typeof d["default"] === "number" ? d["default"] : null;
  if (!has) return d["default"];
  if (d && d.type === "symbol") return __dvReadOf(v) || v;   // a port's setting holds the name of what is read
  if (d && d.type === "choice") return (__choiceOptions(d) || []).indexOf(v) >= 0 ? v : d["default"];
  if (d && d.type === "source") return __BUILTIN.indexOf(v) >= 0 ? v : d["default"];
  if (d && d.type === "session") return typeof v === "string" && __SESSION_RX.test(v.trim()) ? v.trim() : d["default"];
  if (d && d.type === "date") return __isDay(typeof v === "string" ? v.trim() : v) ? v.trim() : d["default"];
  if (d && d.type === "text") return typeof v === "string" ? v.slice(0, __TEXT_INPUT_MAX) : d["default"];
  return v;
}
// ⭐⭐ (2026-12-29) THE SAVED INDICATORS A PROGRAM USES: uses: ['Gap from average'] (read with bar.use('Gap from average')),
// or uses: { gap: 'Gap from average' } to read it by a shorter name, or { gap: { indicator: 'Gap from average', output:
// 'signal' } } for one of its outputs that is not its main one. Each is one of the member's own saved formula indicators,
// copied into this program's document when it is checked (definition_uses.resolve_for_script) and computed by the formula
// lane on this chart's bars; the host hands each as a column under 'use:<name>' beside the data reads (IN.data). On a
// check run, which is handed nothing, bar.use is null on every bar, as bar.data is.
var __USES_MAX = 8, __USE_NAME_MAX = 64, __USE_KEY = "use:";
var __uses = [];
function __usesDecl(v) {
  if (v === undefined) return [];
  var how = "indicator()'s uses names your saved indicators: uses: ['My indicator'], or uses: { fast: 'My indicator' } to read one by a shorter name";
  var out = [], seen = Object.create(null);
  function add(alias, spec) {
    var held = spec && typeof spec === "object";
    var name = typeof spec === "string" ? spec : held ? spec.indicator : null;
    var output = held && typeof spec.output === "string" && spec.output.trim() ? spec.output.trim() : null;
    var a = typeof alias === "string" ? alias.trim() : typeof name === "string" ? name.trim() : "";
    if (typeof name !== "string" || !name.trim() || !a || a.length > __USE_NAME_MAX) throw new Error(how);
    if (seen[a]) throw new Error("indicator()'s uses names '" + a + "' twice; each name is read once");
    seen[a] = true; out.push({ alias: a, name: name.trim(), output: output });
  }
  if (Array.isArray(v)) { for (var q = 0; q < v.length; q++) add(null, v[q]); }
  else if (v && typeof v === "object") { for (var k in v) add(k, v[k]); }
  else throw new Error(how);
  if (out.length > __USES_MAX) throw new Error("indicator()'s uses holds at most " + __USES_MAX + " saved indicators, not " + out.length);
  return out;
}
var __syms = [], __tfs = [];
function indicator(def) {
  if (__def) throw new Error("indicator() was called twice");
  if (!def || typeof def !== "object") throw new Error("indicator() takes one object");
  if (typeof def.compute !== "function") throw new Error("indicator() needs a compute(bar) function");
  if (!def.outputs || typeof def.outputs !== "object") throw new Error("indicator() needs outputs");
  __syms = __declList(def.symbols, "symbols"); __tfs = __declList(def.timeframes, "timeframes");
  __uses = __usesDecl(def.uses);
  __checkOutputs(def.outputs, def.inputs, def.pane === "price" ? "price" : "own");
  __checkInputs(def.inputs);
  __def = def;
  __syms = __declList(__syms.concat(__inputSymbols(def.inputs, null)), "symbols");
}
// ⭐⭐⭐ (2026-12-19, plan T1/T2: "take any indicator and see it exactly as it was") THE DEEPVUE LAYER. A Deepvue program
// (globalThis.indicator = { name, panel, params, outputs, resolve, compute }) runs here AS ITS AUTHOR WROTE IT. The port
// (script_server_lane.port_deepvue) keeps the program verbatim, renames only its first line to 'const __dvDef =', and
// puts one call in front: indicator(deepvue(function () { return __dvDef; }, HEADER)), where HEADER is __dvHeaderText's
// literal (name, pane, timeframes, symbols, inputs, outputs), so every reader of the source sees the declarations.
// At run time the program's compute(bar) is handed a Deepvue-shaped bar: bar.params (the member's settings), and
// bar.tf(alias) for each resolve() requirement as an accessor with .index, .open .. .volume and .ta.<helper> (that
// timeframe's helpers, bar.tfTa). Its 'chars' outputs (text, and a <key>_y price when location is 'absolute') are drawn
// as labels on the bar they are returned on. Everything else of its result is read as the JavaScript lane reads outputs.
var __DV_TF_CHOICES = ["1D", "1W", "1M"];
// ⛔ (2026-12-20) DEEPVUE'S TIMEFRAMES ARE CASE-SENSITIVE: 'm' is a MINUTE and 'M' a MONTH ('1m' upper-cased read as a month)
function __dvTfCode(v) {
  var s = String(v === undefined || v === null ? "" : v).trim();
  var w = { daily: "D", weekly: "W", monthly: "M" }[s.toLowerCase()];
  if (w) return w;
  var m = /^(1)?([DdWwM])$/.exec(s);
  return m ? m[2].toUpperCase() : null;
}
var __DV_TA_SRC = ["sma", "ema", "rma", "wma", "hma", "rsi", "highest", "lowest", "stdev", "percentrank"];
var __DV_TA_LEN = ["atr", "adx", "cci", "mfi"];
// a Deepvue text size in pixels as this chart's size in points (6 to 40), drawn at that size
function __dvPoints(px) {
  if (typeof px !== "number" || !isFinite(px)) return typeof px === "string" && __SIZES.indexOf(px) >= 0 ? px : undefined;
  return Math.max(6, Math.min(40, Math.round(px)));
}
function __dvSize(px) {
  if (typeof px === "string") return px;
  if (typeof px !== "number") return "small";
  return px <= 8 ? "tiny" : px <= 12 ? "small" : px <= 16 ? "normal" : px <= 22 ? "large" : "huge";
}
// Deepvue's marker shapes and locations, as this chart's
var __DV_SHAPES = { arrow_up: "arrowUp", arrow_down: "arrowDown", triangle_up: "triangleUp", triangle_down: "triangleDown",
  label_up: "labelUp", label_down: "labelDown", circle: "circle", cross: "cross", xcross: "xcross", square: "square",
  diamond: "diamond", flag: "flag" };
var __DV_LOCS = { above_bar: "above", abovebar: "above", above: "above", top: "top", below_bar: "below", belowbar: "below",
  below: "below", bottom: "bottom", absolute: "value" };
// a palette ({ key: { value, label } } or { key: '#hex' }) as key -> colour
function __dvPalette(cs) {
  var out = {};
  if (!cs || typeof cs !== "object") return out;
  Object.keys(cs).forEach(function (k) { var e = cs[k]; var v = e && typeof e === "object" ? e.value : e; if (typeof v === "string") out[k] = v; });
  return out;
}
// ⭐⭐ (2026-12-21) ANOTHER SYMBOL AT THE CHART'S TIMEFRAME, AS DEEPVUE ALIGNS IT. A requirement's gaps mode (deepvue-SKILL.md,
// "Secondary symbols and timeframes"): 'fill_forward' (the default) and 'raw' give a chart bar the latest observation at or
// before it, so a bar the other symbol has no bar for (a quiet pre-market minute) carries its last value; 'none' is exact
// timestamps only. This lane read every one as 'none': MarketSurge-style RS (a 252-bar high of stock / SPY) went blank for
// 252 bars after ONE missing SPY bar. Its helpers ('.ta') run on the same carried series. ('raw' computes them on the
// symbol's own bars in Deepvue: the carried series differs only on bars the symbol has none, where a gap read blank.)
function __dvFilled(col) {
  var out = new Array(col.length), last = null;
  for (var j = 0; j < col.length; j++) { var v = __num(col[j]); if (v !== null) last = v; out[j] = last; }
  return out;
}
// ⭐⭐ (2026-12-22) MARKET BREADTH A DEEPVUE PROGRAM NAMES AS A SYMBOL ('ADV-NYSE') IS A UCT DATA READ ('NYSE:ADV'): the
// columns bar.data reads, handed by the host ('IN.data': the id is its close, '<id>|open' and so on its other prices). The
// table is deepvueReads.json, written into the port's header ('reads'); a program that is no port has none. A session with
// no value is a gap whatever the requirement's gaps mode: never zero, never the day before's number.
var __dvReads = {}, __dvData = {}, __dvRead = [];
function __dvReadOf(v) {
  var t = typeof v === "string" ? v.trim().toUpperCase() : "";
  if (Object.prototype.hasOwnProperty.call(__dvReads, t)) return __dvReads[t];
  for (var k in __dvReads) if (__dvReads[k] === t) return t;
  return null;
}
function __dvDataCol(id, f) {
  var c = __dvData[f === "close" ? id : id + "|" + f];
  return Array.isArray(c) ? c : new Array(__n).fill(null);
}
function __dvDataAccessor(bar, id) {
  if (__declaredData.indexOf(id) < 0) throw new Error("UCT-READS-UNDECLARED: the script reads " + id + ", which this indicator was not saved with");
  if (__dvRead.indexOf(id) < 0) __dvRead.push(id);
  var s = function (src) { return __dvSymSeries(id, src === undefined ? "close" : src, false); };
  var at = function (f) { return __num(__S[s(f)][__i]); };
  var held = __dvTaOnce[id];
  if (!held || held.bar !== bar) {
    var ta = {}, cols = { time: __S.time };
    __DV_TA_SRC.concat(["smma"]).forEach(function (n) { ta[n] = function (src, len) { return bar.ta[n === "smma" ? "rma" : n](s(src), len); }; });
    __DV_TA_LEN.forEach(function (n) { ta[n] = function (len) { return n === "atr" ? bar.ta.rma(s("__tr"), len) : null; }; });
    __READ_FIELDS.forEach(function (f) { cols[f] = __dvDataCol(id, f); });
    held = __dvTaOnce[id] = { bar: bar, ta: ta, series: cols };
  }
  var close = at("close");
  return { index: close === null ? -1 : __i, open: at("open"), high: at("high"), low: at("low"), close: close, volume: null,
    time: bar.time, ta: held.ta, series: held.series };
}
function __dvSymSeries(sym, src, fill) {
  var name = "__dv:" + sym + ":" + src + (fill ? ":ff" : "");
  if (__S[name]) return name;
  var data = __dvReadOf(sym);
  var col = function (f) {
    if (data) return __dvDataCol(data, f);
    if (!fill) return __readCol(sym, "", f, 0);
    var fk = "__dv:" + sym + ":" + f + ":ffcol";
    return __S[fk] || (__S[fk] = __dvFilled(__readCol(sym, "", f, 0)));
  };
  var a;
  if (__READ_FIELDS.indexOf(src) >= 0) a = col(src);
  else {
    var hi = col("high"), lo = col("low"), cl = col("close"), op = col("open");
    a = cl.map(function (c, j) {
      var h = __num(hi[j]), l = __num(lo[j]), cc = __num(c);
      if (h === null || l === null || cc === null) return null;
      if (src === "hl2") return (h + l) / 2;
      if (src === "hlc3") return (h + l + cc) / 3;
      if (src === "hlcc4") return (h + l + 2 * cc) / 4;
      if (src === "ohlc4") { var o = __num(op[j]); return o === null ? null : (o + h + l + cc) / 4; }
      if (src === "__tr") { var pc = j > 0 ? __num(cl[j - 1]) : null; return pc === null ? h - l : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); }
      throw new Error("bar.symbol(...).ta reads open, high, low, close, volume, hl2, hlc3, hlcc4 or ohlc4, not '" + src + "'");
    });
  }
  __S[name] = a;
  return name;
}
function __dvAccessor(bar, q) {
  if (q.data) return __dvDataAccessor(bar, q.data);
  var code = q.tf, sym = q.sym;
  // ⭐⭐⭐ (2026-12-20, SEC-15 MEASURED on Deepvue: AMD, 5 minute vs daily, the ATR% cloud's seven levels backed out to its
  // SMA and ATR) ON AN INTRADAY CHART DEEPVUE'S DAILY ACCESSOR HOLDS THE DAY THE BAR IS INSIDE: the line steps at each
  // day's open and a past day carries that day's final values (12:50 on Dec 17 read the SMA 496.20, the day's final
  // 496.19; the morning's own close would have given 495.98). So a daily read here is the day the bar is inside
  // (READ_INSIDE), the forming day's so far; a Pine script's daily read stays the last finished day.
  // ⭐⭐⭐ (2026-12-21, MEASURED on Deepvue's REAL chart) A WEEKLY OR MONTHLY READ OF THE CHART'S SYMBOL is the period the bar
  // is inside too, on a daily chart and below a day: community 284 (weekly EMA 9 / 8) on the owner's AMD daily chart read
  // 482.92 / 481.63 on Mon 12-21, the week holding Monday (the last COMPLETED week gives 477.41 / 474.98), and so did its
  // AMD 5 minute chart. A monthly read
  // follows the same rule (not measured). Another symbol's weekly or monthly read stays the last completed period here.
  var res0 = __dvResolution();
  var inside = !sym && ((code === "D" && res0.isintraday === true) || ((code === "W" || code === "M") && (res0.isintraday === true || res0.isdaily === true)));
  // ⭐⭐ (2026-12-21, MEASURED on Deepvue) ANOTHER SYMBOL'S DAILY READ is the day the bar is inside too: an AMD 5 minute
  // chart's bar.symbol('spy') at '1D' read SPY's same-day close (719.14 on 12-17 10:35, 727.39 on 12-18 10:55), as AMD's
  // own daily read did.
  var insideSym = code === "D" && !!sym && __dvResolution().isintraday === true && __readsSupplied !== null;
  // another symbol at the chart's own timeframe, read as its gaps mode says (__dvSymSeries)
  var fill = !!sym && !code && q.gaps !== "none" && __readsSupplied !== null;
  var at = function (src) {
    if (fill) return __num(__S[__dvSymSeries(sym, src === undefined ? "close" : src, true)][__i]);
    if (insideSym) return __num(__readCol(sym, "D", src === undefined ? "close" : src, "now")[__i]);
    return sym ? bar.symbol(sym, src, code || undefined) : inside ? __readAt("", __tfOf(code, "bar.tf"), src, "now") : bar.tf(code, src);
  };
  // (2026-12-21) its helpers depend on the symbol and timeframe alone (and the run's one bar object): made once a run for each
  // accessor, where a program calling bar.tf('daily') on every bar made some twenty functions each time
  var taKey = (sym || "") + "|" + (code || "") + "|" + (fill ? "ff" : ""), taHit = __dvTaOnce[taKey];
  if (taHit && taHit.bar === bar && taHit.inside === inside) return __dvAccessorOn(bar, q, code, sym, inside, at, taHit.ta, fill);
  var ta = {};
  __DV_TA_SRC.forEach(function (n) { ta[n] = function (src, len) { return sym ? null : __tfTa(code, n, src === undefined ? "close" : src, len, inside); }; });
  ta.smma = ta.rma;
  __DV_TA_LEN.forEach(function (n) { ta[n] = function (len) { return sym ? null : __tfTa(code, n, len, undefined, inside); }; });
  // TA on ANOTHER symbol at the chart's timeframe (named or not): its column is a private series here, and the lane's
  // own helpers run on it (ATR on its own true range)
  var ownTf = !!code && { D: "1D", W: "1W", M: "1M" }[code] === __dvResolution().timeframe;
  if (sym && (!code || ownTf) && __readsSupplied !== null) {
    __DV_TA_SRC.concat(["smma"]).forEach(function (n) {
      ta[n] = function (src, len) { return bar.ta[n === "smma" ? "rma" : n](__dvSymSeries(sym, src === undefined ? "close" : src, fill), len); };
    });
    ta.atr = function (len) { return bar.ta.rma(__dvSymSeries(sym, "__tr", fill), len); };
  } else if (sym && code) {
    // ⭐ (2026-12-20, SEC-08 at a timeframe) another symbol at a COARSER timeframe: the helper computed on that symbol's
    // closed periods (bar.tfTa's own read, for that symbol: 'SPY|W|ema(close,10)')
    var symTa = function (name, a, b) {
      var f = __tfOf(code, "bar.symbol");
      var kind = Object.prototype.hasOwnProperty.call(__READ_HELPERS, name) ? __READ_HELPERS[name] : null;
      if (!f || !kind) return null;
      var src = kind === "src" ? (a === undefined ? "close" : a) : null, len = kind === "src" ? b : a;
      if (src !== null && __BUILTIN.indexOf(src) < 0) return null;
      if (typeof len !== "number" || Math.floor(len) !== len || len < 1 || len > __READ_HELPER_LEN_MAX) return null;
      if (__readsSupplied === null) return null;
      return __num(__readCol(sym, f, name + "(" + (src !== null ? src + "," : "") + len + ")", insideSym ? "now" : 0)[__i]);
    };
    __DV_TA_SRC.forEach(function (n) { ta[n] = function (src, len) { return symTa(n, src, len); }; });
    ta.smma = function (src, len) { return symTa("rma", src, len); };
    __DV_TA_LEN.forEach(function (n) { ta[n] = function (len) { return symTa(n, len); }; });
  }
  __dvTaOnce[taKey] = { bar: bar, inside: inside, ta: ta };
  return __dvAccessorOn(bar, q, code, sym, inside, at, ta, fill);
}
var __dvTaOnce = {};
var __dvDays = {}, __DV_DAY_COLS = ["time", "open", "high", "low", "close", "volume"];
// ⭐⭐⭐ (2026-12-22) THE DAYS AS THEY STOOD AT THIS BAR, where the host says so (the server's alert lane; the chart hands one
// array, and its walk is untouched). ⚰️ The alert lane's arrays held the finished days alone, so every bar of today had index
// -1: a rule on a by-hand ATR of daily.series drew on the chart and its alert was silent all session. days.ends is how many
// days came before each bar's own: the arrays end with the bar's own day, whose values are the day so far through this bar
// (the same ones daily.close reads), and a day is put back to its finished values once the walk is past it. No bar holds a
// later day, or a later price of its own.
function __dvDaysAt(days, acc) {
  if (!days.ends || !days.series || days.at === __i) return;
  days.at = __i;
  var was = days.own, own = days.own = acc.index, want = days.ends[__i] + (own >= 0 ? 1 : 0);
  __DV_DAY_COLS.forEach(function (f) {
    var a = days.series[f], full = days.full[f];
    if (was >= 0) a[was] = full[was];
    if (a.length > want) a.length = want;
    while (a.length < want) a.push(full[a.length]);
    if (own >= 0 && f !== "time") a[own] = acc[f];
  });
}
function __dvAccessorOn(bar, q, code, sym, inside, at, ta, fill) {
  var ownTf = !!code && { D: "1D", W: "1W", M: "1M" }[code] === __dvResolution().timeframe;
  var close = at("close");
  var acc = { index: close === null ? -1 : 0, open: at("open"), high: at("high"), low: at("low"), close: close,
    volume: at("volume"), time: bar.time, ta: ta };
  // another symbol at the chart's own timeframe, or this symbol at it: its bars ARE the chart's bars, so its raw series is its column, by the
  // chart's bar index (a coarser timeframe's column repeats each period's value: no raw series is given for it)
  // ⭐⭐ (2026-12-20, SEC-06) ON AN INTRADAY CHART THE DAILY ACCESSOR WALKS THE DAILY BARS' OWN ARRAYS, as Deepvue's does:
  // daily.series is one value per DAILY bar and daily.index the day this bar is inside (the same day its values are,
  // SEC-15), read off the daily frame the host holds (scriptReads.js READ_RAW). A check run (no reads) holds no days.
  // (2026-12-22, community 825) ANOTHER SYMBOL'S DAILY ACCESSOR WALKS THAT SYMBOL'S DAILY BARS the same way, by its own
  // rows: series was not given, so ref.series.close stopped the program. A day it did not trade has index -1.
  if (code === "D" && (inside || sym && __dvResolution().isintraday === true)) {
    // the arrays are taken once a run (a run is one context), never once a bar
    var draw = function (f) { return __readsSupplied === null ? [] : __readCol(sym || "", "D", f, "raw"); };
    var days = __dvDays[sym || ""] || (__dvDays[sym || ""] = { index: draw("index"), time: draw("time"), series: null, ends: __readEnds[sym || ""] || null, own: -1, at: -1 });
    var di = __num(days.index[__i]);
    acc.index = di === null || di < 0 || close === null ? -1 : di;
    if (acc.index >= 0 && typeof days.time[acc.index] === "number") acc.time = days.time[acc.index];
    Object.defineProperty(acc, "series", { enumerable: true, get: function () {
      if (!days.series) {
        var dcols = { time: days.time };
        __READ_FIELDS.forEach(function (f) { dcols[f] = draw(f); });
        days.full = dcols;
        days.series = dcols;
        if (days.ends) {
          days.series = {};
          for (var df in dcols) days.series[df] = [];
        }
      }
      __dvDaysAt(days, acc);
      return days.series;
    } });
    __dvDaysAt(days, acc);
  }
  var own = ownTf;
  if ((sym && (!code || own) || code && !sym && own) && __readsSupplied !== null) {
    acc.index = close === null ? -1 : __i;
    var cols = null;
    Object.defineProperty(acc, "series", { enumerable: true, get: function () {
      if (cols) return cols;
      cols = { time: __S.time };
      __READ_FIELDS.forEach(function (f) { cols[f] = __readCol(sym || "", code || "", f, 0); });
      return cols;
    } });
  }
  return acc;
}
// Deepvue's resolution booleans (isintraday, isdaily, isweekly, ismonthly, isdwm), read off the chart's bar spacing: the
// smallest gap between the first bars (a weekend or a holiday only widens a gap)
// ES2022 forms a program may use that this engine's JavaScript predates (at, findLast, hasOwn): added only where missing
(function () {
  var at = function (n) { var k = Math.trunc(n) || 0; if (k < 0) k += this.length; return k < 0 || k >= this.length ? undefined : this[k]; };
  if (!Array.prototype.at) Object.defineProperty(Array.prototype, "at", { value: at, writable: true, configurable: true });
  if (!String.prototype.at) Object.defineProperty(String.prototype, "at", { value: at, writable: true, configurable: true });
  if (!Array.prototype.findLast) Object.defineProperty(Array.prototype, "findLast", { value: function (f, t) { for (var j = this.length - 1; j >= 0; j--) if (f.call(t, this[j], j, this)) return this[j]; return undefined; }, writable: true, configurable: true });
  if (!Array.prototype.findLastIndex) Object.defineProperty(Array.prototype, "findLastIndex", { value: function (f, t) { for (var j = this.length - 1; j >= 0; j--) if (f.call(t, this[j], j, this)) return j; return -1; }, writable: true, configurable: true });
  if (!Object.hasOwn) Object.defineProperty(Object, "hasOwn", { value: function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); }, writable: true, configurable: true });
})();
// Deepvue's bar.series: the chart's own price arrays, by bar index (a program reads up to bar.index, as Deepvue's does)
var __dvSeriesOf = null, __dvSeriesKey = null;
function __dvSeries() {
  if (__dvSeriesKey !== __S.close) {
    __dvSeriesKey = __S.close;
    // Deepvue's fourth price source, as a series its TA helpers read by name ('hlcc4')
    __S.hlcc4 = (__S.close || []).map(function (c, j) { var h = __num(__S.high[j]), l = __num(__S.low[j]), cc = __num(c); return h === null || l === null || cc === null ? null : (h + l + 2 * cc) / 4; });
    __dvSeriesOf = { open: __S.open, high: __S.high, low: __S.low, close: __S.close, volume: __S.volume, time: __S.time,
      hl2: __S.hl2, hlc3: __S.hlc3, ohlc4: __S.ohlc4 };
  }
  return __dvSeriesOf;
}
var __dvResOf = null, __dvResKey = null;
function __dvResolution() {
  // (2026-12-21) once per run: it was read on every bar (a 40-bar scan and a new object each time)
  if (__dvResKey === __S.time && __dvResOf) return __dvResOf;
  __dvResKey = __S.time;
  __dvResOf = __dvResolutionOf();
  return __dvResOf;
}
function __dvResolutionOf() {
  var t = __S.time || [], gap = Infinity;
  for (var j = 1; j < Math.min(t.length, 40); j++) { var d = t[j] - t[j - 1]; if (d > 0 && d < gap) gap = d; }
  var day = 86400000;
  var r = { isintraday: gap < day * 0.9, isdaily: gap >= day * 0.9 && gap < day * 3, isweekly: gap >= day * 3 && gap < day * 20, ismonthly: gap >= day * 20 && gap !== Infinity };
  r.isdwm = r.isdaily || r.isweekly || r.ismonthly;
  // bar.interval and bar.timeframe as Deepvue spells them: 5 and '5m', 1 and '1D', 1 and '1W', 1 and '1M'
  if (r.isintraday) { var mins = Math.max(1, Math.round(gap / 60000)); r.minutes = mins; r.interval = mins % 60 === 0 && mins >= 60 ? mins / 60 : mins; r.timeframe = r.interval + (mins % 60 === 0 && mins >= 60 ? "H" : "m"); }
  else { r.interval = 1; r.timeframe = r.isweekly ? "1W" : r.ismonthly ? "1M" : "1D"; }
  return r;
}
// Deepvue's session reads: sessionAt(index) is 'pre', 'regular' or 'post' by the New York minute (a daily or longer bar is
// 'regular'); timepart(time) the UTC calendar parts of a time
function __dvSessionOf(j) {
  var s = __sessionAt ? __sessionAt(j) : null;
  if (!s) return undefined;
  if (s.minute === null || s.minute === undefined) return "regular";
  return s.minute < 570 ? "pre" : s.minute < 960 ? "regular" : "post";
}
// (2026-12-21, rig P5712) bar j is its regular session's LAST bar: a regular bar of an intraday chart whose span [minute,
// minute + the bar's length) reaches the 16:00 close (the 15:55 bar of a 5-minute chart, 15:45 of a 15-minute one, 15:00 of an
// hourly one stamped on the clock hour, 15:30 of one stamped from the open). Read off the clock, never off the bar after it,
// which a live chart does not have yet. (2026-12-22) The close is the exchange's: 13:00 on a half day (the day after
// Thanksgiving, 24 December, 3 July), by the calendar __parts.closeMinute keeps, so a half day's 12:55 bar is its last
function __sessionEnds(j) {
  var s = __sessionAt ? __sessionAt(j) : null;
  if (!__tradeRegular(s) || s.minute === null || s.minute === undefined) return false;
  var res = __dvResolution();
  return !!res.isintraday && s.minute + res.minutes >= __parts.closeMinute(s.day);
}
// (2026-12-22) a bar bar.trade's flat: 'session' trades on: a regular bar before its day's close, 13:00 on a half day. The
// 13:00 to 16:00 bars of a half day stay bar.session.regular (the clock's read, which scripts already use); a session
// trade is closed before them and takes no entry on them
function __tradeRegular(s) {
  return !!s && !!s.regular && (s.minute === null || s.minute === undefined || s.minute < __parts.closeMinute(s.day));
}
// a time as its exchange's (New York) wall clock, in a Date read with getUTC*: a bar a day or longer is stamped at UTC
// midnight of its trading date, so its date IS that date
function __dvLocal(t) {
  return new Date(__dvResolution().isintraday ? t + (__usDst(t) ? -4 : -5) * 3600000 : t);
}
// a date's ISO week (read with getUTC*): the week holding its Thursday, counted from the week holding January 4
function __dvIsoWeek(d) {
  var th = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  th.setUTCDate(th.getUTCDate() + 3 - (th.getUTCDay() + 6) % 7);
  var y0 = new Date(Date.UTC(th.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((th - y0) / 86400000 - 3 + (y0.getUTCDay() + 6) % 7) / 7);
}
function __dvTimepart(t) {
  if (t === undefined) t = __S.time ? __S.time[__i] : undefined;
  if (typeof t !== "number" || !isFinite(t)) return null;
  var d = __dvLocal(t), week = __dvIsoWeek(d);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, dayofmonth: d.getUTCDate(), hour: d.getUTCHours(),
    minute: d.getUTCMinutes(), second: d.getUTCSeconds(), dayofweek: d.getUTCDay() + 1, weekofyear: week };
}
// bar.timeFor(period): the opening stamp of the period holding this bar ('1D', '1W', '1M', '3M', '12M', or minutes such
// as '60m' / '1H'), a day or longer at UTC midnight of its first date, as this chart stamps daily bars
function __dvTimeFor(period, t) {
  if (t === undefined) t = __S.time ? __S.time[__i] : undefined;
  if (typeof t !== "number" || !isFinite(t)) return null;
  var m = /^(\d*)\s*([smhHDWM])$/.exec(String(period || "").trim());
  if (!m) throw new Error("bar.timeFor(" + JSON.stringify(period) + "): a period such as '1D', '1W', '1M' or '60m'");
  var n = m[1] === "" ? 1 : +m[1], u = m[2], d = __dvLocal(t), y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = Date.UTC(y, mo, d.getUTCDate());
  if (u === "D") return day;
  if (u === "W") return day - ((d.getUTCDay() + 6) % 7) * 86400000;
  if (u === "M") { var k = y * 12 + mo; k -= k % n; return Date.UTC(Math.floor(k / 12), k % 12, 1); }
  var mins = u === "s" ? n / 60 : u === "m" ? n : n * 60, local = d.getUTCHours() * 60 + d.getUTCMinutes();
  var start = Math.floor(local / mins) * mins;
  return t - (local - start) * 60000 - d.getUTCSeconds() * 1000;
}
// one Deepvue table drawn with the lane's bar.table: cells [row, column, text, style] into rows of cells. ⭐ (2026-12-22, read
// off Deepvue's 22, 134 and 524) a cell that names no alignment is centred, as Deepvue centres it
var __DV_POS = { top_left: 1, top_center: 1, top_right: 1, middle_left: 1, middle_center: 1, middle_right: 1, bottom_left: 1, bottom_center: 1, bottom_right: 1 };
function __dvTable(bar, id, position, cells, o) {
  o = o || {};
  var grid = [], size = __dvPoints(o.textSize);
  cells.forEach(function (q) {
    var rw = q[0], c = q[1], st = q[3] || {};
    if (!(rw >= 0 && c >= 0 && rw < 200 && c < 50)) return;
    while (grid.length <= rw) grid.push([]);
    while (grid[rw].length <= c) grid[rw].push(null);
    grid[rw][c] = { text: q[2] === null || q[2] === undefined ? "" : String(q[2]), color: st.textColor || o.textColor, bg: st.bgColor, size: size,
      align: st.textAlign === "left" || st.textAlign === "right" || st.textAlign === "center" ? st.textAlign : "center",
      bold: st.bold === true ? true : undefined };
  });
  return bar.table(id, __DV_POS[position] ? position : null, grid, { bg: o.bgColor, border: o.borderColor,
    borderWidth: typeof o.borderWidth === "number" ? Math.max(0, Math.min(10, o.borderWidth)) : undefined,
    frame: o.frameColor, frameWidth: typeof o.frameWidth === "number" ? Math.max(0, Math.min(10, o.frameWidth)) : undefined });
}
// (2026-12-22) the definition the deepvue facade made, so a marker size in pixels is read from it and no other
var __dvMade = null;
function deepvue(dvOf, h) {
  if (!h || typeof h !== "object") throw new Error("deepvue() takes the program and its declarations");
  if (h.reads) __dvReads = h.reads;
  var dv = null, listedData = h.data;
  var program = function () {
    if (dv) return dv;
    dv = typeof dvOf === "function" ? dvOf() : dvOf;
    if (!dv || typeof dv.compute !== "function") throw new Error("the Deepvue program has no compute(bar)");
    return dv;
  };
  // the settings and outputs, read off the program by the same reading that wrote the declarations
  if (!h.outputs) {
    var full = __dvHeaderOf(program()).header;
    if (typeof h.name === "string") full.name = h.name;
    if (typeof h.pane === "string") full.pane = h.pane;
    h = full;
  }
  var chars = h.chars || {}, reqs = h.reqs || {}, consts = h.consts || {}, values = h.choiceValues || {}, tables = h.tables || {},
    markers = h.markers || {}, palettes = h.palettes || {}, fillPairs = h.fillPairs || {}, columnsOf = h.columns || {},
    drawOuts = h.drawOuts || {}, bands = h.bands || {};
  var hist = {}, since = {}, taView = null;
  // ⭐⭐ Deepvue's drawings have no id: each call draws, on the bar it is made on, and they accumulate. Each gets its own
  // id (its bar and its place among that bar's calls); at the chart's cap the OLDEST of them gives way, as TradingView's
  // do, where the lane would refuse the whole run
  var drawAt = -1, drawN = 0;
  // a UTC day's calendar parts, kept for the last two days asked (this bar's and the bar before's)
  var calA = null, calB = null;
  var paramsFor = null, paramsOf = null;
  var NO_PALETTE = {};
  // a colour as a palette key or as itself
  var colourIn = function (pv, c) { return typeof c !== "string" ? null : (Object.prototype.hasOwnProperty.call(pv, c) ? pv[c] : c); };
  // (2026-12-21) what is the same on every bar of a run, made once
  var cur = { bar: null, live: null, tf0: null, sym0: null, tables: null };   // the bar being computed, for 'once'
  var accessorFor = function (name, alias, src, args, base) {
    if (src === undefined && typeof alias === "string" && Object.prototype.hasOwnProperty.call(cur.live, alias)) return __dvAccessor(cur.bar, cur.live[alias]);
    if (src === undefined && typeof alias === "string" && Object.prototype.hasOwnProperty.call(reqs, alias)) throw new Error("bar." + name + "(" + JSON.stringify(alias) + "): not a requirement under these settings");
    return base.apply(cur.bar, args);
  };
  var once = {
    tf: function (alias, src) { return accessorFor("tf", alias, src, arguments, cur.tf0); },
    symbol: function (alias, src) { return accessorFor("symbol", alias, src, arguments, cur.sym0); },
    error: function (msg) {
      cur.bar.table("dv:error", "top_center", [[{ text: String(msg === undefined ? "" : msg).slice(0, 200), color: "#F23645" }]]);
      return undefined;
    },
    table: function (id, position, cols, rows, o) {
      o = o || {};
      var t = { id: String(id), position: position, opts: o, cells: [] };
      cur.tables.push(t);
      var b = { cell: function (c, rw, text, st) { t.cells.push([Math.floor(rw), Math.floor(c), text, st || {}]); return b; } };
      return b;
    },
    sessionAt: function (j) { return __dvSessionOf(j === undefined ? __i : Math.floor(j)); },
    // (2026-12-22) made for each run ('midOf'), never kept between two: it names the symbol the run is for, bar.ticker's own
    // spelling, and null (never '') where the host names none. No host hands a run the company's name or its exchange.
    symbolInfoOf: function (ticker) {
      return { symbol: ticker || null, ticker: ticker || null, name: null, exchange: null, type: "stock", currency: "USD", timezone: "America/New_York",
        mintick: 0.01, session: "0930-1600", sessionHours: { regular: "0930-1600", preMarket: "0400-0930", postMarket: "1600-2000" } };
    },
    createNewSessionCheck: function () {
      return function (ms) {
        if (typeof ms !== "number" || !isFinite(ms)) return false;
        if (!__dvResolution().isintraday) return true;
        var ld = __dvLocal(ms), wd = ld.getUTCDay();
        return wd >= 1 && wd <= 5 && ld.getUTCHours() * 60 + ld.getUTCMinutes() === 570 && ld.getUTCSeconds() === 0;
      };
    }
  };
  var needsDefine = {};
  var accessorOn = function (o, k) {
    for (var q = o; q; q = Object.getPrototypeOf(q)) {
      var d = Object.getOwnPropertyDescriptor(q, k);
      if (d) return !!(d.get || d.set) || d.writable === false;
    }
    return false;
  };
  // ⭐ (2026-12-21) THE BAR A DEEPVUE PROGRAM IS HANDED, in three layers: the lane's one bar object (its readers are
  // getters on the bar being computed); a view made once a run holding what every bar shares (helpers, the chart's
  // resolution, the series, the bar count) and, as readers, what each bar computes only when the program asks (its UTC
  // calendar, its session, hlcc4 and a price source); and this bar's own object (its settings, its barstate). A program
  // paid ~45 property writes and a calendar and session per bar whether it read them or not: a third of a minimal
  // program's time (18,747 5m bars: 634 ms, of which the bar's own fields 200, its session 181, its calendar 115).
  // A reader answers for the bar being computed, as the lane's own readers (bar.close, bar.index) always have; a program
  // may still assign any of these names (its own property, on that bar).
  var mid = null, midBar = null, midKey = null, now = { i: -1, cal: undefined, ses: undefined, hl: undefined, src: undefined };
  var nowOf = function () {
    if (now.i !== __i) { now.i = __i; now.cal = undefined; now.ses = undefined; now.hl = undefined; now.src = undefined; }
    return now;
  };
  var calNow = function () {
    var n = nowOf();
    if (n.cal !== undefined) return n.cal;
    var tt = __S.time ? __S.time[__i] : null;
    if (typeof tt !== "number" || !isFinite(tt)) return (n.cal = null);
    // a UTC day's calendar is read once (an intraday day's bars share it), the clock by arithmetic
    var pt = __i > 0 ? __S.time[__i - 1] : null;
    var cd = calOf(tt), pc = typeof pt === "number" && isFinite(pt) ? calOf(pt) : null, ms = ((tt % 86400000) + 86400000) % 86400000;
    return (n.cal = { year: cd.year, month: cd.month, dayofmonth: cd.dayofmonth, weekofyear: cd.weekofyear,
      hour: Math.floor(ms / 3600000), minute: Math.floor(ms / 60000) % 60, second: Math.floor(ms / 1000) % 60, dayOfWeek: cd.dayOfWeek,
      isNewDay: !pc || pc.day !== cd.day,
      isNewMonth: !pc || pc.year !== cd.year || pc.month !== cd.month,
      isNewWeek: !pc || (pc.wyear * 60 + pc.weekofyear) !== (cd.wyear * 60 + cd.weekofyear) });
  };
  var CAL_NAMES = ["year", "month", "dayofmonth", "weekofyear", "hour", "minute", "second", "dayOfWeek", "isNewDay", "isNewMonth", "isNewWeek"];
  var sessionNow = function () {
    var n = nowOf();
    if (n.ses !== undefined) return n.ses;
    var ses = midBar.session, sv = {};
    if (ses && typeof ses === "object") for (var sk in ses) sv[sk] = ses[sk];
    var at = __dvSessionOf(__i);
    sv.ismarket = at === "regular"; sv.ispremarket = at === "pre"; sv.ispostmarket = at === "post";
    return (n.ses = sv);
  };
  // hlcc4 is (high + low + 2 close) / 4; bar.source is the src setting's value on this bar (close without one)
  var hlNow = function () { var n = nowOf(); return n.hl !== undefined ? n.hl : (n.hl = __at("hlcc4", __i)); };
  var srcNow = function () {
    var n = nowOf();
    if (n.src !== undefined) return n.src;
    var sn = paramsOf && typeof paramsOf.src === "string" ? paramsOf.src : "close";
    return (n.src = sn === "hlcc4" ? hlNow() : __num(__at(sn, __i)));
  };
  var midOf = function (bar, res) {
    if (mid && midBar === bar && midKey === __S.close) return mid;
    midBar = bar; midKey = __S.close; mid = Object.create(bar); now.i = -1;
    var put = function (k, v) { Object.defineProperty(mid, k, { value: v, writable: true, enumerable: true, configurable: true }); };
    // a reader's first read on a bar settles its value there as a plain field: a program that reads bar.year inside a loop
    // over its history (Deepvue #410, every bar) paid a getter call per step, and a bar a program keeps reads its own values
    var reader = function (k, read) {
      Object.defineProperty(mid, k, { enumerable: true, configurable: true,
        get: function () {
          var v = read();
          if (this !== mid) Object.defineProperty(this, k, { value: v, writable: true, enumerable: true, configurable: true });
          return v;
        },
        set: function (v) { Object.defineProperty(this, k, { value: v, writable: true, enumerable: true, configurable: true }); } });
    };
    put("prev", prevOf); put("ta", taOf(bar));
    put("sessionAt", once.sessionAt); put("timepart", __dvTimepart);
    var count = __S.close ? __S.close.length : 0;
    // (2026-12-29) the count and the last bar's index say where the chart ends, as 'bar.count' does ('__run')
    var endOf = function (k, v) {
      Object.defineProperty(mid, k, { enumerable: true, configurable: true,
        get: function () { __liveRead = true; return __settledRun ? v + __SETTLED_AHEAD : v; },
        set: function (x) { Object.defineProperty(this, k, { value: x, writable: true, enumerable: true, configurable: true }); } });
    };
    endOf("barCount", count); endOf("lastBarIndex", count - 1);
    put("symbolInfo", once.symbolInfoOf(bar.ticker));
    // createNewSessionCheck(): a test of a time for the exact start of a regular session (09:30 New York; every bar of a
    // daily or longer chart starts one)
    put("createNewSessionCheck", once.createNewSessionCheck);
    put("timeFor", __dvTimeFor);
    put("isintraday", res.isintraday); put("isdaily", res.isdaily); put("isweekly", res.isweekly); put("ismonthly", res.ismonthly); put("isdwm", res.isdwm);
    var dw = drawingsOf(bar);
    put("label", dw.label); put("line", dw.line); put("box", dw.box);
    put("tf", once.tf);
    // bar.symbol(alias) is the same accessor as bar.tf(alias) in Deepvue
    put("symbol", once.symbol);
    put("series", __dvSeries());
    put("interval", res.interval); put("timeframe", res.timeframe);
    // bar.error(message): the program says why it draws nothing here; the member reads it on the chart
    put("error", once.error);
    // Deepvue's table builder: bar.table(id, position, columns, rows, opts).cell(column, row, text, style), drawn after
    // compute returns; reusing an id replaces its cells
    put("table", once.table);
    // Deepvue's calendar getters on bar are UTC (timepart is the exchange's clock), and isNewDay / Week / Month are UTC
    // boundaries from the bar before; with no time on the bar, the lane's own reader answers
    CAL_NAMES.forEach(function (k) { reader(k, function () { var c = calNow(); return c ? c[k] : midBar[k]; }); });
    reader("session", sessionNow);
    reader("hlcc4", hlNow);
    reader("source", srcNow);
    return mid;
  };
  var calOf = function (t) {
    var day = Math.floor(t / 86400000);
    if (calA && calA.day === day) return calA;
    if (calB && calB.day === day) return calB;
    var ud = new Date(day * 86400000);
    var c = { day: day, year: ud.getUTCFullYear(), month: ud.getUTCMonth() + 1, dayofmonth: ud.getUTCDate(), dayOfWeek: ud.getUTCDay(),
      weekofyear: __dvIsoWeek(ud), wyear: ud.getUTCFullYear() };
    calB = calA; calA = c;
    return c;
  };
  var dvId = function (kind) {
    if (drawAt !== __i) { drawAt = __i; drawN = 0; }
    // (2026-12-22) the oldest of its kind gives way in the lane itself ('__oadd'); a table never competes with the labels
    return "dv:" + kind + ":" + __i + ":" + (drawN++);
  };
  var __lib0 = null;
  // (2026-12-22, Deepvue 73, whose labels name no size: 7 px capitals in an 18 px body) a label with no size is 10 px
  // ⭐ (2026-12-22, read off Deepvue's own charts: 768 down, 73 right, 76 upper_right, 754 up and left) DEEPVUE'S WORD NAMES
  // THE SIDE THE BODY IS ON ("down": below the point, its pointer up). Pine's, and so this chart's, names the way the
  // pointer faces ("down": above the point). Passed through, every label stood on the wrong side of its point. The other
  // three corners follow the same rule. A DECLARED label output (outputs: { x: { type: "label", style } }) keeps its
  // word: no Deepvue picture shows which convention that one has.
  var BODY_SIDE = { up: "down", down: "up", left: "right", right: "left", upper_right: "lower_left", lower_left: "upper_right",
    upper_left: "lower_right", lower_right: "upper_left" };
  var styleOf = function (st, declared) {
    var k = typeof st === "string" ? st.replace(/^label_/, "") : null;
    if (!k || !Object.prototype.hasOwnProperty.call(__LABEL_STYLES, k)) return st === undefined ? undefined : "none";
    return declared === true ? k : (BODY_SIDE[k] || k);
  };
  var dashOf = function (d, st) {
    if (typeof st === "string" && __LINE_STYLES.indexOf(st) >= 0) return st;
    return Array.isArray(d) && typeof d[0] === "number" && d[0] > 0 ? (d[0] <= 2 ? "dotted" : "dashed") : undefined;
  };
  // (2026-12-21) built once a run: its functions draw on the current bar (__lib0), set each bar
  var dwOnce = null;
  var drawingsOf = function (bar) {
    __lib0 = bar;
    if (dwOnce) return dwOnce;
    return (dwOnce = {
      label: function (x, y, text, o) {
        o = o || {};
        return __lib0.label(dvId("label"), x, y, text, { style: styleOf(o.labelStyle !== undefined ? o.labelStyle : o.style, o.__declared),
          color: o.color, textColor: o.textColor, size: __dvPoints(o.size) || 10, bold: o.bold === true ? true : undefined,
          align: o.textAlign === "left" || o.textAlign === "right" || o.textAlign === "center" ? o.textAlign : undefined,
          tooltip: typeof o.tooltip === "string" ? o.tooltip : undefined,
          offsetX: typeof o.offsetX === "number" ? Math.max(-200, Math.min(200, o.offsetX)) : undefined,
          offsetY: typeof o.offsetY === "number" ? Math.max(-200, Math.min(200, o.offsetY)) : undefined });
      },
      line: function (x1, y1, x2, y2, o) {
        o = o || {};
        return __lib0.line(dvId("line"), x1, y1, x2, y2, { color: o.color, width: o.width, style: dashOf(o.dash, o.style), extend: o.extend });
      },
      box: function (l, t, r, b, o) {
        o = o || {};
        var right = r === -1 ? l : r;
        // a border width of 0 is no border (drawn in the fill's own colour); wider than the chart draws is its widest
        var bw = typeof o.borderWidth === "number" ? o.borderWidth : undefined, none = bw !== undefined && bw < 1;
        return __lib0.box(dvId("box"), l, t, right, b, { border: none ? (o.fillColor || o.borderColor) : o.borderColor, bg: o.fillColor,
          width: none ? undefined : (bw === undefined ? undefined : Math.min(10, Math.round(bw))),
          style: dashOf(null, o.borderStyle), extend: r === -1 ? "right" : undefined });
      }
    });
  };
  // Deepvue's bar.prev(key, n): a built-in price, a bar.set series, or one of its own RETURNED values, n bars back
  var prevOf = function (key, back) {
    var n = Math.floor(back === undefined ? 1 : back);
    if (!(n >= 0) || !isFinite(n)) throw new Error("bar.prev(" + JSON.stringify(key) + ", " + JSON.stringify(back) + "): bars back is a whole number, 0 or more");
    if (Object.prototype.hasOwnProperty.call(hist, key)) { var a = hist[key], j = __i - n; return j >= 0 && j < a.length ? __num(a[j]) : null; }
    if (__BUILTIN.indexOf(key) >= 0 || __S[key]) return __at(key, __i - n);
    return null;
  };
  // Deepvue's helpers where their forms differ from the lane's: barssince / valuewhen of a true-or-false value (by id),
  // and a pivot with its source first (pivothigh(src, left, right))
  var taOf = function (bar) {
    if (taView) return taView;
    var base = bar.ta;
    taView = Object.create(base);
    taView.barssince = function (cond, id) {
      if (typeof cond !== "boolean" && cond !== null) return base.barssince.apply(base, arguments);
      var key = id === undefined ? "#" + (__xn++) : "id:" + String(id), st = since[key] || (since[key] = { at: null });
      if (cond === true) st.at = __i;
      return st.at === null ? null : __i - st.at;
    };
    taView.valuewhen = function (cond, src, n, id) {
      if (typeof cond !== "boolean" && cond !== null) return base.valuewhen.apply(base, arguments);
      var key = (id === undefined ? "#" + (__xn++) : "id:" + String(id)) + ":vw", st = since[key] || (since[key] = { vals: [] });
      var v = typeof src === "number" ? src : (typeof src === "string" ? __at(src, __i) : null);
      if (cond === true) { st.vals.unshift(v); if (st.vals.length > 64) st.vals.pop(); }
      var k = Math.floor(n || 0);
      return k < st.vals.length ? __num(st.vals[k]) : null;
    };
    taView.smma = function (src, len) { return base.rma(src, len); };
    // max(src) / min(src): the extreme since the first bar
    ["max", "min"].forEach(function (nm) {
      taView[nm] = function (src) {
        var key = (typeof src === "string" ? "s:" + src : "#" + (__xn++)) + ":" + nm, st = since[key] || (since[key] = { at: -1, v: null });
        if (st.at === __i) return st.v;
        var v = typeof src === "number" ? src : (typeof src === "string" ? __at(src, __i) : null);
        st.at = __i;
        if (typeof v === "number" && isFinite(v)) st.v = st.v === null ? v : (nm === "max" ? Math.max(st.v, v) : Math.min(st.v, v));
        return st.v;
      };
    });
    ["pivothigh", "pivotlow"].forEach(function (nm) {
      taView[nm] = function (a, b, c) {
        if (typeof a === "string") return base[nm](b, c === undefined ? b : c, a);
        return base[nm].apply(base, arguments);
      };
    });
    return taView;
  };
  // the requirements under THESE settings: resolve(params) again when a setting changes (a 'Weekly' pick reads weeks)
  var liveKey = null, liveVal = reqs;
  var sameParams = function (a, b) {
    var k;
    for (k in a) if (a[k] !== b[k]) return false;
    for (k in b) if (!(k in a)) return false;
    return true;
  };
  var liveReqs = function (p) {
    var dvp = program();
    if (typeof dvp.resolve !== "function") return reqs;
    // (2026-12-21) the settings are the same on every bar of a run: compared value by value, never serialised per bar
    if (liveKey && (liveKey === p || sameParams(liveKey, p))) return liveVal;
    liveKey = p;
    var got = null;
    try { got = __dvReqsOf(dvp.resolve(p)); } catch (e) { got = null; }
    liveVal = got ? got.reqs : reqs;
    return liveVal;
  };
  // ⭐ (2026-12-22, the 5 minute scorecard: this wrapper was 15 to 36% of the slowest programs) WHAT EACH BAR HAS TO DO IS LISTED
  // ONCE A RUN: which outputs need their value rewritten (a marker, a bar colour, a colour of its own per bar), with their
  // names and palettes, where every bar walked every output and built every '<key>_color' name.
  var plan = null;
  // what a bar's barstate says depends only on its being the first and the last, so a run has at most four of them
  var states = {};
  var stateOf = function (first, last) {
    var k = (first ? 1 : 0) + (last ? 2 : 0);
    if (states[k]) return states[k];
    var s = { isfirst: first, islast: last, isconfirmed: !last, isnew: true, isrealtime: last, ishistory: !last, islastconfirmedhistory: false };
    // (2026-12-29) on the chart's last bar these four say so: a program that reads one there has read where the chart ends
    // ('__liveRead'; on every other bar they read the same whether or not a newer bar has arrived)
    if (last) ["islast", "isconfirmed", "isrealtime", "ishistory"].forEach(function (name) {
      var v = s[name];
      Object.defineProperty(s, name, { enumerable: true, configurable: true, get: function () { __liveRead = true; return v; },
        set: function (x) { Object.defineProperty(s, name, { value: x, writable: true, enumerable: true, configurable: true }); } });
    });
    return (states[k] = s);
  };
  var planOf = function () {
    var p = { outs: [], backs: [], fills: [], bands: [], columns: [], draws: [], tables: [], chars: [] }, k, od;
    for (k in def.outputs) {
      od = def.outputs[k];
      if (od.type === "marker" || od.type === "barcolor" || od.barColor) p.outs.push({ k: k, ck: k + "_color", type: od.type, barColor: !!od.barColor,
        pv: palettes[k] || NO_PALETTE, absolute: !!(markers[k] && markers[k].absolute) });
      if (od.type === "background") p.backs.push({ k: k, ck: k + "_color" });
    }
    for (k in fillPairs) p.fills.push({ k: k, f: fillPairs[k] });
    for (k in bands) p.bands.push({ up: k + "Upper", lo: k + "Lower", b: bands[k] });
    for (k in columnsOf) p.columns.push({ k: k, ck: k + "_color", c: columnsOf[k] });
    for (k in drawOuts) p.draws.push(k);
    for (k in tables) p.tables.push(k);
    for (k in chars) p.chars.push(k);
    return p;
  };
  var def = { name: h.name, pane: h.pane, inputs: h.inputs || {}, outputs: h.outputs,
    compute: function (bar) {
      if (!plan) plan = planOf();
      // (2026-12-21) the settings are one object for the whole run: resolved once, and each bar has its own copy of them (a
      // program that writes to bar.params changes only that bar's, as before)
      if (paramsFor !== bar.input) {
        var q = {}, k;
        for (k in consts) q[k] = consts[k];
        for (k in def.inputs) {
          var v = bar.input[k];
          q[k] = values[k] && Object.prototype.hasOwnProperty.call(values[k], v) ? values[k][v] : v;
        }
        paramsFor = bar.input; paramsOf = q;
      }
      var p = Object.assign({}, paramsOf);
      var tf0 = bar.tf;
      var res = __dvResolution();
      // (2026-12-21) what is the same on every bar of a run sits once on a view between the bar and this bar's (midOf); this
      // bar's own fields are only its settings, its barstate and a source read from one of its own series
      var mid = midOf(bar, res), vb = Object.create(mid), own = { params: p }, at;
      var srcName = typeof p.src === "string" ? p.src : "close";
      if (srcName !== "hlcc4" && __BUILTIN.indexOf(srcName) < 0) own.source = __num(__at(srcName, __i));
      drawingsOf(bar);
      cur.live = liveReqs(paramsOf); cur.bar = bar; cur.tf0 = tf0; cur.sym0 = bar.symbol;
      var readBefore = __liveRead, last = !!bar.isLast;
      __liveRead = readBefore;   // this layer's own read of the last bar is not the program's
      own.barstate = stateOf(__i === 0, last);
      var pendingTables = cur.tables = [];
      // own properties, never assignments: bar's own readers (session, time, ...) are getters with no setter
      // (2026-12-21) ...which only a name the bar reads with a getter needs; any other is a plain assignment (a defineProperty
      // per name per bar was most of a Deepvue run's own time). Which names those are is asked once a run.
      for (var ok in own) {
        if (needsDefine[ok] === undefined) needsDefine[ok] = accessorOn(mid, ok);
        if (needsDefine[ok]) Object.defineProperty(vb, ok, { value: own[ok], writable: true, enumerable: true, configurable: true });
        else vb[ok] = own[ok];
      }
      var r = program().compute(vb);
      if (pendingTables.length) pendingTables.forEach(function (t) { __dvTable(bar, t.id, t.position, t.cells, t.opts); });
      if (!r || typeof r !== "object") return r;
      // a declared table output: Deepvue's declarative form returns its cells ({ column, row, text, ...style })
      for (at = 0; at < plan.tables.length; at++) {
        var tk = plan.tables[at], cellsOf = r[tk];
        delete r[tk];
        if (!Array.isArray(cellsOf)) continue;
        __dvTable(bar, tk, tables[tk].position, cellsOf.map(function (q) { return [Math.floor(q.row), Math.floor(q.column), q.text, q]; }), tables[tk]);
      }
      var hks = Object.keys(r);
      for (at = 0; at < hks.length; at++) {
        var hk = hks[at], hv = r[hk];
        if (typeof hv === "number" || hv === null) (hist[hk] || (hist[hk] = []))[__i] = hv;
      }
      for (at = 0; at < plan.bands.length; at++) { var bnd = plan.bands[at]; r[bnd.up] = bnd.b.upper; r[bnd.lo] = bnd.b.lower; }
      for (at = 0; at < plan.columns.length; at++) {
        var co = plan.columns[at], cv = r[co.k];
        if (typeof cv === "number" && isFinite(cv) && (r[co.ck] === undefined || r[co.ck] === null)) {
          var cpick = cv >= 0 ? co.c.up : co.c.down;
          if (typeof cpick === "string") r[co.ck] = cpick;
        }
      }
      for (at = 0; at < plan.draws.length; at++) {
        var dk2 = plan.draws[at], dd = drawOuts[dk2], dv2 = r[dk2];
        delete r[dk2];
        if (dd.kind === "label") {
          var ly = r[dk2 + "_y"];
          if (dv2 === null || dv2 === undefined || dv2 === false || typeof ly !== "number" || !isFinite(ly)) continue;
          var lx = typeof r[dk2 + "_barIndex"] === "number" ? r[dk2 + "_barIndex"] : bar.index;
          vb.label(lx, ly, String(dv2), { color: r[dk2 + "_color"] || dd.color, textColor: r[dk2 + "_textColor"] || dd.textColor,
            size: dd.size, labelStyle: dd.style, __declared: true, textAlign: dd.textAlign });
        } else {
          var bt = r[dk2 + "_top"], bb = r[dk2 + "_bottom"];
          if (typeof bt !== "number" || typeof bb !== "number" || !isFinite(bt) || !isFinite(bb)) continue;
          var br = typeof r[dk2 + "_right"] === "number" ? r[dk2 + "_right"] : bar.index;
          vb.box(bar.index, bt, br, bb, { fillColor: r[dk2 + "_fillColor"] || dd.fillColor, borderColor: r[dk2 + "_borderColor"] || dd.borderColor,
            borderWidth: dd.borderWidth });
        }
      }
      for (at = 0; at < plan.fills.length; at++) {
        var fk = plan.fills[at].k;
        if (r[fk] !== undefined && r[fk] !== true) continue;
        var fp = plan.fills[at].f, ea = r[fp.a], eb = r[fp.b];
        if (typeof ea !== "number") ea = __BUILTIN.indexOf(fp.a) >= 0 ? __at(fp.a, __i) : null;
        if (typeof eb !== "number") eb = __BUILTIN.indexOf(fp.b) >= 0 ? __at(fp.b, __i) : null;
        r[fk] = typeof ea === "number" && typeof eb === "number" && isFinite(ea) && isFinite(eb) ? (ea >= eb ? fp.above : fp.below) : null;
      }
      // markers: Deepvue's number (or true) shows one, null hides it; at an absolute location the number is its price.
      // <key>_color colours a line, step, histogram or marker on this bar; a barcolor is a colour or a palette key
      for (at = 0; at < plan.outs.length; at++) {
        var od2 = plan.outs[at], ok2 = od2.k, pv = od2.pv, col = r[od2.ck];
        if (od2.type === "marker" && r[ok2] !== undefined) {
          var mv = r[ok2];
          r[ok2] = od2.absolute ? (typeof mv === "number" && isFinite(mv) ? mv : null)
            : (mv === true || (typeof mv === "number" && isFinite(mv)) ? true : null);
        }
        if (od2.type === "barcolor") {
          var bv = r[ok2];
          r[ok2] = typeof bv === "string" ? colourIn(pv, bv) : (bv === null || bv === false || bv === undefined ? (col !== undefined && col !== null ? colourIn(pv, col) : bv) : bv);
          continue;
        }
        if (od2.barColor && col !== undefined && col !== null && r[ok2] !== null && r[ok2] !== undefined && typeof r[ok2] !== "object") {
          var cc = colourIn(pv, col);
          if (cc) r[ok2] = { value: r[ok2], color: cc };
        }
      }
      // a background is shaded where its value is set, in its <key>_color when it returns one (Deepvue's form)
      for (at = 0; at < plan.backs.length; at++) {
        var bk = plan.backs[at].k, bck = plan.backs[at].ck, on = r[bk];
        if (on === undefined) continue;
        r[bk] = on === null || on === false || on === 0 ? null : (typeof r[bck] === "string" ? r[bck] : (typeof on === "string" ? on : true));
      }
      for (at = 0; at < plan.chars.length; at++) {
        var ck = plan.chars[at], t = r[ck];
        if (t === null || t === undefined || t === false || t === "") continue;
        // (2026-12-22) its size in pixels, off the program: a declaration already saved holds the word it was rounded to
        var c = chars[ck], cpx = ((dv.outputs || {})[ck] || {}).size;
        var y = c.absolute ? r[ck + "_y"] : (c.above ? bar.high : bar.low);
        if (typeof y !== "number" || !isFinite(y)) continue;
        bar.label("dv:" + ck + ":" + bar.index, bar.index, y, String(t),
          { style: "none", textColor: r[ck + "_color"] || c.color || "#D1D4DC", size: __dvPoints(cpx) || c.size });
      }
      return r;
    } };
  if (h.timeframes && h.timeframes.length) def.timeframes = h.timeframes;
  if (h.symbols && h.symbols.length) def.symbols = h.symbols;
  if (listedData && listedData.length) def.data = listedData;
  __dvMade = def;  // (2026-12-22) the one def the projection reads a pixel size from (__dvPx)
  return def;
}
// The port's header from the Deepvue definition: what each of its params, outputs and resolve() requirements is here,
// and NOTES naming anything that has no counterpart (said in the reply, never dropped silently).
function __dvHeaderOf(dv) {
  var notes = [];
  var h = { name: String(dv.name || dv.shortName || "Indicator"), pane: dv.panel === "overlay" || dv.panel === "price" ? "price" : "own",
    timeframes: [], symbols: [], inputs: {}, outputs: {}, chars: {}, tables: {}, markers: {}, palettes: {}, fillPairs: {}, columns: {}, drawOuts: {}, bands: {}, reqs: {}, consts: {}, choiceValues: {}, unread: [], data: [], symbolSetting: false };
  var params = dv.params && typeof dv.params === "object" ? dv.params : {};
  var defaults = {};
  // (SEC-06) a program that walks ANOTHER read's own bars (ref.series.time, not bar.series) is given those at the chart's
  // own timeframe and, since 2026-12-20, the daily bars on an intraday chart (READ_RAW): never a weekly or monthly frame,
  // so a timeframe setting it has stays at its default rather than offering a choice that stops
  var walksRaw = false;
  Object.keys(dv).forEach(function (fk) {
    if (typeof dv[fk] !== "function") return;
    var text = String(dv[fk]), rx = /([A-Za-z_$][\w$]*)\s*\.\s*series\b/g, mm;
    while ((mm = rx.exec(text))) if (mm[1] !== "bar") walksRaw = true;
  });
  Object.keys(params).forEach(function (k) {
    var q = params[k] || {}, d = q["default"], label = q.label === undefined ? k : String(q.label);
    defaults[k] = d;
    var t = String(q.type || "");
    if (t === "number" || t === "integer" || t === "float") {
      var whole = function (x) { return typeof x === "number" && Math.floor(x) === x; };
      var inp = { type: t === "float" || !whole(d) || (q.step !== undefined && !whole(q.step)) ? "float" : "int", "default": typeof d === "number" ? d : 0, label: label };
      if (typeof q.min === "number") inp.min = q.min;
      if (typeof q.max === "number") inp.max = q.max;
      h.inputs[k] = inp;
    } else if (t === "boolean" || t === "bool") {
      h.inputs[k] = { type: "bool", "default": d !== false, label: label };
    } else if ((t === "select" || t === "choice" || t === "string") && Array.isArray(q.options) && q.options.length >= 2) {
      var opts = [], map = {}, def0 = null;
      q.options.forEach(function (o) {
        var text = o && typeof o === "object" ? String(o.label !== undefined ? o.label : o.value) : String(o);
        var val = o && typeof o === "object" ? o.value : o;
        if (text === d) def0 = __dvReadOf(text) || text;
        text = __dvReadOf(text) || text;   // the list names what is really read
        opts.push(text); map[text] = val;
        if (val === d || text === d) def0 = text;
      });
      h.inputs[k] = { type: "choice", options: opts, "default": def0 === null ? opts[0] : def0, label: label };
      h.choiceValues[k] = map;
    } else if (t === "color" || t === "colour") {
      var hx = typeof d === "string" ? (__HEX.test(d.trim()) ? d.trim() : __cssHex(d.trim())) : null;
      if (hx) h.inputs[k] = { type: "color", "default": hx, label: label };
      else { h.consts[k] = d; notes.push("the setting '" + label + "' keeps its default colour (" + JSON.stringify(d) + ")"); }
    } else if ((t === "text" || t === "string") && typeof d === "string" && d.length <= __TEXT_INPUT_MAX) {
      h.inputs[k] = { type: "text", "default": __dvReadOf(d) || d, label: label };
    } else if (t === "source" && d === "hlcc4") {
      // Deepvue's (high + low + 2 close) / 4: a series by that name here (__dvSeries), so its TA reads it; not on the
      // chart's own source list, so the setting keeps it
      h.consts[k] = d;
      notes.push("the setting '" + label + "' keeps its source hlcc4 (UCT's source list has no hlcc4 to pick)");
    } else if (t === "source") {
      h.inputs[k] = { type: "source", "default": __BUILTIN.indexOf(d) >= 0 ? d : "close", label: label };
    } else if (t === "symbol") {
      h.symbolSetting = true;
      h.inputs[k] = { type: "symbol", "default": typeof d === "string" ? __dvReadOf(d) || d : "SPY", label: label };
      if (Object.keys(__dvReads).length) h.inputs[k].uctReads = true;   // its box takes a breadth name too (jsScriptAnswer.js)
    } else if (t === "timeframe" && __dvTfCode(d) && walksRaw) {
      h.consts[k] = d;
      notes.push("the setting '" + label + "' stays at " + JSON.stringify(d) + ": the indicator walks that timeframe's own bars one by one, which this chart gives at its own timeframe and, below a day, for the daily bars, never for weekly or monthly ones");
    } else if (t === "timeframe" && __dvTfCode(d)) {
      // ⭐ (2026-12-20, PAR-09) a timeframe setting is a choice of the timeframes a read here can be at, keeping Deepvue's
      // own strings as the values the program reads; each is tried by resolve() below, so all of them are declared
      var tmap = {};
      __DV_TF_CHOICES.forEach(function (c) { tmap[c] = c; });
      h.inputs[k] = { type: "choice", options: __DV_TF_CHOICES.slice(), "default": "1" + __dvTfCode(d), label: label };
      h.choiceValues[k] = tmap;
      notes.push("the setting '" + label + "' offers 1D, 1W and 1M (the timeframes a read here can be at)");
    } else {
      h.consts[k] = d;
      notes.push("the setting '" + label + "' (" + (t || "untyped") + ") is fixed at its default here");
    }
  });
  // ⭐ (2026-12-20, PAR-17) Deepvue's visibleWhen { param, equals | notEquals | includesAny } and enabledWhen 'flag' as
  // the panel's activeWhen (a setting greyed while its condition is off); a choice's values become its option texts
  Object.keys(params).forEach(function (k) {
    var q = params[k] || {}, inp = h.inputs[k], aw = null;
    if (!inp) return;
    var vw = q.visibleWhen, ew = q.enabledWhen;
    var asText = function (key, v) {
      var m = h.choiceValues[key];
      if (!m) return v;
      for (var t in m) if (m[t] === v || t === v) return t;
      return undefined;
    };
    if (vw && typeof vw === "object" && typeof vw.param === "string" && h.inputs[vw.param] && vw.param !== k) {
      if (vw.equals !== undefined) aw = { key: vw.param, equals: asText(vw.param, vw.equals) };
      else if (vw.notEquals !== undefined) aw = { key: vw.param, notEquals: asText(vw.param, vw.notEquals) };
      else if (Array.isArray(vw.includesAny)) aw = { key: vw.param, "in": vw.includesAny.map(function (v) { return asText(vw.param, v); }).filter(function (v) { return v !== undefined; }).slice(0, 12) };
      else if (h.inputs[vw.param].type === "bool") aw = { key: vw.param, equals: true };
    } else if (typeof (vw || ew) === "string" && h.inputs[vw || ew] && h.inputs[vw || ew].type === "bool" && (vw || ew) !== k) {
      aw = { key: vw || ew, equals: true };
    }
    if (aw && (aw.equals === undefined && aw.notEquals === undefined && !(aw["in"] && aw["in"].length))) aw = null;
    if (aw) inp.activeWhen = aw;
  });
  var outs = dv.outputs && typeof dv.outputs === "object" ? dv.outputs : {};
  Object.keys(outs).forEach(function (k) {
    var o = outs[k] || {}, t = String(o.type || "line"), m = {};
    ["color", "width", "dash", "label", "showPriceAxisLabel", "offset", "decimals"].forEach(function (f) { if (o[f] !== undefined) m[f] = o[f]; });
    if (o.style !== undefined) m.style = o.style;
    var pal = __dvPalette(o.colors);
    if (Object.keys(pal).length) {
      h.palettes[k] = pal;
      if (m.color === undefined) m.color = pal[Object.keys(pal)[0]];
    }
    if (t === "line" || t === "histogram" || t === "area") m.type = t;
    else if (t === "stepline" || t === "step") m.type = "step";
    else if (t === "marker") {
      var locName = String(o.location || "above_bar").toLowerCase(), loc = __DV_LOCS[locName] || "above";
      m.type = "marker"; m.position = loc;
      if (o.shape !== undefined) m.shape = __DV_SHAPES[String(o.shape)] || "circle";
      if (o.size !== undefined) m.size = __dvSize(o.size);
      // ⭐ (2026-12-22) a size in pixels is also kept as one: Deepvue draws the mark at that scale
      // (markerPrimitive.dvSide), never at the named size the number falls in
      // (handed to the lane under a key of its own: a Pine or JavaScript marker names a multiplier and never sets it)
      if (typeof o.size === "number" && isFinite(o.size) && o.size > 0) m.__dvPx = Math.min(64, o.size);
      h.markers[k] = { absolute: loc === "value" };
    }
    else if (t === "barcolor") m.type = "barcolor";
    else if (t === "hline") {
      // a fixed level: its value, or the setting that holds it (valueParam), as this lane's hline names an input
      var vp = typeof o.valueParam === "string" ? o.valueParam : null;
      var price = vp && h.inputs[vp] ? vp : (vp && typeof h.consts[vp] === "number" ? h.consts[vp] : o.value);
      if (!(typeof price === "number" && isFinite(price)) && !(typeof price === "string" && h.inputs[price])) {
        notes.push("the level '" + (o.label || k) + "' has no value to draw at"); return;
      }
      m.type = "hline"; m.price = price;
    }
    else if (t === "columns") {
      // full-width bars coloured by sign, as a histogram (a returned <key>_color still wins)
      m.type = "histogram"; if (m.color === undefined && typeof o.colorUp === "string") m.color = o.colorUp;
      h.columns[k] = { up: o.colorUp, down: o.colorDown };
    }
    else if (t === "label" || t === "box") {
      // drawn with the facade's own bar.label / bar.box from what compute returns ({ x, x_y } / { x_top, x_bottom, x_right })
      h.drawOuts[k] = { kind: t, color: o.color, textColor: o.textColor, size: o.size, style: o.style, textAlign: o.textAlign,
        fillColor: o.fillColor, borderColor: o.borderColor, borderWidth: o.borderWidth };
      return;
    }
    else if (t === "line_drawing") return;
    else if (t === "band") {
      // a fixed horizontal band: two edges that are not drawn, and the fill between them
      var up = typeof o.upper === "number" ? o.upper : null, lo = typeof o.lower === "number" ? o.lower : null;
      if (up === null || lo === null) { notes.push("the band '" + (o.label || k) + "' is drawn only between fixed levels here"); return; }
      h.outputs[k + "Upper"] = { type: "value", label: (o.label || k) + " upper" };
      h.outputs[k + "Lower"] = { type: "value", label: (o.label || k) + " lower" };
      h.bands[k] = { upper: up, lower: lo };
      m.type = "fill"; m.between = [k + "Upper", k + "Lower"]; if (typeof o.fillColor === "string") m.color = o.fillColor;
    }
    else if (t === "fill") {
      m.type = "fill"; m.between = o.between;
      // a two-colour fill: one colour where the first edge is above the second, another where it is below
      if (pal.above && pal.below && Array.isArray(o.between)) h.fillPairs[k] = { a: o.between[0], b: o.between[1], above: pal.above, below: pal.below };
    }
    else if (t === "bgcolor" || t === "background") m.type = "background";
    else if (t === "table") { h.tables[k] = { position: o.position, textSize: o.textSize, textColor: o.textColor, bgColor: o.bgColor, borderColor: o.borderColor }; return; }
    else if (t === "chars") {
      h.chars[k] = { color: typeof o.color === "string" ? o.color : null, size: __dvSize(o.size), absolute: o.location === "absolute",
        above: o.location === "abovebar" || o.location === "above" };
      return;
    } else { m = { type: "value", label: m.label }; notes.push("the output '" + (o.label || k) + "' (" + t + ") is computed but not drawn yet"); }
    if (o.precision !== undefined && m.decimals === undefined && typeof o.precision === "number") m.decimals = o.precision;
    // hidden until the member shows it, in Deepvue: computed here and not drawn (its default look), and said
    // ⭐ (2026-12-20, OUT-36) ...and a switch of its own, off, so the member can show it as in Deepvue
    // ⭐ (2026-12-20, OUT-37) ...and Deepvue's 'switchable: true' (the member may switch a shown output off): the same
    // switch, on. Nothing to say: it draws as in Deepvue and can be switched off as there
    var plotLike = m.type === "line" || m.type === "step" || m.type === "histogram" || m.type === "area";
    if (plotLike && (o.visible === false || o.switchable === true)) {
      var swKey = "show" + k.charAt(0).toUpperCase() + k.slice(1), shown = String(o.label || k);
      while (h.inputs[swKey] || params[swKey]) swKey += "_";
      h.inputs[swKey] = { type: "bool", "default": o.visible !== false, label: ("Show " + shown).slice(0, 60) };
      m.showWhen = swKey;
      if (o.visible === false) notes.push("the output '" + shown + "' starts hidden, as in Deepvue: 'Show " + shown + "' in its settings draws it");
    }
    // Deepvue colours any of these bar by bar with <key>_color (a colour or a palette key)
    if (m.type === "line" || m.type === "step" || m.type === "histogram" || m.type === "marker") m.barColor = true;
    h.outputs[k] = m;
  });
  // a program that only draws (labels, tables) still declares one output, as the chart needs one; it computes nothing
  if (!Object.keys(h.outputs).length) h.outputs.dvDrawings = { type: "value", label: "drawings" };
  if (typeof dv.resolve === "function") {
    // the defaults first, then each choice of a setting that changes what it reads: every timeframe and symbol any of
    // them reads is declared, so changing the setting reads what the program asks for
    var tries = [defaults], seenNote = {};
    Object.keys(params).forEach(function (k) {
      var q = params[k] || {};
      var choices = q.type === "select" && Array.isArray(q.options) ? q.options
        : q.type === "timeframe" && h.choiceValues[k] ? __DV_TF_CHOICES : null;
      if (!choices) return;
      choices.slice(0, 12).forEach(function (op) {
        var v = op && typeof op === "object" ? op.value : op, alt = {};
        for (var dk in defaults) alt[dk] = defaults[dk];
        alt[k] = v;
        tries.push(alt);
      });
    });
    tries.forEach(function (pp, ti) {
      var got = null;
      try { got = __dvReqsOf(dv.resolve(pp)); } catch (e) { if (ti === 0) notes.push("its resolve() could not be read: " + String(e && e.message || e).slice(0, 120)); return; }
      if (!got) return;
      got.notes.forEach(function (n) { if (ti === 0 && !seenNote[n]) { seenNote[n] = 1; notes.push(n); } });
      // a requirement at a timeframe not read here is still the program's own name: reading it refuses at run time, by name
      (got.unread || []).forEach(function (a) { if (h.unread.indexOf(a) < 0 && !Object.prototype.hasOwnProperty.call(h.reqs, a)) h.unread.push(a); });
      Object.keys(got.reqs).forEach(function (alias) {
        var q = got.reqs[alias];
        if (q.tf && h.timeframes.indexOf(q.tf) < 0) h.timeframes.push(q.tf);
        if (q.sym && h.symbols.indexOf(q.sym) < 0) h.symbols.push(q.sym);
        if (q.data && h.data.indexOf(q.data) < 0) h.data.push(q.data);
        if (ti === 0 || !Object.prototype.hasOwnProperty.call(h.reqs, alias)) h.reqs[alias] = q;
      });
    });
    // ⭐⭐ (2026-12-20, SEC-15 measured on Deepvue) on an intraday chart a DAILY read of the chart's symbol is the day the
    // bar is inside, exactly as Deepvue draws it (__dvAccessor): no difference, so no note (the reply lists differences).
    // (2026-12-21, measured) another symbol's daily read is too, and a weekly or monthly read of the chart's symbol is the
    // last completed period on Deepvue as here. Another symbol's weekly or monthly read is the last completed period here
    // (Deepvue's not measured): said
    var closedIn = [];
    Object.keys(h.reqs).forEach(function (a) { var q = h.reqs[a]; if (q.tf && q.tf !== "D" && !!q.sym) closedIn.push("'" + a + "'"); });
    if (closedIn.length) notes.push("on an intraday chart its " + closedIn.join(", ") + " read" + (closedIn.length > 1 ? "s use" : " uses") +
      " the last completed period, not the one still forming");
  }
  return { header: h, notes: notes };
}
// a resolve() result as this lane's requirements: alias -> { tf: code or "", sym }, and notes for what it cannot read
function __dvReqsOf(got) {
  if (!got || typeof got !== "object") return { reqs: {}, notes: [] };
  var out = {}, notes = [], unread = [];
  Object.keys(got).forEach(function (alias) {
    var r = got[alias] || {}, code = __dvTfCode(r.timeframe);
    var sym = typeof r.symbol === "string" && r.symbol.trim() ? r.symbol.trim().toUpperCase() : null;
    if (r.timeframe !== undefined && !code) { unread.push(alias); notes.push("its read '" + alias + "' at " + JSON.stringify(r.timeframe) + " is not a timeframe this chart reads yet"); return; }
    var data = __dvReadOf(sym);
    if (data) {
      // UCT holds one breadth value a day: no weekly or monthly one is made up from it
      if (code && code !== "D") { unread.push(alias); notes.push("its read '" + alias + "' of " + data + " at " + JSON.stringify(r.timeframe) + " is not one UCT holds: its breadth is one value a day"); return; }
      out[alias] = { tf: "", sym: null, data: data };
      return;
    }
    out[alias] = { tf: code || "", sym: sym };
    // (2026-12-21) its gaps mode, when it names one other than Deepvue's default ('fill_forward'): 'raw' or 'none'
    if (r.gaps === "raw" || r.gaps === "none") out[alias].gaps = r.gaps;
  });
  return { reqs: out, notes: notes, unread: unread };
}
// the header as source text: bare keys where a key is a name, so 'timeframes: [', 'pane: ' and 'name: ' read as written
function __dvLiteral(v) {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "[" + v.map(__dvLiteral).join(", ") + "]";
  if (typeof v === "object") return "{ " + Object.keys(v).map(function (k) {
    return (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)) + ": " + __dvLiteral(v[k]);
  }).join(", ") + " }";
  if (typeof v === "number" && !isFinite(v)) return "null";
  return JSON.stringify(v);
}
// the port's DECLARATIONS as source text: only what a reader takes off the text (name, pane, timeframes, symbols, the
// names its requirements are read by). Its settings and outputs are read off the program itself when it runs (deepvue)
function __dvHeaderText(dv) {
  var r = __dvHeaderOf(dv), h = r.header;
  var head = { name: h.name, pane: h.pane, timeframes: h.timeframes, symbols: h.symbols, reqs: h.reqs };
  if (h.unread.length) head.unread = h.unread;
  if (h.data.length) head.data = h.data;
  // the table goes with a program that reads breadth, or whose symbol setting the member may point at it
  if ((h.data.length || h.symbolSetting) && Object.keys(__dvReads).length) head.reads = __dvReads;
  return JSON.stringify({ text: __dvLiteral(head),
    notes: r.notes, data: h.data });
}
// ⭐⭐ (2026-12-07 exam: "unknown series 'comm'") A DECLARED DATA READ IS A SERIES BY ITS CATALOGUE NAME. A program
// averaging bar.ta.sma('COT:A6:COMM', 20), or the id's last part ('comm') when one declared read ends in it, threw at run
// time: only bar.set names were series. Read-only, and never in place of a built-in or a bar.set name (__src).
var __dataSeries = null;
var __declaredData = [];   // this run's 'data' list as declared, supplied or not
var __S = Object.create(null);      // series name -> array of values (the chart's own, and the member's from bar.set)
var __running = false, __pending = Object.create(null);
var __memo = Object.create(null);   // recursive helper memo: key -> {i, v, ...}
var __i = 0;
var __n = 0;
function __num(v) { return typeof v === "number" && isFinite(v) ? v : null; }
// ⭐⭐ (2026-12-30) CHANCE THAT IS THE SAME EVERY TIME. Math.random() gave other numbers on every run: a simulation redrew itself
// on each tick, and an alert or a screen worked on numbers the chart never showed. Each bar starts its own sequence from
// its own time, so a bar's numbers are the same on every run, in the chart, an alert, a screen and a backtest, however
// many bars are loaded. (Before the first bar the sequence starts from 0.)
var __chance = 0;
function __chanceOf(t, i) {
  var s = typeof t === "number" && isFinite(t) ? Math.floor(t / 1000) : i, h = 2166136261;
  for (var k = 0; k < 4; k++) { h = Math.imul(h ^ (s & 255), 16777619); s = Math.floor(s / 256); }
  __chance = h | 0;
}
Math.random = function random() {                  // mulberry32
  var a = __chance = (__chance + 0x6D2B79F5) | 0, v = Math.imul(a ^ (a >>> 15), 1 | a);
  v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
  return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
};
function __src(src) {
  if (typeof src === "number") return null;
  var a = __S[src] || (__dataSeries && __dataSeries[src]);
  // ⭐⭐ (2026-12-08 exam) A NAME SET LATER ON THIS BAR IS NOT UNKNOWN: bar.past('x', 1) before bar.set('x', ...) threw on
  // the first bar. While compute runs, a plain name not yet set reads as no value; the run's end throws for any such
  // name that bar.set never wrote (__pending), so a misspelled name still fails.
  if (!a && __running && typeof src === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(src)) { __pending[src] = true; return []; }
  if (!a) throw new Error("unknown series '" + src + "': use open, high, low, close, volume, hl2, hlc3, ohlc4, or a name set with bar.set before this line");
  return a;
}
function __at(src, j) {
  if (typeof src === "number") return __num(src);
  var a = __src(src);
  return j >= 0 && j < a.length ? __num(a[j]) : null;
}
// ⭐⭐ (2026-12-19, gap census TA-45) [a now, b now, a before, b before] for a cross, or null. Two NAMES (or a name and a
// level) read the series. Two NUMBERS, the values this bar (Pine's ta.crossover(fast, slow), Deepvue's scalar form), were
// read as two constants and the cross was silently never true: each such call now remembers its own previous pair, by its
// id when one is given, else by its place among this bar's cross calls (the same call on every bar, as Pine counts them).
var __xs = {}, __xn = 0;
function __crossPair(a, b, id) {
  var scalar = (a === null || typeof a === "number") && (b === null || typeof b === "number");
  if (!scalar) {
    var a0 = __at(a, __i), b0 = __at(b, __i), a1 = __at(a, __i - 1), b1 = __at(b, __i - 1);
    return a0 !== null && b0 !== null && a1 !== null && b1 !== null ? [a0, b0, a1, b1] : null;
  }
  var key = id !== undefined && id !== null ? "id:" + String(id) : "#" + (__xn++);
  var na = __num(a), nb = __num(b), was = __xs[key];
  __xs[key] = { i: __i, a: na, b: nb };
  if (!was || was.i !== __i - 1 || was.a === null || was.b === null || na === null || nb === null) return null;
  return [na, nb, was.a, was.b];
}
// ⭐⭐⭐ (2026-12-29) A VALUE HANDED TO A HELPER IS THAT CALL'S OWN HISTORY. bar.ta.sma(bar.close, 20) is what a person writes
// first, and what Pine means by it. ⚰️ A helper reads a series by NAME ('close', or a bar.set name); handed this bar's
// number it read a constant: the average was the price itself, the RSI 100, the rate of change 0, on every bar, and
// nothing said so (found 2026-12-29: a "stronger than SPY" screen matched 1,544 days where 1,038 was the answer).
// Now such a call keeps the values it was handed, one per bar, as a series of its own, and reads that: the same answer as
// bar.set('x', value) and the name. Which call is which is its PLACE IN THE SOURCE, never the order calls happen to run in
// (an if / else runs one of two): '__sited' marks the places before the program is evaluated, and only in a program that
// hands some helper something other than a quoted name, so every other program is evaluated as written.
//   * the bar's own field, written there (bar.close), is the chart's series itself: whole from the first bar, wherever the
//     call stands (inside an if, on the last bar only);
//   * a number typed there (5.5) is that number on every bar, before the first too, as it always was;
//   * a call inside a loop or a function runs several times a bar: the k-th run of a bar continues the k-th of the last.
//     Should the number of runs change, which value belongs to which history is not known: refused by name, never guessed;
//   * a helper called through another name (const avg = bar.ta.sma) has no place to go by: refused by name.
// Slots: which arguments are a series. The cross helpers keep their own memory (__crossPair), by place too.
var __SERIES_ARGS = {
  sma: [0], ema: [0], rma: [0], wma: [0], hma: [0], vwma: [0], sum: [0], highest: [0], lowest: [0], stdev: [0], median: [0],
  percentile: [0], percentrank: [0], linreg: [0], correlation: [0, 1], change: [0], roc: [0], rsi: [0], macd: [0], bb: [0],
  vwap: [0], vwapBands: [0], avwap: [1], cum: [0], sumSince: [0, 1], highestSince: [0, 1], lowestSince: [0, 1], barssince: [0],
  valuewhen: [0, 1], pivothigh: [2], pivotlow: [2], alma: [0], mom: [0], dev: [0], variance: [0], cmo: [0], tsi: [0],
  rising: [0], falling: [0], swma: [0], cog: [0], range: [0], highestbars: [0], lowestbars: [0], kc: [0], kcw: [0], bbw: [0],
  eventStats: [0], divergence: [0], zscore: [0], past: [0], cci: [0], mfi: [0], stoch: [0, 1, 2], cross: [], crossover: [], crossunder: []
};
// (2026-12-29) these read a series only in Pine's fuller form: cci(src, len), mfi(src, len), stoch(src, high, low, len)
var __SERIES_FROM = { cci: 2, mfi: 2, stoch: 4 };
var __PIVOTS = ["pivothigh", "pivotlow"];
var __siteStack = [], __siteRuns = {};
// one marked call: its helper's name, its place, the program's bar, and what is written in each argument: a field of that
// bar ('close'), a number ('#'), or anything else ('')
function __site(name, id, bar, f0, f1, f2) { __siteStack.push({ name: name, id: id, bar: bar, fields: [f0, f1, f2] }); return name; }
// the place of the helper call now running: the newest marked one of its name (what is above it never took its own)
function __siteOf(name) {
  for (var k = __siteStack.length - 1; k >= 0; k--) if (__siteStack[k].name === name) { var s = __siteStack[k]; __siteStack.length = k; return s; }
  return null;
}
function __siteMoved(r, now) {
  __refuse("script:helper-value", r.name + " (line " + r.line + ") is handed a value and runs "
    + r.last + " time" + (r.last === 1 ? "" : "s") + " on one bar and " + now + " on another, so which value belongs to which history cannot be told. Name each value first: "
    + "bar.set('x', value), then read 'x'.");
}
// which run of this place, this bar, this is (0 the first): the number of runs may not change (__siteMoved)
function __runOf(id, name) {
  var r = __siteRuns[id];
  if (!r) r = __siteRuns[id] = { name: name, line: String(id).split(":")[0], bar: -1, n: 0, last: 0 };
  if (r.bar !== __i) { if (r.last && r.n !== r.last) __siteMoved(r, r.n); r.last = r.n; r.n = 0; r.bar = __i; }
  return r.n++;
}
// ⭐⭐ (2026-12-29) PINE'S x[1], THE VALUE A BAR AGO. bar.close[1] was nothing at all in JavaScript (a number has no [1]), so a
// condition on it was never true and nothing said why. The bar's own field is read from the chart's series; a helper's
// answer or a variable of the program (const fast = ...; fast[1]) from the values it had at this place on the bars before.
// Anything that is not a number, such as a list, a helper's object or a text, is indexed as JavaScript does.
function __ahead(text, k) {
  if (k < 0) __refuse("script:past-ahead", text + "[" + k + "] counts " + (-k) + " bars AHEAD: a count is bars BACK, 0 for this bar and 1 for the bar before, never negative");
  k = Math.floor(k); __longer(k + 1); return k;
}
function __back(on, field, k) {
  if (!on || on !== __handedBar || typeof k !== "number" || !isFinite(k)) return on[field][k];
  return __at(field, __i - __ahead("bar." + field, k));
}
var __listed = {};
function __was(id, name, v, k) {
  // a variable that turned out to hold a list or a text: a bar where it is null stops the program, as JavaScript does
  if (!(v === null || typeof v === "number" || typeof v === "boolean")) {
    if (__listed[id] === 0) throw new TypeError(name + "[" + k + "] was read on a bar where " + name + " was null");
    __listed[id] = 1; return v[k];
  }
  if (typeof k !== "number" || !isFinite(k) || (v === null && __listed[id] === 1)) return v[k];
  if (v === null && __listed[id] === undefined) __listed[id] = 0;
  if (v !== null) __listed[id] = 2;
  var key = "__w|" + id + "|" + __runOf(id, name);
  (__S[key] || (__S[key] = []))[__i] = typeof v === "boolean" ? (v ? 1 : 0) : __num(v);
  return __at(key, __i - __ahead(name, k));
}
// ⭐ (2026-12-30) Pine writes a pivot's series FIRST: pivothigh(rsi, 5, 5). Here it goes last (left, right, src), so the first was
// refused as a count of bars. Which order a call uses is read from what is written in it, never from the bar's numbers (a
// price of 100 could be either): a quoted name first, or a value first with two counts after it (typed, or a setting).
function __pivotSourceFirst(args, site) {
  return args.length >= 3 && (typeof args[0] === "string"
    || (!!site && site.fields[0] !== "#" && site.fields[1] === "#" && site.fields[2] === "#"));
}
function __handed(name, slots, fn) {
  return function () {
    var site = __siteOf(name), args = arguments, run = null, out = null;
    if (__PIVOTS.indexOf(name) >= 0 && __pivotSourceFirst(args, site)) {
      args = [args[1], args[2], args[0]];
      if (site !== null) site = { name: site.name, id: site.id, bar: site.bar, fields: [site.fields[1], site.fields[2], site.fields[0]] };
    }
    if (args.length < (__SERIES_FROM[name] || 0)) return fn.apply(this, args);
    for (var q = 0; q < slots.length; q++) {
      var at = slots[q], v = args[at];
      if (at >= args.length || !(v === null || typeof v === "number" || typeof v === "boolean")) continue;
      if (out === null) out = Array.prototype.slice.call(args);
      var field = site ? site.fields[at] : undefined;
      if (field === "#") continue;
      if (field && site.bar && site.bar.ta === __handedTa && __S[field] && __at(field, __i) === __num(v)) { out[at] = field; continue; }
      if (site === null) __refuse("script:helper-value", "bar." + (name === "past" ? "" : "ta.") + name + " was handed a value through another name, so its "
        + "history cannot be followed. Call it as bar." + (name === "past" ? "" : "ta.") + name + "(...), or name the value first: bar.set('x', value), then read 'x'.");
      if (run === null) {
        run = __runOf(site.id, "bar." + (name === "past" ? "" : "ta.") + name);
      }
      var key = "__v|" + site.id + "|" + at + "|" + run;
      (__S[key] || (__S[key] = []))[__i] = typeof v === "boolean" ? (v ? 1 : 0) : __num(v);
      out[at] = key;
    }
    return fn.apply(this, out === null ? args : out);
  };
}
var __handedTa = null, __handedBar = null, __handsValues = true;   // __sited says whether this program may hand a helper a value at all
function __handSeries(bar) {
  if (!__handsValues || __portedAnswers()) return;   // a Deepvue program has its own helpers, which take values by their own rules
  __handedTa = bar.ta; __handedBar = bar; __siteStack = []; __siteRuns = {};
  for (var k in __SERIES_ARGS) {
    var on = k === "past" ? bar : bar.ta, d = Object.getOwnPropertyDescriptor(on, k);
    if (!d || typeof d.value !== "function") continue;
    var put = __SERIES_ARGS[k].length ? __handed(k, __SERIES_ARGS[k], d.value) : __placed(k, d.value);
    Object.defineProperty(on, k, { value: put, writable: true, configurable: true, enumerable: d.enumerable });
  }
}
// a cross of this bar's two values remembers its last pair by the call's place, where the program gives it no id of its own
function __placed(name, fn) {
  return function (a, b, id) {
    var site = __siteOf(name);
    // (2026-12-29) a name and a value (crossover('close', bar.ta.sma('close', 20))): the value was read as one level on both
    // bars, and stopped the program while it had none. Both are this bar's values, remembered; a level typed there, a
    // setting or a constant of the program is still a level
    if (site !== null && (typeof a === "string") !== (typeof b === "string")) {
      var named = typeof a === "string", other = named ? b : a;
      if (site.fields[named ? 1 : 0] !== "#" && (other === null || typeof other === "number")) { if (named) a = __at(a, __i); else b = __at(b, __i); }
    }
    if (site === null || (id !== undefined && id !== null)) return fn.call(this, a, b, id);
    var r = __siteRuns[site.id]; if (!r) r = __siteRuns[site.id] = { name: name, line: "", bar: -1, n: 0, last: 0 };
    if (r.bar !== __i) { r.bar = __i; r.n = 0; }
    return fn.call(this, a, b, "at " + site.id + "|" + (r.n++));
  };
}
// ⭐ (2026-12-30) WHAT compute ANSWERED THAT NOTHING DRAWS, for the author ('meta.said', read by the Code tab): a value under a
// name that is no output, and a text where a number belongs. Both ran, drew nothing and said nothing. Looked for on the
// first bars and the newest 300, never on every bar of a long run. A list of values is refused: no output has a place in it.
var __SAID_MAX = 6, __said = { stray: [], text: [] };
function __heard(r, typeOf) {
  if (Array.isArray(r)) { if (r.length) throw new Error("compute(bar) must return an object of outputs, { name: value }, not a list"); return; }
  for (var k in r) {
    var t = Object.prototype.hasOwnProperty.call(__def.outputs, k) ? typeOf[k] : null, v = r[k];
    var list = t === null ? __said.stray : typeof v === "string" && ["line", "step", "area", "histogram", "value", "arrow"].indexOf(t) >= 0 ? __said.text : null;
    if (list !== null && list.length < __SAID_MAX && list.indexOf(k) < 0) list.push(k);
  }
}
// the choices the declaration names that the lane does not have, so it used another: [{ of, what, given }]
function __misnamed() {
  var out = [], outs = __def.outputs, POS = ["above", "below", "top", "bottom", "value"];
  if (__def.pane !== undefined && __def.pane !== "price" && __def.pane !== "own") out.push({ of: "", what: "pane", given: String(__def.pane) });
  if (__def.overlay !== undefined && __def.pane === undefined) out.push({ of: "", what: "overlay", given: String(__def.overlay) });
  for (var k in outs) {
    var od = outs[k] || {};
    if (od.type !== "marker") continue;
    if (od.position !== undefined && POS.indexOf(od.position) < 0) out.push({ of: k, what: "position", given: String(od.position) });
    if (od.shape !== undefined && !od.char && __SHAPES.indexOf(od.shape) < 0) out.push({ of: k, what: "shape", given: String(od.shape) });
  }
  return out.slice(0, __SAID_MAX);
}
function __handedEnd() {
  for (var k in __siteRuns) { var r = __siteRuns[k]; if (r.line && r.last && r.n !== r.last) __siteMoved(r, r.n); }
}
// The program's text with the place of each helper call marked: X.sma( becomes X[__site("sma", place, bar, ...)]( , which is the
// same call. Line numbers are kept. Strings, comments and regular expressions are passed over; a program whose helpers are
// all handed quoted names comes back untouched.
function __sited(src) {
  if (/\bdeepvue\s*\(/.test(src)) return src;
  var all = Object.keys(__SERIES_ARGS), names = all.join("|"), first = [], later = [];
  all.forEach(function (k) { (__SERIES_ARGS[k].length === 1 && __SERIES_ARGS[k][0] === 0 && !__SERIES_FROM[k] ? first : later).push(k); });
  var BAR = "(?:open|high|low|close|volume|time|hl2|hlc3|ohlc4)";
  // read twice, the first time cheaply: a helper reached through another name, or handed something not quoted, or a [n]
  var aliased = /\bta\b(?!\s*\??\.\s*[A-Za-z]+\s*\()/.test(src);
  if (!aliased && !new RegExp("\\.\\s*(?:" + first.join("|") + ")\\s*\\(\\s*[^'\"\\s]").test(src)
    && !new RegExp("\\.\\s*(?:" + later.join("|") + ")\\s*\\(").test(src)
    && !new RegExp("\\." + BAR + "\\s*\\[|\\)\\s*\\[|[\\w$]\\s*\\[\\s*\\d+\\s*\\]").test(src)) { __handsValues = false; return src; }
  var n = src.length, i = 0, line = 1, prev = "", word = "", edits = [], needed = false, nth = 0, crosses = 0;
  var call = new RegExp("^\\.(\\s*)(" + names + ")(?![\\w$])(\\s*)\\("), FIELD = new RegExp("^\\s*([A-Za-z_$][\\w$]*)\\s*\\.\\s*(" + BAR + ")\\s*$");
  var NUMBER = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?", TYPED = new RegExp("^\\s*" + NUMBER + "\\s*$"), QUOTED = /^\s*(['"])[^'"]*\1\s*$/;
  // the name the program gives the bar: compute(bar), compute: function (b), compute: (b) => or compute: b =>
  var pm = /\bcompute\s*(?::\s*function\s*[\w$]*\s*)?\(\s*([A-Za-z_$][\w$]*)|\bcompute\s*:\s*(?:\(\s*)?([A-Za-z_$][\w$]*)\s*\)?\s*=>/.exec(src), it = pm ? pm[1] || pm[2] : "";
  // a level: a number typed there, a setting (bar.input.level), or a name the program gives a typed number
  var level = function (a) {
    if (TYPED.test(a)) return true;
    if (/^\s*[A-Za-z_$][\w$]*\s*\.\s*input\s*\.\s*[A-Za-z_$][\w$]*\s*$/.test(a)) return true;
    var w = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(a);
    return !!w && new RegExp("\\bconst\\s(?:[^;\\n]*,)?\\s*" + w[1].replace(/\$/g, "\\$") + "\\s*=\\s*" + NUMBER + "\\s*(?:[,;\\n]|$)").test(src);
  };
  var skip = function (p) {                      // past the string, comment or template that starts at p, or p itself
    var c = src[p], d = src[p + 1];
    if (c === "/" && d === "/") { var e = src.indexOf("\n", p); return e < 0 ? n : e; }
    if (c === "/" && d === "*") { var f = src.indexOf("*/", p + 2); return f < 0 ? n : f + 2; }
    if (c === "'" || c === '"') { var q = p + 1; while (q < n && src[q] !== c && src[q] !== "\n") q += src[q] === "\\" ? 2 : 1; return Math.min(n, q + 1); }
    return p;
  };
  // the arguments' texts of the call or index opened just before p, and where its closing bracket is (-1: not found)
  var argsAt = function (p) {
    var out = [], from = p, depth = 0;
    while (p < n) {
      var s = skip(p); if (s > p) { p = s; continue; }
      var c = src[p], close = c === ")" || c === "]" || c === "}";
      if (depth === 0 && (c === "," || close)) { out.push(src.slice(from, p)); from = p + 1; if (close) return { texts: out, end: p }; }
      else if (c === "(" || c === "[" || c === "{") depth++;
      else if (close) depth--;
      p++;
    }
    return { texts: out, end: -1 };
  };
  var after = function (p) { while (p < n && /\s/.test(src[p])) p++; return p; };
  // x[...] opened at p, as the value it had: 'head' goes before x, which starts at 'from'. Never where it is assigned to.
  var index = function (from, p, head, typed) {
    var a = argsAt(p + 1); if (a.end < 0 || src[a.end] !== "]" || a.texts.length !== 1 || !a.texts[0].trim()) return false;
    if (typed && !/^\s*\d+\s*$/.test(a.texts[0])) return false;
    var z = after(a.end + 1), op = src.slice(z, z + 3);
    if (/^(=(?![=>])|\+\+|--|([-+*\/%&|^]|\*\*|<<|>>|&&|\|\||\?\?)=(?!=))/.test(op) || /(\+\+|--|\bdelete|\bnew)\s*$/.test(src.slice(Math.max(0, from - 12), from))) return false;
    edits.push({ at: from, end: from, text: head }); edits.push({ at: p, end: p + 1, text: "," }); edits.push({ at: a.end, end: a.end + 1, text: ")" });
    return needed = true;
  };
  // is 'name' given a plain value by the program (no list, object, function or text on the right of its '=')
  var plain = Object.create(null);
  var plainly = function (name) {
    if (plain[name] === undefined) {
      var m = new RegExp("\\b(?:const|let|var)\\s(?:[^;\\n]*,)?\\s*" + name.replace(/\$/g, "\\$") + "\\s*=\\s*([^;\\n]*)").exec(src);
      plain[name] = !!m && m[1].trim() !== "" && !/(?:^|[?:|&])\s*[\[{]|=>|^\s*(new|function)\b/.test(m[1]);
      // const { close, high } = bar
      if (!m && it) plain[name] = new RegExp("\\{[^{}]*\\b" + name.replace(/\$/g, "\\$") + "\\b[^{}]*\\}\\s*=\\s*" + it.replace(/\$/g, "\\$") + "\\s*(?:[,;\\n]|$)").test(src);
    }
    return plain[name];
  };
  var depths = [], lastWord = "", wordAt = -1, wordFree = false;   // the open braces of each value being read inside a template; the last name
  while (i < n) {
    var c = src[i];
    if (c === "\n") { line++; i++; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    var to = skip(i);
    if (to > i) { for (var j = i; j < to; j++) if (src[j] === "\n") line++; if (c !== "/") { prev = "'"; word = ""; } i = to; continue; }
    if (c === "/" && (word ? /^(return|typeof|case|in|of|do|else|void|delete)$/.test(word) : prev === "" || "(,=:[!&|?{};+-*%<>~^".indexOf(prev) >= 0)) {
      var k = i + 1, set = false;
      while (k < n && src[k] !== "\n" && (set || src[k] !== "/")) { if (src[k] === "\\") k++; else if (src[k] === "[") set = true; else if (src[k] === "]") set = false; k++; }
      i = k + 1; prev = ")"; word = ""; continue;
    }
    var tpl = c === "\x60", back = c === "}" && depths.length && depths[depths.length - 1] === 0;
    if (tpl || back) {                           // a template's text, up to its end or its next value
      if (back) depths.pop();
      var t = i + 1;
      while (t < n && src[t] !== "\x60" && !(src[t] === "$" && src[t + 1] === "{")) { if (src[t] === "\n") line++; if (src[t] === "\\") t++; t++; }
      if (src[t] === "$") { depths.push(0); i = t + 2; prev = "{"; } else { i = t + 1; prev = "'"; }
      word = ""; continue;
    }
    if (depths.length && c === "{") depths[depths.length - 1]++;
    if (depths.length && c === "}") depths[depths.length - 1]--;
    if (/[A-Za-z0-9_$]/.test(c)) {
      var w = i; while (w < n && /[A-Za-z0-9_$]/.test(src[w])) w++;
      lastWord = src.slice(i, w); word = prev === "." ? "" : lastWord; wordAt = i; wordFree = prev !== "."; prev = "a";
      var open = after(w);
      if (word && src[open] === "[" && !/^\d/.test(word) && plainly(word)) index(i, open, "__was(\"" + line + ":" + (nth++) + "\",\"" + word + "\",", true);
      i = w; continue;
    }
    if (c === "." && prev !== ".") {
      var field = wordFree && it && word === it ? new RegExp("^\\.\\s*(" + BAR + ")\\s*\\[").exec(src.slice(i, i + 80)) : null;
      if (field) {                               // bar.close[1]
        var br = i + field[0].length - 1, a0 = argsAt(br + 1);
        if (index(wordAt, br, "__back(", false)) { edits.pop(); edits.pop(); edits.push({ at: i, end: br + 1, text: ",\"" + field[1] + "\"," }); edits.push({ at: a0.end, end: a0.end + 1, text: ")" }); }
        i += field[0].length; prev = "["; word = ""; continue;
      }
      var m = call.exec(src.slice(i, i + 200));
      if (m) {
        var got = argsAt(i + m[0].length), args = got.texts.slice(0, 4), fields = args.slice(0, 3).map(function (a) { return FIELD.exec(a); }), who = null, name = m[2];
        if (args.length >= (__SERIES_FROM[name] || 0)) __SERIES_ARGS[name].forEach(function (at) { if (at < args.length && args[at].trim() && !QUOTED.test(args[at])) needed = true; });
        if (__SERIES_ARGS[name].length === 0 && args.length > 1) {
          // two crosses of this bar's values could trade memories, one inside an if; a lone one cannot. A name against a
          // value that is no level is remembered too
          var qa = QUOTED.test(args[0]), qb = QUOTED.test(args[1]);
          if (!qa && ++crosses > 1) needed = true;
          if (qa !== qb && !level(args[qa ? 1 : 0])) needed = true;
        }
        fields.forEach(function (x) { if (x && who === null) who = x[1]; });
        // bar.ta.ema(...)[1]: the answer a bar ago
        var past = got.end >= 0 && src[got.end] === ")" ? after(got.end + 1) : n, head = new RegExp("(^|[^\\w$.])(" + (it || "\\0").replace(/\$/g, "\\$") + "\\s*\\.\\s*ta\\s*)$").exec(src.slice(0, i));
        if (src[past] === "[" && head) index(i - head[2].length, past, "__was(\"" + line + ":" + (nth++) + "\",\"" + it + ".ta." + name + "(...)\",", true);
        edits.push({ at: i, end: i + 1 + m[1].length + name.length, text: (prev === "?" ? "." : "") + m[1] + "[__site(\"" + name + "\",\"" + line + ":" + (nth++) + "\"," + (who || "null")
          + fields.map(function (x, a) { return "," + (x && x[1] === who ? "\"" + x[2] + "\"" : (__SERIES_ARGS[name].length && __PIVOTS.indexOf(name) < 0 ? TYPED.test(args[a]) : level(args[a])) ? "\"#\"" : "\"\""); }).join("") + ")]" });
        for (var g = 0; g < m[1].length; g++) if (m[1][g] === "\n") line++;
        i += 1 + m[1].length + name.length; prev = "a"; word = ""; continue;
      }
    }
    if (c === "[" && lastWord === "ta") {         // bar.ta[bar.input.average](bar.close, 20)
      var inside = argsAt(i + 1), call0 = inside.end >= 0 && src[inside.end] === "]" ? after(inside.end + 1) : n;
      if (src[call0] === "(" && inside.texts.length === 1 && inside.texts[0].trim()) {
        var given = argsAt(call0 + 1).texts.slice(0, 3), whose = null, asked = given.map(function (a) { return FIELD.exec(a); });
        asked.forEach(function (x) { if (x && whose === null) whose = x[1]; });
        edits.push({ at: i + 1, end: i + 1, text: "__site(" });
        edits.push({ at: inside.end, end: inside.end, text: ",\"" + line + ":" + (nth++) + "\"," + (whose || "null")
          + asked.map(function (x, a) { return "," + (x && x[1] === whose ? "\"" + x[2] + "\"" : TYPED.test(given[a]) ? "\"#\"" : "\"\""); }).join("") + ")" });
        if (given.length && !QUOTED.test(given[0])) needed = true;
      }
    }
    prev = c; word = ""; i++;
    lastWord = "";
  }
  if (!needed) { __handsValues = aliased; return src; }
  var made = "", done = 0;
  edits.forEach(function (x, q) { x.q = q; });
  edits.sort(function (x, y) { return x.at - y.at || x.q - y.q; });
  edits.forEach(function (x) { made += src.slice(done, x.at) + x.text; done = Math.max(done, x.end); });
  return made + src.slice(done);
}
// ⭐⭐ (2026-12-24) THE LONGEST WINDOW THIS RUN ASKED FOR THAT IS LONGER THAN THE CHART (a 200-bar average on 120 bars): it has no value on
// any bar here, whatever the script does. The run says how many bars it takes ('meta.reach'), and the chart asks for them
// ('olderBars.js'). ⛔ Counted against ALL the bars, never against this one's place: a window that only starts later is not short.
var __reach = 0;
function __longer(len) { if (len > __n && len > __reach && isFinite(len)) __reach = len; }
function __window(src, len, j) {
  len = Math.floor(len);
  if (!(len >= 1)) throw new Error("a length must be a whole number of at least 1");
  if (j - len + 1 < 0) { __longer(len); return null; }
  var out = new Array(len);
  for (var k = 0; k < len; k++) { var v = __at(src, j - len + 1 + k); if (v === null) return null; out[k] = v; }
  return out;
}
// ⭐ (2026-12-12) the same sum in the same order as over '__window', without building the list: a 170-bar average of a
// 11,588-bar chart took a second, most of it in those lists. null where any bar of the window has no value
var __HOST_TOTAL_SRC = ["open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4"];
var __HOST_TOTAL_LEN_MAX = 4096, __HOST_TOTAL_COLS_MAX = 64;
var __hostTotals = {}, __hostTotalsN = 0;
function __total(src, len, j) {
  len = Math.floor(len);
  if (!(len >= 1)) throw new Error("a length must be a whole number of at least 1");
  if (j - len + 1 < 0) { __longer(len); return null; }
  if (typeof src === "number") { var w = __window(src, len, j); if (!w) return null; var t = 0; for (var q = 0; q < len; q++) t += w[q]; return t; }
  // (2026-12-21) the chart's own prices: their window sums made once by the host, the same sums ('jsRun.js::__uctHostTotals')
  if (__running && len <= __HOST_TOTAL_LEN_MAX && __HOST_TOTAL_SRC.indexOf(src) >= 0 && typeof __uctHostTotals === "function") {
    var key = src + "|" + len, col = __hostTotals[key];
    if (col === undefined && __hostTotalsN < __HOST_TOTAL_COLS_MAX) { col = __hostTotals[key] = new Float64Array(__uctHostTotals(src, len)); __hostTotalsN++; }
    if (col !== undefined) { var hv = col[j]; return hv === undefined || hv !== hv ? null : hv; }
  }
  var a = __src(src), s = 0;
  for (var k = j - len + 1; k <= j; k++) { var v = a[k]; if (typeof v !== "number" || !isFinite(v)) return null; s += v; }
  return s;
}
function __extreme(src, len, j, up) {
  len = Math.floor(len);
  if (!(len >= 1)) throw new Error("a length must be a whole number of at least 1");
  if (j - len + 1 < 0) { __longer(len); return null; }
  if (typeof src === "number") return __num(src);
  var a = __src(src);
  if (len > 8) return __extremeSliding(a, src, len, j, up);
  return __extremeScan(a, len, j, up);
}
function __extremeScan(a, len, j, up) {
  var m = null;
  for (var k = j - len + 1; k <= j; k++) { var v = a[k]; if (typeof v !== "number" || !isFinite(v)) return null; if (m === null || (up ? v > m : v < m)) m = v; }
  return m;
}
// ⭐ (2026-12-21) percentrank over a long window, without walking it on every bar: the finished bars' values in the window,
// kept sorted (each bar adds the newest and drops the oldest, by binary search and the engine's own splice), and the count
// at or below this bar's value read by one more search. The window is the 'len' bars BEFORE this one, all finished, so a
// value set later on this bar is not in it. A window that begins at bar 0 is kept apart from any fixed length (it only
// grows). Asked out of order, or should a dropped value not be found, it walks.
var __rankMemo = Object.create(null);
function __lowerBound(s, x) { var lo = 0, hi = s.length; while (lo < hi) { var mid = (lo + hi) >> 1; if (s[mid] < x) lo = mid + 1; else hi = mid; } return lo; }
function __upperBound(s, x) { var lo = 0, hi = s.length; while (lo < hi) { var mid = (lo + hi) >> 1; if (s[mid] <= x) lo = mid + 1; else hi = mid; } return lo; }
function __rankScan(a, len, j, cur) {
  var n = 0;
  for (var k = j - len; k < j; k++) { var v = a[k]; if (typeof v === "number" && isFinite(v) && v <= cur) n++; }
  return 100 * n / len;
}
function __rankSliding(a, src, len, j, cur) {
  var lo = j - len, hi = j - 1, key = src + "|" + (lo === 0 ? "all" : len), m = __rankMemo[key];
  if (!m || m.a !== a || m.hi > hi || m.lo > lo || hi - m.hi > len) m = __rankMemo[key] = { a: a, lo: lo, hi: lo - 1, s: [] };
  var s = m.s, v;
  while (m.hi < hi) { v = a[++m.hi]; if (typeof v === "number" && isFinite(v)) s.splice(__lowerBound(s, v), 0, v); }
  while (m.lo < lo) {
    v = a[m.lo++];
    if (typeof v !== "number" || !isFinite(v)) continue;
    var at = __lowerBound(s, v);
    if (s[at] !== v) { delete __rankMemo[key]; return null; }
    s.splice(at, 1);
  }
  return 100 * __upperBound(s, cur) / len;
}
// ⭐ (2026-12-22) does every bar of a series from lo to j have a value? The finished bars are looked at once per series and
// the last one with none remembered, so a window's sums need no check per bar. This bar is read when asked (a program may
// bar.set it after). Asked out of order, or further back than was looked at, it looks again from lo. (A series the library
// fills only when asked, __series, is filled from bar 0 without a skip: where this bar has a value, every bar before it is filled too.)
var __gapMemo = Object.create(null);
function __noGap(a, src, lo, j) {
  var v = a[j];
  if (typeof v !== "number" || !isFinite(v)) return false;
  var m = __gapMemo[src];
  if (!m || m.a !== a || m.i > j - 1 || m.from > lo || m.i < lo - 1) m = __gapMemo[src] = { a: a, from: lo, i: lo - 1, bad: -1 };
  while (m.i < j - 1) { v = a[++m.i]; if (typeof v !== "number" || !isFinite(v)) m.bad = m.i; }
  return m.bad < lo;
}
// ⭐ (2026-12-22) the window's values in order (percentile, median) without sorting it on every bar: { s, at, cur }, read by
// __nth. s is the finished bars' values, sorted, each bar adding the newest and dropping the oldest; this bar's own value
// is never put in it (it may be set again), only the place it would take. Equal values stand oldest first, as the stable
// sort left them (0 and -0 are equal and not the same). Behind by more than an eighth of the window, it sorts afresh.
// At most 64 windows are held: a length that changes on every bar would otherwise keep one for each length it ever had.
var __sortedMemo = Object.create(null), __sortedN = 0, __SORTED_MAX = 64;
function __byValue(a, b) { return a - b; }
function __sortedWindow(src, len, j) {
  var lo = j - len + 1, hi = j - 1, w;
  if (len <= 8 || lo < 0 || typeof src === "number") { w = __window(src, len, j); return w ? { s: w.sort(__byValue), at: len, cur: 0 } : null; }
  var a = __src(src);
  if (!__noGap(a, src, lo, j)) return null;
  var key = src + "|" + (lo === 0 ? "all" : len), m = __sortedMemo[key], s, v;
  if (!m || m.a !== a || m.hi > hi || m.lo > lo || hi - m.hi > (len >> 3) + 1) {
    if (!m && ++__sortedN > __SORTED_MAX) { __sortedMemo = Object.create(null); __sortedN = 1; }
    m = __sortedMemo[key] = { a: a, lo: lo, hi: hi, s: a.slice(lo, j).sort(__byValue) };
  }
  s = m.s;
  while (m.hi < hi) { v = a[++m.hi]; s.splice(__upperBound(s, v), 0, v); }
  while (m.lo < lo) s.splice(__lowerBound(s, a[m.lo++]), 1);
  return { s: s, at: __upperBound(s, a[j]), cur: a[j] };
}
function __nth(w, k) { return k < w.at ? w.s[k] : k === w.at ? w.cur : w.s[k - 1]; }
// ⭐ (2026-12-21) highest / lowest over a long window, without walking it on every bar: the finished bars' extremes in a
// queue kept per series and length (a later bar that beats an earlier one retires it; a value equal to the front stays
// behind it, so the front is the FIRST extreme, as the walk returns). This bar's value is read when asked (a program may
// bar.set it after), and the window has no value where any bar in it has none. Asked out of order, it walks.
// (2026-12-21) A window that begins at bar 0 ('bar.ta.highest(x, bar.index + 1)', an all-time high: its length grows with
// every bar) is one queue whose front never retires, kept apart from any fixed length: keyed by its length, it was a new
// queue on every bar, walked from the first bar (Deepvue #754 on 18,747 5m bars: 23 s).
var __extMemo = Object.create(null);
// ⭐⭐ (2027-01-01, multi_part-013: four anchored VWAPs on a 5 minute chart were stopped for too much work) WHERE THE WINDOW'S
// EXTREME IS, FOR ANY LENGTH, and for one that changes on every bar. One record per series and side: the finished bars no
// later bar has matched or beaten, oldest first, so their values only fall (rise). The extreme of bars lo to j - 1 is the
// first of them at or after lo, found by halving; where values are equal it is the latest. This bar's own value is read when
// asked. Returns its bar index, null where a bar of the window has no value, or -1 when asked out of order (the caller walks).
var __extAt = Object.create(null), __extLens = Object.create(null), __EXT_LENS_MAX = 24;
function __extremeIndex(a, src, lo, j, up) {
  var key = (up ? "H|" : "L|") + src, m = __extAt[key], v;
  if (!m || m.a !== a) m = __extAt[key] = { a: a, i: -1, s: [], bad: -1 };
  if (m.i > j - 1) return -1;
  while (m.i < j - 1) {
    v = a[++m.i];
    if (typeof v !== "number" || !isFinite(v)) { m.bad = m.i; m.s = []; continue; }
    while (m.s.length && (up ? a[m.s[m.s.length - 1]] <= v : a[m.s[m.s.length - 1]] >= v)) m.s.pop();
    m.s.push(m.i);
  }
  var cur = a[j];
  if (typeof cur !== "number" || !isFinite(cur) || m.bad >= lo) return null;
  var p = 0, q = m.s.length;
  while (p < q) { var mid = (p + q) >> 1; if (m.s[mid] < lo) p = mid + 1; else q = mid; }
  if (p === m.s.length) return j;
  return (up ? a[m.s[p]] > cur : a[m.s[p]] < cur) ? m.s[p] : j;
}
function __extremeSliding(a, src, len, j, up) {
  var side = (up ? "H|" : "L|") + src, key = side + "|" + (j - len + 1 === 0 ? "all" : len), m = __extMemo[key];
  if (!m && (__extLens[side] = (__extLens[side] || 0) + 1) > __EXT_LENS_MAX) {
    var at = __extremeIndex(a, src, j - len + 1, j, up);
    return at === null ? null : at < 0 ? __extremeScan(a, len, j, up) : a[at];
  }
  if (!m || m.a !== a) m = __extMemo[key] = { a: a, i: -1, dq: [], head: 0, bad: -1 };
  if (m.i > j - 1) return __extremeScan(a, len, j, up);
  while (m.i < j - 1) {
    var t = ++m.i, v = a[t];
    if (typeof v !== "number" || !isFinite(v)) { m.bad = t; m.dq = []; m.head = 0; continue; }
    var dq = m.dq;
    while (dq.length > m.head && (up ? a[dq[dq.length - 1]] < v : a[dq[dq.length - 1]] > v)) dq.pop();
    dq.push(t);
  }
  var cur = a[j];
  if (typeof cur !== "number" || !isFinite(cur)) return null;
  var lo = j - len + 1;
  if (m.bad >= lo) return null;
  while (m.head < m.dq.length && m.dq[m.head] < lo) m.head++;
  if (m.head > 4096) { m.dq = m.dq.slice(m.head); m.head = 0; }
  if (m.head >= m.dq.length) return cur;
  var best = a[m.dq[m.head]];
  return up ? (cur > best ? cur : best) : (cur < best ? cur : best);
}
// ⭐ (2026-12-22) a window's mean. Equal values' mean is that value exactly: their sum over their count may round off it, and
// a flat price then stood a "deviation" of 1e-14 from its own average (a z-score of 1, a CCI of 66.7, a correlation of 414)
function __flat(a, from, len) { var v = a[from], k = from + len - 1; while (k > from && a[k] === v) k--; return k === from; }
function __mean(w) { var n = w.length, m = 0; for (var k = 0; k < n; k++) m += w[k]; return __flat(w, 0, n) ? w[0] : m / n; }
function __sma(src, len, j) { var s = __total(src, len, j); return s === null ? null : s / Math.floor(len); }
// ⭐⭐ (2026-12-22) THE ONE PLACE A PORTED DEEPVUE PROGRAM'S HELPERS ANSWER OTHERWISE than a script written for this site,
// whose helpers are TradingView's as measured (closedTable.json, tests/fixtures/vendor/divergences.json). True while the
// program running is a ported one. Both were measured on Deepvue's own chart (2026-12-22, one stock, daily bars):
//   1. hma: its last average is round(sqrt(len)) long (TradingView: the floor)
//   2. rsi with no loss in its average, a price that never moved or only rose, has no value (TradingView: 100)
// ⛔ A MISSING VALUE IS NOT ONE OF THEM, on purpose. There the same measurement found that Deepvue counts it as a price of
// 0, so an average falls towards zero and climbs back over its length. No author meant that line. Both sides carry on from
// the average before the gap, as TradingView does; the restart this side had until then matched neither chart.
function __portedAnswers() { return __dvMade !== null && __def === __dvMade; }
// a recursive average, caught up over every bar to j: alpha * x + (1 - alpha) * the average before, seeded by the mean of
// the first 'len' values there are. A bar with no value has no average and changes nothing: the next one carries on
function __recursive(kind, src, len, alpha, j) {
  var key = kind + "|" + src + "|" + len;
  var m = __memo[key];
  if (!m) { m = __memo[key] = { i: -1, v: null, vals: [], n: 0, sum: 0 }; }
  while (m.i < j) {
    var t = m.i + 1;
    var x = __at(src, t);
    var v = null;
    if (m.v !== null) { if (x !== null) v = m.v = alpha * x + (1 - alpha) * m.v; }
    else {
      var need = Math.floor(len);
      if (!(need >= 1)) throw new Error("a length must be a whole number of at least 1");
      __longer(need);
      if (x !== null) { m.sum += x; if (++m.n === need) v = m.v = m.sum / need; }
    }
    m.vals[t] = v; m.i = t;
  }
  return __num(m.vals[j]);
}
// (2026-12-29) a helper that takes a length alone, handed a price first: the price was taken for the length
function __lengthOnly(name, args) {
  if (args.length > 1 && typeof args[0] === "number" && Math.floor(args[0]) !== args[0]) throw new Error("bar.ta." + name + "(len) takes the length alone: it reads the bar's own prices");
}
var __ta = {
  sma: function (src, len) { return __sma(src, len, __i); },
  ema: function (src, len) { return __recursive("ema", src, len, 2 / (len + 1), __i); },
  rma: function (src, len) { return __recursive("rma", src, len, 1 / len, __i); },
  wma: function (src, len) { var w = __window(src, len, __i); if (!w) return null; var s = 0, d = 0; for (var k = 0; k < w.length; k++) { s += w[k] * (k + 1); d += k + 1; } return s / d; },
  sum: function (src, len) { return __total(src, len, __i); },
  highest: function (src, len) { return __extreme(src, len, __i, true); },
  lowest: function (src, len) { return __extreme(src, len, __i, false); },
  stdev: function (src, len) { var w = __window(src, len, __i); if (!w) return null; var m = __mean(w), s = 0; for (var k2 = 0; k2 < w.length; k2++) s += (w[k2] - m) * (w[k2] - m); return Math.sqrt(s / w.length); },
  change: function (src, k) {
    k = k === undefined ? 1 : k;
    // (2026-12-22) as bar.past: a count below zero read bars AHEAD
    if (k < 0) __refuse("script:past-ahead", "bar.ta.change(" + JSON.stringify(src) + ", " + k + ") counts " + (-k) + " bars AHEAD: a count is bars BACK, 1 for the bar before, never negative (no look-ahead)");
    __longer(k + 1);
    var a = __at(src, __i), b = __at(src, __i - k); return a === null || b === null ? null : a - b; },
  rsi: function (src, len) {
    __series("__up|" + src, function (j) { var a = __at(src, j), b = __at(src, j - 1); return a === null || b === null ? null : Math.max(a - b, 0); });
    __series("__dn|" + src, function (j) { var a = __at(src, j), b = __at(src, j - 1); return a === null || b === null ? null : Math.max(b - a, 0); });
    var u = __recursive("rma", "__up|" + src, len, 1 / len, __i), d = __recursive("rma", "__dn|" + src, len, 1 / len, __i);
    if (u === null || d === null) return null;
    if (d === 0) return __portedAnswers() ? null : 100;      // no loss is 100, a price that never moved too
    return 100 - 100 / (1 + u / d);
  },
  tr: function () { var h = __at("high", __i), l = __at("low", __i), pc = __at("close", __i - 1); if (h === null || l === null) return null; return pc === null ? h - l : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); },
  atr: function (len) { __lengthOnly("atr", arguments); __series("__tr", function (j) { var h = __at("high", j), l = __at("low", j), pc = __at("close", j - 1); if (h === null || l === null) return null; return pc === null ? h - l : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); }); return __recursive("rma", "__tr", len, 1 / len, __i); },
  crossover: function (a, b, id) { var p = __crossPair(a, b, id); return p !== null && p[0] > p[1] && p[2] <= p[3]; },
  crossunder: function (a, b, id) { var p = __crossPair(a, b, id); return p !== null && p[0] < p[1] && p[2] >= p[3]; },
  macd: function (src, fast, slow, sig) {
    fast = fast || 12; slow = slow || 26; sig = sig || 9;
    var key = "__macd|" + src + "|" + fast + "|" + slow;
    __series(key, function (j) { var f = __recursive("ema", src, fast, 2 / (fast + 1), j), s = __recursive("ema", src, slow, 2 / (slow + 1), j); return f === null || s === null ? null : f - s; });
    var m = __num(__S[key][__i]); var sg = __recursive("ema", key, sig, 2 / (sig + 1), __i);
    return { macd: m, signal: sg, hist: m === null || sg === null ? null : m - sg };
  },
  bb: function (src, len, mult) {
    mult = mult === undefined ? 2 : mult; var b = __sma(src, len, __i); var w = __window(src, len, __i);
    if (b === null || !w) return { basis: null, upper: null, lower: null };
    var s = 0; for (var k = 0; k < w.length; k++) s += (w[k] - b) * (w[k] - b); var d = Math.sqrt(s / w.length) * mult;
    return { basis: b, upper: b + d, lower: b - d };
  },
  stoch: function (len) {
    // (2026-12-29) Pine's ta.stoch(source, high, low, length); a price taken for the length answered a wrong number
    if (arguments.length >= 4) {
      var top = __extreme(arguments[1], arguments[3], __i, true), low = __extreme(arguments[2], arguments[3], __i, false), at = __at(arguments[0], __i);
      return top === null || low === null || at === null || top === low ? null : 100 * (at - low) / (top - low);
    }
    __lengthOnly("stoch", arguments);
    var hh = __window("high", len, __i), ll = __window("low", len, __i), c0 = __at("close", __i);
    if (!hh || !ll || c0 === null) return null; var hi = Math.max.apply(null, hh), lo = Math.min.apply(null, ll);
    return hi === lo ? null : 100 * (c0 - lo) / (hi - lo);
  },
  wpr: function (len) {
    __lengthOnly("wpr", arguments);
    var hh = __window("high", len, __i), ll = __window("low", len, __i), c0 = __at("close", __i);
    if (!hh || !ll || c0 === null) return null; var hi = Math.max.apply(null, hh), lo = Math.min.apply(null, ll);
    return hi === lo ? null : -100 * (hi - c0) / (hi - lo);
  },
  cci: function (len) {
    var of = "hlc3"; if (arguments.length >= 2) { of = arguments[0]; len = arguments[1]; }     // (2026-12-29) Pine's cci(source, length)
    var w = __window(of, len, __i); if (!w) return null; var m = __mean(w);
    var dev = 0; for (var k2 = 0; k2 < w.length; k2++) dev += Math.abs(w[k2] - m); dev /= w.length;
    return dev === 0 ? null : (w[w.length - 1] - m) / (0.015 * dev);
  },
  obv: function () {
    var key = "__obv"; var a = __S[key];
    if (!a) { a = __S[key] = []; a.__filled = -1; }
    while (a.__filled < __i) {
      var j = a.__filled + 1, c0 = __at("close", j), c1 = __at("close", j - 1), v0 = __at("volume", j);
      var prev = j === 0 ? 0 : a[j - 1];
      a[j] = j === 0 || c0 === null || c1 === null || v0 === null || prev === null ? (j === 0 ? 0 : prev) : prev + (c0 > c1 ? v0 : c0 < c1 ? -v0 : 0);
      a.__filled = j;
    }
    return a[__i];
  },
  barssince: function (name) { var a = __src(name); for (var j = __i; j >= 0; j--) { if (a[j]) return __i - j; } return null; },
  // ⭐⭐ (2026-12-03, frontier F022) A PERIOD'S RETURN IS FROM THE PRIOR PERIOD'S LAST CLOSE: a seasonality table that
  // measured each month from its first close to its last dropped the first session's move. The percent change from the
  // last close of the previous New York week / month / quarter / year to this bar's close (on a period's last bar, the
  // whole period's return); null in the chart's first period. Pure in the history: one forward pass, kept per unit.
  // ⭐⭐ (2026-12-22, set x X051: "monthly returns heatmap" on a weekly chart: January from Friday 27 December to Friday
  // 31 January) with k, a period counted back from the one this bar is in, from true closes: see __periodBack
  periodReturn: function (unit, k) {
    var keyOf = __PERIOD_KEYS[unit];
    if (!keyOf) throw new Error("bar.ta.periodReturn(unit): unit is 'W', 'M', 'Q' or 'Y', not " + JSON.stringify(unit));
    if (k !== undefined && k !== null) return __periodBack(unit, k);
    var m = __memo["__period|" + unit];
    if (!m) { m = __memo["__period|" + unit] = { i: -1, key: null, ends: [] }; }
    while (m.i < __i) {
      var t = m.i + 1, s0 = __sessionAt ? __sessionAt(t) : null, k = s0 ? keyOf(s0.day) : null;
      m.ends[t] = t === 0 ? -1 : (k !== null && m.key !== null && k !== m.key ? t - 1 : m.ends[t - 1]);
      if (k !== null) m.key = k;
      m.i = t;
    }
    // the prior period's LAST close: its last bar that has one (a bar with no close is walked past, never read as 0)
    var e = m.ends[__i], c0 = __at("close", __i), c1 = null;
    while (e >= 0 && c1 === null) { c1 = __at("close", e); e -= 1; }
    // (2026-12-31) an intraday chart that starts after the period did, with the daily bars declared: from those
    if (c1 === null && __readsSupplied !== null && __tfs.indexOf("D") >= 0 && __dvResolution().isintraday) return __periodOnDays(unit, 0);
    return c0 === null || c1 === null || c1 === 0 ? null : (c0 / c1 - 1) * 100;
  }
};
// the New York session of bar j (set by each run: __session), for a helper that splits periods
var __sessionAt = null;
// a period's key from a session's day ("2026-11-27"): the week is the one starting on its Monday
var __PERIOD_KEYS = {
  W: function (day) { var y = +day.slice(0, 4), mo = +day.slice(5, 7), d = +day.slice(8, 10); var ms = Date.UTC(y, mo - 1, d); var wd = new Date(ms).getUTCDay(); return new Date(ms - ((wd + 6) % 7) * 86400000).toISOString().slice(0, 10); },
  M: function (day) { return day.slice(0, 7); },
  Q: function (day) { return day.slice(0, 4) + "Q" + Math.floor((+day.slice(5, 7) - 1) / 3); },
  Y: function (day) { return day.slice(0, 4); }
};
// ⭐⭐ (2026-12-22, set x X051) THE DAYS INSIDE BAR t, oldest first: [[New York day, close], ...]. A week does not end when its month
// does, so a period is measured on a weekly (or monthly) chart from the bar's days, where the program declares 'D' (the days
// bar.intrabars('D') reads): [] where they are not held. null on any other chart, or with no 'D': there a bar is one close
function __daysIn(t) {
  var r = __dvResolution();
  if (!(r.isweekly || r.ismonthly) || __readsSupplied === null || __tfs.indexOf("D") < 0) return null;
  var cs = __readCol("", "D", "close[]", 0)[t] || [], ts = __readCol("", "D", "time[]", 0)[t] || [];
  return cs.length === ts.length ? cs.map(function (c, j) { return [__isoDay(ts[j]), __num(c)]; }) : [];
}
function __ownClose(t) { var s = __sessionAt ? __sessionAt(t) : null; return [s ? s.day : null, __at("close", t)]; }
// a period as a number that counts up by one, so "k before" is a subtraction
var __PERIOD_NOS = {
  W: function (day) { return Math.floor((Date.parse(day + "T00:00:00Z") / 86400000 + 3) / 7); },
  M: function (day) { return +day.slice(0, 4) * 12 + +day.slice(5, 7) - 1; },
  Q: function (day) { return +day.slice(0, 4) * 4 + Math.floor((+day.slice(5, 7) - 1) / 3); },
  Y: function (day) { return +day.slice(0, 4); }
};
// bar.ta.periodReturn(unit, k): k 1 is the last FINISHED period, 2 the one before; 0 the one this bar is in, so far. The
// percent change from the close that ended the period before it to the close that ended it. ⛔ 'D' is declared on every chart,
// not only on the weekly one that needs it: a program built on a daily chart is opened on a weekly one later. null for a
// period the chart does not hold whole: its first one, or one with a bar whose days are not held.
function __periodBack(unit, k) {
  var who = "bar.ta.periodReturn(" + JSON.stringify(unit) + ", " + JSON.stringify(k) + ")";
  if (typeof k !== "number" || Math.floor(k) !== k || k < 0) throw new Error(who + ": k counts periods back, a whole number: 1 for the last finished one, 0 for the one this bar is in");
  __tfOf("D", who);
  if (__readsSupplied === null) return null;
  if (__dvResolution().isintraday) return __periodOnDays(unit, k);
  var noOf = __PERIOD_NOS[unit], m = __memo["__periodEnds|" + unit];
  if (!m) m = __memo["__periodEnds|" + unit] = { i: -1, end: Object.create(null) };
  for (; m.i < __i; m.i++) {
    var own = __ownClose(m.i + 1), days = __daysIn(m.i + 1);
    if (days && !days.length) { if (own[0] !== null) m.end[noOf(own[0])] = null; continue; }
    (days || [own]).forEach(function (x) { if (x[0] !== null && x[1] !== null) m.end[noOf(x[0])] = x[1]; });
  }
  var day = __ownClose(__i)[0];
  if (day === null) return null;
  var at = noOf(day) - k, b = m.end[at], a = m.end[at - 1];
  return typeof a !== "number" || typeof b !== "number" || a === 0 ? null : (b / a - 1) * 100;
}
// ⭐⭐ (2026-12-31, multi_timeframe-029: a performance table on a 5-minute chart, year to date "n/a") THE SAME ON AN INTRADAY
// CHART, off the daily bars: the chart itself opens with a few weeks of minutes. A period ends on its last day BEFORE the
// bar's own, and the one the bar is in ends, so far, on the bar's close.
function __periodOnDays(unit, k) {
  var tm = __readCol("", "D", "time", "raw"), cl = __readCol("", "D", "close", "raw"), noOf = __PERIOD_NOS[unit];
  var s = __sessionAt ? __sessionAt(__i) : null, now = __at("close", __i);
  if (!s || now === null) return null;
  var m = __memo["__periodDays|" + unit];
  if (!m) m = __memo["__periodDays|" + unit] = { at: 0, end: Object.create(null) };
  for (; m.at < tm.length; m.at++) {
    var d = __isoDay(tm[m.at]);
    if (d !== null && d >= s.day) break;
    if (d !== null) m.end[noOf(d)] = __num(cl[m.at]);
  }
  var no = noOf(s.day) - k, b = k === 0 ? now : m.end[no], a = m.end[no - 1];
  return typeof a !== "number" || typeof b !== "number" || a === 0 ? null : (b / a - 1) * 100;
}
// a helper's own derived series, filled for every bar up to the current one (pure in j)
function __series(name, f) {
  var a = __S[name];
  if (!a) { a = __S[name] = []; a.__filled = -1; }
  while (a.__filled < __i) { a.__filled += 1; a[a.__filled] = f(a.__filled); }
}
// ⭐⭐ (2026-11-29, hidden set H13) THE EXCHANGE'S SESSION, NOT THE UTC DATE. A script that split sessions by the UTC
// date put a New York evening in the next day. bar.session is the New York trading day, worked out here (QuickJS has
// no time zones): US Eastern is UTC-5, and UTC-4 from the second Sunday of March 02:00 to the first Sunday of
// November 02:00. Bars a day or longer are stamped at UTC midnight of their trading date, so their day IS that date.
function __usDst(ms) {
  var y = new Date(ms).getUTCFullYear();
  var m = new Date(Date.UTC(y, 2, 1)).getUTCDay(), nv = new Date(Date.UTC(y, 10, 1)).getUTCDay();
  var start = Date.UTC(y, 2, 1 + ((7 - m) % 7) + 7, 7), end = Date.UTC(y, 10, 1 + ((7 - nv) % 7), 6);
  return ms >= start && ms < end;
}
function __pad2(x) { return x < 10 ? "0" + x : "" + x; }
// ⭐ (2026-12-13, set d stats_table-D007) opens: THIS BAR HOLDS THE 09:30 OPEN, read off its span [minute, minute +
// barMin), never off its stamp. An extended-hours hourly chart is stamped on the clock hour, so its opening bar is the
// 09:00 bar (09:00 to 10:00) and no bar starts at 09:30; a regular-hours one stamps it 09:30. A script that found the
// open by minute === 570 counted no session on the first. (regular stays the stamp's: the 09:00 bar is not regular.)
function __sessionOf(ms, daily, barMin) {
  if (typeof ms !== "number" || !isFinite(ms)) return null;
  var d = new Date(daily ? ms : ms + (__usDst(ms) ? -4 : -5) * 3600000);
  var minute = daily ? null : d.getUTCHours() * 60 + d.getUTCMinutes(), wd = d.getUTCDay();
  var weekday = wd >= 1 && wd <= 5, span = barMin > 0 && isFinite(barMin) ? barMin : 1;
  return { day: d.getUTCFullYear() + "-" + __pad2(d.getUTCMonth() + 1) + "-" + __pad2(d.getUTCDate()), minute: minute,
           weekday: wd, regular: daily ? true : (weekday && minute >= 570 && minute < 960),
           opens: daily ? true : (weekday && minute <= 570 && 570 < minute + span) };
}
// ⭐⭐ (2026-12-13) A SESSION WINDOW, Pine's time(timeframe.period, "0930-1600:23456", tz): "HHMM-HHMM" with optional days
// (Pine's digits, 1 is Sunday ... 7 is Saturday). A window whose end is not after its start runs past midnight. The zone is
// New York (the default), or UTC / GMT with an optional whole-hour offset ("UTC+1", "GMT-5"); any other zone is refused by
// name, never guessed. On a daily or longer chart a bar is in the window when its weekday is one of the window's days.
var __SESSION_RX = /^(\d{2})(\d{2})-(\d{2})(\d{2})(?::([1-7]{1,7}))?$/;
function __sessionSpec(spec, who) {
  var m = typeof spec === "string" ? __SESSION_RX.exec(spec.trim()) : null;
  var a = m ? +m[1] * 60 + +m[2] : -1, b = m ? +m[3] * 60 + +m[4] : -1;
  if (!m || +m[1] > 24 || +m[3] > 24 || +m[2] > 59 || +m[4] > 59 || a > 1440 || b > 1440) {
    throw new Error(who + ": a session is \"HHMM-HHMM\" with optional days (\"0930-1600\", \"1800-0200:23456\"), not " + JSON.stringify(spec));
  }
  var days = null;
  if (m[5]) { days = []; for (var q = 0; q < m[5].length; q++) days.push(+m[5].charAt(q) - 1); }
  return { from: a, to: b, days: days };
}
function __zoneOffset(tz, who) {
  if (tz === undefined || tz === null || tz === "" || tz === "America/New_York" || tz === "exchange") return null;
  var z = /^(?:UTC|GMT|Etc\/UTC)(?:([+-])(\d{1,2}))?$/.exec(String(tz).trim());
  if (!z || (z[2] && +z[2] > 14)) throw new Error(who + ": the zone is New York (the default) or UTC / GMT with a whole-hour offset (\"UTC+1\"), not " + JSON.stringify(tz));
  return z[2] ? (z[1] === "-" ? -1 : 1) * +z[2] * 60 : 0;
}
function __inSession(ms, ny, daily, spec, tz) {
  var who = "bar.inSession(" + JSON.stringify(spec) + (tz === undefined ? "" : ", " + JSON.stringify(tz)) + ")";
  var w = __sessionSpec(spec, who), off = __zoneOffset(tz, who), minute, wd;
  if (off === null) { if (!ny) return null; minute = ny.minute; wd = ny.weekday; }
  else { var d = new Date(ms + off * 60000); minute = daily ? null : d.getUTCHours() * 60 + d.getUTCMinutes(); wd = d.getUTCDay(); }
  if (w.days && w.days.indexOf(wd) < 0) return false;
  if (minute === null || daily) return true;
  return w.from < w.to ? minute >= w.from && minute < w.to : minute >= w.from || minute < w.to;
}
// ⭐⭐ (2026-11-30, gap #1) one read's column, asked of the host once and kept: "<SYMBOL>|<TF>|<field>"
var __readCols = Object.create(null);
var __readsPending = false;
var __readEnds = Object.create(null);   // (2026-12-22) symbol -> how many daily bars came before each bar's own day (__dvDaysAt)
var __readsSupplied = null;   // {symbols, timeframes} the host supplies this run, or null (a check run: every read is null)
var __readFast = Object.create(null);   // __readAt's columns, by symbol, timeframe, field and periods back
function __readCol(sym, tf, field, back) {
  // (2026-12-20) back "now": the day the bar is inside (a Deepvue daily read on an intraday chart, scriptReads.js::READ_INSIDE)
  var key = sym + "|" + tf + "|" + field + (back === "now" ? "|now" : back === "raw" ? "|raw" : back > 0 ? "|" + back : "");
  if (key in __readCols) return __readCols[key];
  var r = JSON.parse(__hostRead(key));
  // (2026-12-13) a read the host has not computed yet: this bar asks for every read it needs, then the run stops
  // (__run, at the bar's end) and is run again with them, so one round gathers a bar's reads (never one read a round)
  if (r && r.pending) __readsPending = true;
  if (!r || !Array.isArray(r.v)) throw new Error("UCT-READ-REFUSED: " + (sym || "the chart") + (tf ? " at " + tf : "") + " was not computed");
  __readCols[key] = r.v;
  if (Array.isArray(r.ends)) __readEnds[sym] = r.ends;
  return r.v;
}
var __READ_FIELDS = ["open", "high", "low", "close", "volume"];
var __READ_BACK_MAX = 260;   // crossContext.json::scriptReadBackMax (held equal by jsLaneTfBack.test.js)
// (2026-12-13) the helpers bar.tfTa computes on a higher timeframe: crossContext.json::scriptReadHelpers, the same table
// (held equal by jsLaneTfTa.test.js); "src" takes a source and a length, "len" a length
var __READ_HELPERS = { sma: "src", ema: "src", rma: "src", wma: "src", hma: "src", rsi: "src", highest: "src", lowest: "src",
  stdev: "src", percentrank: "src", atr: "len", adx: "len", cci: "len", mfi: "len" };
var __READ_HELPER_LEN_MAX = 500;
function __tfTa(code, name, a, b, inside, back) {
  var f = __tfOf(code, "bar.tfTa");
  if (!f) throw new Error("bar.tfTa needs a timeframe from the indicator's timeframes list");
  var kind = Object.prototype.hasOwnProperty.call(__READ_HELPERS, name) ? __READ_HELPERS[name] : null;
  if (!kind) throw new Error("bar.tfTa computes " + Object.keys(__READ_HELPERS).join(", ") + " on a higher timeframe, not " + JSON.stringify(name));
  var src = kind === "src" ? (a === undefined ? "close" : a) : null, len = kind === "src" ? b : a;
  // (2026-12-21) the call's own name is spelled only for a refusal: it was built on every call, every bar
  var who = function () { return "bar.tfTa(" + JSON.stringify(f) + ", " + JSON.stringify(name) + (kind === "src" ? ", " + JSON.stringify(src) : "") + ", " + JSON.stringify(len) + ")"; };
  if (src !== null && __BUILTIN.indexOf(src) < 0) throw new Error(who() + ": the source is one of " + __BUILTIN.join(", ") + " (a higher timeframe's own bars)");
  if (typeof len !== "number" || Math.floor(len) !== len || len < 1 || len > __READ_HELPER_LEN_MAX) throw new Error(who() + ": the length is a whole number from 1 to " + __READ_HELPER_LEN_MAX);
  // ⭐⭐ (2027-01-02, tfresh-025) k closed periods before the last one, as bar.tf reads them: on a chart of five sessions a weekly
  // average has one value or two, so its direction kept in bar.state never showed
  var ago = back === undefined || back === null ? 0 : back;
  if (typeof ago !== "number" || Math.floor(ago) !== ago || ago < 0 || ago > __READ_BACK_MAX) {
    __refuse("script:tf-back", who() + ": the count back after the length is a whole number from 0 (the last closed one) to " + __READ_BACK_MAX);
  }
  if (__readsSupplied === null) return null;
  return __num(__readCol("", f, name + "(" + (src !== null ? src + "," : "") + len + ")", inside === true && (f === "D" || f === "W" || f === "M") ? "now" : ago)[__i]);
}
// ⭐⭐ (2026-12-21, set n capability-N134: "list every distribution day of the last 25 sessions: its date, ...") THE DATE OF
// A FINISHED DAY. bar.tf('D', 'day', k) is the day ("2026-12-04", as bar.session.day spells it) whose values
// bar.tf('D', src, k) reads, and bar.tf('D', 'time', k) that day's time (ms, a daily bar's bar.time). ⚰️ A script had the
// values of 25 finished days and no date for them, so it collected days from the chart's own sessions in bar.state: the
// member's 5 minute chart opens with 960 bars (five sessions), and 8 of 9 dates in the table read n/a. Below a day the
// date comes off the daily frame's own times (the |D|time|raw read both hosts answer), placed as the daily read is: the
// last day before the bar's own session, then k before it. On a daily chart it is the chart's own bar k back. A day whose
// close the read does not give (not held, not yet final) has no date either, so a date never names another day's values.
var __dayList = null;   // the daily frame's days, oldest first, spelled once a run
function __isoDay(ms) { return typeof ms === "number" && isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null; }
function __dayAt(src, back, own) {
  if (__readsSupplied === null) return null;
  // both reads are asked before either is judged, so one round gathers them (a read not sent yet stops the run there)
  var cl = __readAt("", "D", "close", back), raw = own ? null : __readCol("", "D", "time", "raw"), ms = null;
  if (cl === null) return null;
  if (own) {
    ms = __i - back >= 0 ? own[__i - back] : null;
  } else {
    if (!__dayList || __dayList.length !== raw.length) __dayList = raw.map(__isoDay);
    var s = __sessionAt ? __sessionAt(__i) : null;
    if (!s) return null;
    var lo = 0, hi = __dayList.length - 1, at = -1;
    while (lo <= hi) {   // the last day before this bar's own session (days are oldest first)
      var mid = (lo + hi) >> 1, d = __dayList[mid];
      if (d !== null && d < s.day) { at = mid; lo = mid + 1; } else hi = mid - 1;
    }
    ms = at - back >= 0 ? raw[at - back] : null;
  }
  if (typeof ms !== "number" || !isFinite(ms)) return null;
  return src === "time" ? ms : __isoDay(ms);
}
// ⭐⭐ (2026-12-22, dev ask multi_timeframe-D004: "the most recent confirmed weekly pivot high": the build read
// bar.tf('W', 'time') and stopped) THE START OF A FINISHED WEEK OR MONTH: the period whose values bar.tf('W', src, k) reads
// (the last finished one, k before it), as its calendar start: Monday, or the 1st (ms, or its date as text for 'day').
// ⛔ The calendar's, not the first session's: our weekly bars are stamped on their last day, so a weekly chart could not
// say which day a holiday week opened on. The hosts place it exactly as they place the close (the |W|time read), and a
// period whose close the read does not give has no date.
function __periodAt(f, src, back) {
  if (__readsSupplied === null) return null;
  // both reads are asked before either is judged, so one round gathers them (as __dayAt)
  var cl = __readAt("", f, "close", back), ms = __num(__readCol("", f, "time", back)[__i]);
  if (cl === null || ms === null) return null;
  return src === "time" ? ms : __isoDay(ms);
}
function __readAt(sym, tf, src, back) {
  if (__readsSupplied === null) return null;
  src = src === undefined ? "close" : src;
  back = back || 0;
  // (2027-01-02, 200 weeks of highs and lows on 5,000 days: 5.2 s, most of it spelling a key on each of two million reads)
  // a column already read is found by its parts, never by a key spelled again
  var fast = __readFast[sym], held = fast && (fast = fast[tf]) && (fast = fast[src]) && fast[back];
  if (held) { var hv = held[__i]; return typeof hv === "number" && isFinite(hv) ? hv : null; }
  if (__READ_FIELDS.indexOf(src) >= 0) {
    held = __readCol(sym, tf, src, back);
    fast = __readFast[sym] || (__readFast[sym] = Object.create(null));
    fast = fast[tf] || (fast[tf] = Object.create(null));
    (fast[src] || (fast[src] = Object.create(null)))[back] = held;
    return __num(held[__i]);
  }
  if (src !== "hl2" && src !== "hlc3" && src !== "ohlc4") throw new Error("bar.symbol / bar.tf read open, high, low, close, volume, hl2, hlc3 or ohlc4, not '" + src + "'");
  var hi = __num(__readCol(sym, tf, "high", back)[__i]), lo = __num(__readCol(sym, tf, "low", back)[__i]), cl = __num(__readCol(sym, tf, "close", back)[__i]);
  if (hi === null || lo === null || cl === null) return null;
  if (src === "hl2") return (hi + lo) / 2;
  if (src === "hlc3") return (hi + lo + cl) / 3;
  var op = __num(__readCol(sym, tf, "open", back)[__i]);
  return op === null ? null : (op + hi + lo + cl) / 4;
}
var __INTRABAR_FIELDS = ["open", "high", "low", "close", "volume", "time"];
var __INTRABAR_CODES = ["D", "1", "5", "15", "30", "60"];   // crossContext.json::scriptIntrabarMinutes (held equal by jsLaneMinuteIntrabars.test.js)
function __intrabars(code, src, opts) {
  var f = __tfOf(code, "bar.intrabars");
  src = src === undefined ? "close" : src;
  var who = "bar.intrabars(" + JSON.stringify(code) + ", " + JSON.stringify(src) + ")";
  if (__INTRABAR_CODES.indexOf(f) < 0) throw new Error(who + ": the lower timeframe is one of " + __INTRABAR_CODES.join(", ") + " (the days inside a week or a month, or the bars of that many minutes inside a bar)");
  // (2026-12-31) of the minutes alone: "minute", the New York time each starts at, and { extended: true }, the hours before and after
  var mins = f !== "D", ext = !!(opts && opts.extended === true);
  if (!mins && (ext || src === "minute")) throw new Error(who + ": extended hours and minute are read of bars in minutes, such as bar.intrabars('5', ...), not of days");
  if (__INTRABAR_FIELDS.indexOf(src) < 0 && !(mins && src === "minute") && src !== "hl2" && src !== "hlc3" && src !== "ohlc4") throw new Error(who + ": the source is one of " + __INTRABAR_FIELDS.join(", ") + (mins ? ", minute" : "") + ", hl2, hlc3 or ohlc4");
  if (__readsSupplied === null) return [];
  var one = function (name) { var a = __readCol("", f, name + (ext ? "[x]" : "[]"), 0)[__i]; return Array.isArray(a) ? a : []; };
  var pick = function (name) { return one(name).map(function (x) { return __num(x); }); };
  if (src !== "hl2" && src !== "hlc3" && src !== "ohlc4") return pick(src);
  var hi = pick("high"), lo = pick("low"), cl = pick("close"), op = src === "ohlc4" ? pick("open") : null;
  return hi.map(function (x, j) {
    if (x === null || lo[j] === null || cl[j] === null) return null;
    if (src === "hl2") return (x + lo[j]) / 2;
    if (src === "hlc3") return (x + lo[j] + cl[j]) / 3;
    return op[j] === null ? null : (op[j] + x + lo[j] + cl[j]) / 4;
  });
}
var __tfSeen = Object.create(null);
function __tfOf(tf, who) {
  if (tf === undefined || tf === null || tf === "") return "";
  if (typeof tf === "string" && __tfSeen[tf] === __tfs) return tf;     // as it is declared, and found before in this list
  var f = String(tf).trim().toUpperCase();
  if (__tfs.indexOf(f) < 0) throw new Error(who + " reads the timeframe '" + f + "', which is not declared in the indicator's timeframes list");
  if (f === tf) __tfSeen[f] = __tfs;
  return f;
}
// ⭐⭐ (2026-11-30, gap #2) DRAWINGS: labels, boxes, lines and tables, each keyed by an id THE SCRIPT gives. A call with an
// id already drawn UPDATES that drawing (one drawing, however many bars and runs touch it); 'bar.remove(id)' deletes it.
// ⛔ NO LOOK-AHEAD: every x is a bar index on or before the bar being computed; a later one is refused by name. ⛔ Caps
// per run ('drawingBounds.json', handed in as IN.caps): drawings kept of each kind, table cells, text length.
var __caps = null;
var __objs = new Map();             // id -> {kind, born, at, props, cells?, nCells?, fills?}
// ⭐⭐ (2026-12-22, N496: a line per swing, never removed, stopped the whole run at its 501st and the chart drew nothing) THE
// NEWEST 'maxDrawings' OF EACH KIND ARE KEPT, as Pine keeps its newest lines: one more takes the oldest of its own kind,
// by creation, with it. ⛔ Never another kind's: a table is not lost to a pile of labels. Each step is a constant cost
// however many are alive: '__kinds' holds each kind in creation order, and a line knows its own fills ('fills').
var __kinds = Object.create(null);  // kind -> Map(id -> its record), oldest first
// the ids dropped and not drawn since, so a drawing that comes back is not said to be missing, and a fill naming a dropped
// line is known from one naming a line that never was. Remembered to a bound: past it an absent line reads as dropped
var __GONE_MAX = 100000;
var __gone = new Map(), __goneMore = false, __GONE_AS = Object.create(null);
var __dropped = Object.create(null);   // kind -> how many are missing from the chart because newer ones took their place
function __kept(kind) { return __kinds[kind] || (__kinds[kind] = new Map()); }
/** Take a drawing off, by whatever name it goes (removed, redrawn as another kind, dropped): its cells, its fills. */
function __otake(id, o) {
  __objs.delete(id); __kinds[o.kind].delete(id);
  if (o.nCells) __nCells -= o.nCells;
  if (o.kind === "linefill") __ofillOff(id, o);
  // (2026-12-15) a fill between lines goes with either of its lines, as Pine's does
  if (o.fills) o.fills.forEach(function (fid) { var f = __objs.get(fid); if (f) __otake(fid, f); });
}
function __ofillOff(id, f) {
  [f.props.line1, f.props.line2].forEach(function (l) { var o = __objs.get(l); if (o && o.fills) o.fills.delete(id); });
}
/** Its place among the missing is given up: drawn again, or removed by the script. */
function __ofound(id) {
  var was = __gone.get(id);
  if (was === undefined) return;
  __dropped[was.kind]--; __gone.delete(id);
}
function __olost(id, o) {
  __dropped[o.kind] = (__dropped[o.kind] || 0) + 1;
  // its kind, and the fills that went with a line (never the record itself: its text and points are let go)
  if (__gone.size < __GONE_MAX) __gone.set(id, o.fills ? { kind: o.kind, fills: o.fills } : __GONE_AS[o.kind] || (__GONE_AS[o.kind] = { kind: o.kind })); else __goneMore = true;
}
function __odrop(id, o) {
  if (o.fills) o.fills.forEach(function (fid) { var f = __objs.get(fid); if (f) __olost(fid, f); });
  __otake(id, o); __olost(id, o);
}
/** A new drawing, the newest of its kind; the oldest of that kind make room for it. */
function __oadd(id, o) {
  var kept = __kept(o.kind);
  while (kept.size >= __caps.maxDrawings) { var old = kept.keys().next().value; __odrop(old, kept.get(old)); }
  if (__gone.size) __ofound(id);
  __objs.set(id, o); kept.set(id, o);
}
var __nCells = 0;
var __LABEL_STYLES = { down: "label_down", up: "label_up", left: "label_left", right: "label_right", none: "none",
  // ⭐ (2026-12-19, DRW-05) a body centred on the point, or a corner of it on the point (the chart draws Pine's)
  center: "label_center", lower_left: "label_lower_left", lower_right: "label_lower_right",
  upper_left: "label_upper_left", upper_right: "label_upper_right" };
var __LINE_STYLES = ["solid", "dashed", "dotted"];
var __EXTENDS = ["none", "left", "right", "both"];
var __SIZES = ["tiny", "small", "normal", "large", "huge"];
// the marker shapes the chart draws (defSchema.MARKER_SHAPES); any other spelling keeps the arrow at the bar
var __SHAPES = ["circle", "square", "arrowUp", "arrowDown", "triangleUp", "triangleDown", "diamond", "cross", "xcross", "flag", "labelUp", "labelDown"];
var __POSITIONS = ["auto", "top_left", "top_center", "top_right", "middle_left", "middle_center", "middle_right",
  "bottom_left", "bottom_center", "bottom_right"];
function __oid(id, who) {
  if (typeof id === "number" && isFinite(id)) id = String(id);
  if (typeof id !== "string" || !id || id.length > 64) __refuse("script:object", who + " needs an id first: a name (up to 64 characters) the script gives this drawing, so a later bar updates it instead of drawing another");
  return id;
}
function __ox(x, who) {
  if (typeof x !== "number" || !isFinite(x) || Math.floor(x) !== x || x < 0) __refuse("script:object", who + ": x must be a bar index, a whole number from 0 (bar.index is this bar's), got " + JSON.stringify(x));
  // (2026-12-16) a drawing may be PLACED ahead (a projection, a target, a profile right of the last bar): no bar is read
  // there, so it is not look-ahead. How far is the host's bound (drawingBounds.json maxFutureBars; none handed: none).
  var ahead = __caps && __caps.maxFutureBars > 0 ? __caps.maxFutureBars : 0;
  if (x > __i + ahead) __refuse("script:object-future", who + " is placed on bar " + x + ", " + (ahead ? "more than " + ahead + " bars " : "") + "after the bar being computed (" + __i + "): a drawing may be placed on this bar, an earlier one" + (ahead ? ", or up to " + ahead + " bars ahead" : "") + "");
  return x;
}
function __oy(y) { return typeof y === "number" && isFinite(y) ? y : null; }
// ⭐⭐ (2026-12-19, Deepvue look list) text weight, alignment and a size in points, as the chart's renderers draw them
// (Pine's text_formatting, textalign / text_halign / text_valign, an int text_size)
function __oformat(o, who) {
  if (o.bold !== undefined && typeof o.bold !== "boolean") __refuse("script:object", who + "'s bold is true or false");
  if (o.italic !== undefined && typeof o.italic !== "boolean") __refuse("script:object", who + "'s italic is true or false");
  return o.bold && o.italic ? "bold_italic" : o.bold ? "bold" : o.italic ? "italic" : undefined;
}
function __osize(v, who) {
  if (typeof v === "number") {
    if (!(v >= 6 && v <= 40)) __refuse("script:object", who + " in points is a number from 6 to 40");
    return Math.round(v);
  }
  return __oone(v, __SIZES, who);
}
// a table's border or frame width (0 is none, unlike a line's or a box's, which __owidth holds to 1 to 10)
function __otablewidth(v, who) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !(v >= 0 && v <= 10)) __refuse("script:object", who + " is a number of pixels from 0 to 10");
  return Math.round(v);
}
// a nudge in screen pixels (DRW-07): right / down are positive
function __onudge(v, who) {
  if (v === undefined || v === null || v === 0) return undefined;
  if (typeof v !== "number" || !(v >= -200 && v <= 200)) __refuse("script:object", who + " is a number of pixels from -200 to 200");
  return Math.round(v);
}
// ⭐⭐ (2027-01-01, a second blind run of forty: a bulb, petals and sized dots were typed as the character '●', a few pixels across
// whatever size was asked) A SHAPE: a figure of so many screen pixels, centred on its point, whatever the zoom
var __FIGURES = ["circle", "square", "diamond", "triangleUp", "triangleDown", "star", "heart"];
function __opixels(v, lo, hi, who) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !(v >= lo && v <= hi)) __refuse("script:object", who + " is a number of pixels from " + lo + " to " + hi);
  return Math.round(v * 10) / 10;
}
function __oopts(o, who) {
  if (o === undefined || o === null) return {};
  if (typeof o !== "object" || Array.isArray(o)) __refuse("script:object", who + ": its options are one object");
  return o;
}
function __oone(v, list, who) {
  if (v === undefined || v === null) return undefined;
  if (list.indexOf(v) < 0) __refuse("script:object", who + " is one of " + list.join(", ") + ", not " + JSON.stringify(v));
  return v;
}
function __owidth(v, who) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !(v >= 1 && v <= 10)) __refuse("script:object", who + " is a number of pixels from 1 to 10");
  return Math.round(v);
}
function __otext(v, who) {
  if (v === undefined || v === null) return "";
  var s = typeof v === "number" ? (isFinite(v) ? String(Math.round(v * 100) / 100) : "") : String(v);
  if (s.length > __caps.maxTextChars) __refuse("script:object", who + " is longer than " + __caps.maxTextChars + " characters");
  return s;
}
// ⭐⭐ (2026-12-30) A CELL THAT DRAWS. A dashboard was words and numbers only: a trend or a "how full is it" was typed out of
// block characters. A cell may hold a small chart, spark: [values] or { values, style: 'line' | 'area' | 'bars', color, down }
// (down: the colour of a bar below zero), and a gauge, meter: 62 (of 100) or { value, min, max, color }. Its text stands
// beside it. A gap (null) in a small chart is a gap; a gauge with no value draws none.
var __SPARK_MAX = 120, __SPARK_STYLES = ["line", "area", "bars"];
function __ospark(v, who) {
  if (v === undefined || v === null) return undefined;
  var o = Array.isArray(v) ? { values: v } : v;
  if (typeof o !== "object" || !Array.isArray(o.values)) __refuse("script:object", who + "'s spark is a list of numbers, or { values: [...], style, color, down }");
  if (o.values.length > __SPARK_MAX) __refuse("script:object", who + "'s spark holds at most " + __SPARK_MAX + " values, not " + o.values.length);
  return __drop({ values: o.values.map(__num), style: __oone(o.style, __SPARK_STYLES, who + "'s spark style") || "line",
    color: __colour(o.color, who + ".spark.color") || undefined, down: __colour(o.down, who + ".spark.down") || undefined });
}
function __ometer(v, who) {
  if (v === undefined || v === null) return undefined;
  var o = typeof v === "object" ? v : { value: v }, lo = o.min === undefined ? 0 : __num(o.min), hi = o.max === undefined ? 100 : __num(o.max);
  if (typeof v !== "number" && (typeof v !== "object" || Array.isArray(v))) __refuse("script:object", who + "'s meter is a number from 0 to 100, or { value, min, max, color }");
  if (lo === null || hi === null || !(hi > lo)) __refuse("script:object", who + "'s meter needs a max above its min");
  var at = __num(o.value);
  if (at === null) return undefined;
  return __drop({ at: Math.max(0, Math.min(1, (at - lo) / (hi - lo))), color: __colour(o.color, who + ".meter.color") || undefined });
}
function __oput(id, kind, props, who, cells) {
  var was = __objs.get(id);
  // ⭐⭐ (2026-12-22, rig P5599 r2, N414 x2 and N145: "bar.polyline("b325"): the id 'b325' already names a box" and the chart
  // drew NOTHING) AN ID DRAWN AGAIN AS ANOTHER KIND ON A LATER BAR IS A REDRAW: a base boxed while it is flat and traced as
  // a cup once it deepens is one thing to the script, as a moved label is. The old drawing goes (as bar.remove takes it,
  // its fills and its cells with it) and the new one is born on this bar. ⛔ Two kinds under one id ON THE SAME BAR are
  // two drawings sharing a name, one of which would silently never show: still refused, by name.
  if (was && was.kind !== kind) {
    if (was.at === __i) __refuse("script:object", who + ": the id '" + id + "' already names a " + was.kind + " on this chart; one id is one drawing");
    __draw.remove(id); was = undefined;
  }
  // (a host that hands no caps draws none)
  if (!was && !(__caps.maxDrawings > 0)) __refuse("script:object-cap", who + ": no drawing is kept here");
  var o = was || { kind: kind, born: __i };
  if (cells !== undefined) {
    var total = __nCells - (was && was.nCells ? was.nCells : 0) + cells.length;
    if (total > __caps.maxTableCells) __refuse("script:table-cells-cap", who + ": more than " + __caps.maxTableCells + " table cells in one indicator");
    __nCells = total; o.cells = cells; o.nCells = cells.length;
  }
  if (was && kind === "linefill") __ofillOff(id, was);
  o.props = props; o.at = __i;
  if (!was) __oadd(id, o);
  if (kind === "linefill") [props.line1, props.line2].forEach(function (l) { var ln = __objs.get(l); (ln.fills || (ln.fills = new Set())).add(id); });
  return id;
}
// (2026-12-12, plan V1) a drawing's pane: 'price' stands it on the price chart whatever pane the indicator is in, 'own' (the
// default) in the indicator's own pane
function __opane(v, who) { return __oone(v, ["price", "own"], who + "'s pane") === "price" ? true : undefined; }
// ⭐⭐ (2026-12-22, challenge-X011: 'pane: 'own'' on a line and a label of a program whose home is the price chart, with an RSI
// in its own pane; they went to the price chart, by its scale, far off it) 'own' asked for BY NAME there is the pane of its
// own-pane output. Said only by such a program, so every other one's drawings read as before (paneParts.js reads it)
function __ownPane(v) { return v === "own" && __def.pane === "price" ? true : undefined; }
function __drop(obj) { var out = {}; for (var k in obj) if (obj[k] !== undefined) out[k] = obj[k]; return out; }
var __draw = {
  label: function (id, x, y, text, opts) {
    var who = "bar.label(" + JSON.stringify(id) + ")"; id = __oid(id, who); var o = __oopts(opts, who);
    return __oput(id, "label", __drop({ x: __ox(x, who), y: __oy(y), text: __otext(text, who + "'s text"),
      style: o.style === undefined ? undefined : __LABEL_STYLES[__oone(o.style, Object.keys(__LABEL_STYLES), who + "'s style")],
      color: __colour(o.color, who + ".color") || undefined, textcolor: __colour(o.textColor, who + ".textColor") || undefined,
      size: __osize(o.size, who + "'s size"), tooltip: o.tooltip === undefined ? undefined : __otext(o.tooltip, who + "'s tooltip"),
      text_formatting: __oformat(o, who), textalign: __oone(o.align, ["left", "center", "right"], who + "'s align"),
      offset_x: __onudge(o.offsetX, who + "'s offsetX"), offset_y: __onudge(o.offsetY, who + "'s offsetY"),
      // (2027-01-01, style_heavy-012: a pill-shaped label came out square) the body's ends are half circles
      pill: o.pill === true ? true : undefined,
      force_overlay: __opane(o.pane, who), own_pane: __ownPane(o.pane) }), who);
  },
  // kept, counted and removed as a label is (one cap), and read back as one
  shape: function (id, x, y, kind, opts) {
    var who = "bar.shape(" + JSON.stringify(id) + ")"; id = __oid(id, who); var o = __oopts(opts, who);
    var w = __opixels(o.size, 2, 300, who + "'s size"); if (w === undefined) w = 12;
    var h = __opixels(o.height, 2, 300, who + "'s height"); if (h === undefined) h = w;
    if (o.angle !== undefined && !(typeof o.angle === "number" && isFinite(o.angle))) __refuse("script:object", who + "'s angle is a number of degrees");
    var border = __colour(o.border, who + ".border") || undefined;
    return __oput(id, "label", __drop({ x: __ox(x, who), y: __oy(y), text: "", style: "label_center", color: "#00000000",
      figure: __drop({ kind: __oone(kind, __FIGURES, who + "'s kind") || "circle", w: w, h: h, angle: o.angle ? o.angle % 360 : undefined,
        color: __colour(o.color, who + ".color") || (border ? undefined : "#2962FF"), border: border, bw: border ? __owidth(o.borderWidth, who + "'s borderWidth") || 1 : undefined }),
      tooltip: o.tooltip === undefined ? undefined : __otext(o.tooltip, who + "'s tooltip"),
      offset_x: __onudge(o.offsetX, who + "'s offsetX"), offset_y: __onudge(o.offsetY, who + "'s offsetY"),
      force_overlay: __opane(o.pane, who), own_pane: __ownPane(o.pane) }), who);
  },
  box: function (id, x1, y1, x2, y2, opts) {
    var who = "bar.box(" + JSON.stringify(id) + ")"; id = __oid(id, who); var o = __oopts(opts, who);
    var text = o.text === undefined ? undefined : __otext(o.text, who + "'s text");
    return __oput(id, "box", __drop({ left: __ox(x1, who), top: __oy(y1), right: __ox(x2, who), bottom: __oy(y2),
      border_color: __colour(o.border, who + ".border") || undefined, bgcolor: __colour(o.bg, who + ".bg") || undefined,
      border_width: __owidth(o.width, who + "'s width"), border_style: __oone(o.style, __LINE_STYLES, who + "'s style"),
      extend: __oone(o.extend, __EXTENDS, who + "'s extend"), text: text || undefined,
      text_color: text ? (__colour(o.textColor, who + ".textColor") || undefined) : undefined,
      text_size: text ? __oone(o.textSize, __SIZES, who + "'s textSize") : undefined, force_overlay: __opane(o.pane, who), own_pane: __ownPane(o.pane),
      // ⭐ (2026-12-20, N154) a box from a bar to the SAME bar is that bar: drawn one bar wide, centred on it (Pine's is not)
      bar_wide: x1 === x2 ? true : undefined }), who);
  },
  line: function (id, x1, y1, x2, y2, opts) {
    var who = "bar.line(" + JSON.stringify(id) + ")"; id = __oid(id, who); var o = __oopts(opts, who);
    return __oput(id, "line", __drop({ x1: __ox(x1, who), y1: __oy(y1), x2: __ox(x2, who), y2: __oy(y2),
      color: __colour(o.color, who + ".color") || undefined, width: __owidth(o.width, who + "'s width"),
      style: __oone(o.style, __LINE_STYLES, who + "'s style"), extend: __oone(o.extend, __EXTENDS, who + "'s extend"),
      force_overlay: __opane(o.pane, who), own_pane: __ownPane(o.pane) }), who);
  },
  table: function (id, position, rows, opts) {
    var who = "bar.table(" + JSON.stringify(id) + ")"; id = __oid(id, who); var o = __oopts(opts, who);
    var pos = __oone(position, __POSITIONS, who + "'s position");
    if (pos === undefined) pos = "auto";   // nobody placed it: the chart picks the corner that hides the fewest bars
    if (!Array.isArray(rows) || !rows.every(Array.isArray)) __refuse("script:object", who + "'s cells are rows: an array of arrays, one entry per cell");
    var cells = [];
    for (var r = 0; r < rows.length; r++) {
      var col = 0;                               // a cell that spans moves the ones after it along, as in any table
      for (var c = 0; c < rows[r].length; c++, col++) {
        var v = rows[r][c], cw = who + " cell [" + r + "][" + c + "]";
        if (v === undefined || v === null) continue;
        var spec = typeof v === "object" ? v : { text: v };
        var span = spec.span === undefined || spec.span === null ? 1 : spec.span;
        if (typeof span !== "number" || Math.floor(span) !== span || span < 1 || span > 20) __refuse("script:object", cw + "'s span is how many columns the cell covers, a whole number from 1 to 20, not " + JSON.stringify(span));
        var here = col; col += span - 1;
        cells.push({ row: r, col: here, props: __drop({ text: __otext(spec.text, cw), text_color: __colour(spec.color, cw + ".color") || undefined,
          bgcolor: __colour(spec.bg, cw + ".bg") || undefined, text_size: __osize(spec.size, cw + "'s size"),
          text_halign: __oone(spec.align, ["left", "center", "right"], cw + "'s align"),
          text_valign: __oone(spec.valign, ["top", "middle", "bottom"], cw + "'s valign") === "middle" ? "center" : __oone(spec.valign, ["top", "middle", "bottom"], cw + "'s valign"),
          text_formatting: typeof spec === "object" ? __oformat(spec, cw) : undefined,
          colspan: span > 1 ? span : undefined, spark: __ospark(spec.spark, cw), meter: __ometer(spec.meter, cw) }) });
      }
    }
    var bw = __otablewidth(o.borderWidth, who + "'s borderWidth"), fw = __otablewidth(o.frameWidth, who + "'s frameWidth");
    return __oput(id, "table", __drop({ position: pos, bgcolor: __colour(o.bg, who + ".bg") || undefined,
      border_color: __colour(o.border, who + ".border") || undefined, border_width: bw !== undefined ? bw : (o.border === undefined ? undefined : 1),
      frame_color: __colour(o.frame, who + ".frame") || undefined, frame_width: fw !== undefined ? fw : (o.frame === undefined ? undefined : 1) }), who, cells);
  },
  // ⭐⭐ (2026-12-15, JS capability) Pine's linefill: the space between two lines this script drew, shaded; it follows them as
  // they move, and goes when either line is removed
  linefill: function (id, line1, line2, opts) {
    var who = "bar.linefill(" + JSON.stringify(id) + ")"; id = __oid(id, who); var o = __oopts(opts, who);
    var a = line1 === undefined || line1 === null ? null : __oid(line1, who + "'s line1");
    var b = line2 === undefined || line2 === null ? null : __oid(line2, who + "'s line2");
    var la = a === null ? null : __objs.get(a), lb = b === null ? null : __objs.get(b);
    // (2026-12-22) a fill on a line newer ones took the place of has nothing left to shade: no fill, and no refusal. A line
    // never drawn, one the script removed, and an id of another kind are still the script's mistake
    var lostLine = function (id1, o1) { return id1 !== null && !o1 && (__gone.has(id1) ? __gone.get(id1).kind === "line" : __goneMore); };
    var lostA = lostLine(a, la), lostB = lostLine(b, lb);
    if (a !== b && (lostA || lostB) && (lostA || (la && la.kind === "line")) && (lostB || (lb && lb.kind === "line"))) return id;
    if (!la || la.kind !== "line" || !lb || lb.kind !== "line" || a === b) __refuse("script:object", who + ": line1 and line2 are the ids of two different lines drawn with bar.line before it");
    // (2026-12-16, capability K021: "fill between them like a wedge" shaded on past the point where the two extended lines
    // cross, a crossed shape) 'wedge: true' shades from the lines' starts to where they meet, and no further
    if (o.wedge !== undefined && typeof o.wedge !== "boolean") __refuse("script:object", who + "'s wedge is true or false");
    return __oput(id, "linefill", __drop({ line1: a, line2: b, color: __colour(o.color, who + ".color") || undefined,
      wedge: o.wedge === true ? true : undefined }), who);
  },
  // ⭐⭐ (2026-12-15, JS capability) Pine's polyline: one shape through many points, in order ([x, y] pairs or { x, y } with x a
  // bar index), straight or curved, open or closed, its inside filled if asked: a zigzag, a channel, a projected path
  polyline: function (id, points, opts) {
    var who = "bar.polyline(" + JSON.stringify(id) + ")"; id = __oid(id, who); var o = __oopts(opts, who);
    if (!Array.isArray(points) || points.length < 2 || points.length > 500) __refuse("script:object", who + "'s points are a list of 2 to 500 points, each [x, y] or { x, y }");
    var pts = [];
    for (var q = 0; q < points.length; q++) {
      var pt = points[q], pw = who + " point " + q;
      var px = Array.isArray(pt) ? pt[0] : pt && typeof pt === "object" ? pt.x : undefined;
      var py = Array.isArray(pt) ? pt[1] : pt && typeof pt === "object" ? pt.y : undefined;
      pts.push({ x: __ox(px, pw), y: __oy(py) });
    }
    return __oput(id, "polyline", __drop({ points: pts, line_color: __colour(o.color, who + ".color") || undefined,
      fill_color: __colour(o.fill, who + ".fill") || undefined, line_width: __owidth(o.width, who + "'s width"),
      line_style: __oone(o.style, __LINE_STYLES, who + "'s style"), closed: o.closed === true ? true : undefined,
      curved: o.curved === true ? true : undefined, force_overlay: __opane(o.pane, who), own_pane: __ownPane(o.pane) }), who);
  },
  remove: function (id) {
    id = __oid(id, "bar.remove");
    var was = __objs.get(id);
    if (__parts.forget(id)) was = was || true;   // a 'bar.rows' table not drawn yet
    if (was && was !== true) __otake(id, was);
    // dropped, and now removed by the script itself: not missing, nor are the fills that went with it
    var lost = __gone.get(id);
    if (lost) { if (lost.fills) lost.fills.forEach(__ofound); __ofound(id); was = was || true; }
    return !!was;
  }
};
var __state = Object.create(null);
// ⭐⭐⭐ (2026-12-12) THE READY-MADE PARTS a trader's table is built from, written once here so a build does not write them again:
// 'bar.day' (today's session so far, and the one before), 'bar.ta.support(n)' / 'bar.ta.resistance(n)', 'bar.size({...})'
// and 'bar.pct(part, whole)'. Both hosts run this text, so the chart, an alert and a scan read one number.
// ⛔ NOTHING OLDER MOVES: each is a NEW name, left out of Object.keys(bar), and a script that gives 'bar' one of these names
// itself keeps its own. One global name ('__parts') is added, so a script's own variables cannot meet another.
var __parts = (function () {
  var DAY = 86400000, MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // ── the New York Stock Exchange's 13:00 closes, by their rule: the day after Thanksgiving, 24 December and 3 July where the
  // holiday after it is not kept a day early (Monday to Thursday), and the two days the rule does not give since 2000. Held to
  // 'lib/marketClock/market_calendar.json' day for day by 'jsLaneParts.test.js' (a sandbox has no calendar of its own)
  function closeMinute(day) {
    var y = +day.slice(0, 4), m = +day.slice(5, 7), d = +day.slice(8, 10);
    if (m !== 7 && m !== 11 && m !== 12) return 960;
    var wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    var half = m === 11 ? wd === 5 && d >= 23 && d <= 29
      : m === 12 ? (d === 24 && wd >= 1 && wd <= 4) || day === "2003-12-26"
      : (d === 3 && wd >= 1 && wd <= 4 && day !== "2002-07-03") || day === "2002-07-05";
    return half ? 780 : 960;
  }
  // ── (2026-12-30) the days the exchange is closed on a weekday, by their rule, and the ten closures no rule gives since 2000.
  // Held to the same calendar day for day by 'jsLaneSessionCalendar.test.js'. "Nobody knew the day before" of those ten, so
  // 'beforeHoliday' reads the rule alone and never says one was coming
  var ONCE = ["2001-09-11", "2001-09-12", "2001-09-13", "2001-09-14", "2004-06-11", "2007-01-02", "2012-10-29", "2012-10-30", "2018-12-05", "2025-01-09"];
  function goodFriday(y) {
    var a = y % 19, b = Math.floor(y / 100), c = y % 100, e = Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3);
    var h = (19 * a + b - Math.floor(b / 4) - e + 15) % 30, l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
    var n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
    return Date.UTC(y, Math.floor(n / 31) - 1, n % 31 + 1) - 2 * DAY;
  }
  function holiday(ms) {
    var t = new Date(ms), y = t.getUTCFullYear(), m = t.getUTCMonth() + 1, d = t.getUTCDate(), wd = t.getUTCDay();
    if (wd === 0 || wd === 6) return false;
    // a fixed date that falls on a Saturday is kept the Friday before, on a Sunday the Monday after (New Year's Day: the Monday only)
    function kept(day) { return d === day || (d === day - 1 && wd === 5) || (d === day + 1 && wd === 1); }
    if (m === 1) return d === 1 || (d === 2 && wd === 1) || (wd === 1 && d >= 15 && d <= 21);
    if (m === 2) return wd === 1 && d >= 15 && d <= 21;
    if (m === 3 || m === 4) return ms === goodFriday(y);
    if (m === 5) return wd === 1 && d >= 25;
    if (m === 6) return y >= 2022 && kept(19);
    if (m === 7) return kept(4);
    if (m === 9) return wd === 1 && d <= 7;
    if (m === 11) return wd === 4 && d >= 22 && d <= 28;
    return m === 12 && kept(25);
  }
  // what 'bar.session' says of its day: { halfDay, beforeHoliday, afterHoliday }, null before 2000 (the calendar held starts there)
  function dayKind(day) {
    var ms = Date.parse(day + "T00:00:00Z"), wd = new Date(ms).getUTCDay();
    if (day < "2000-01-03") return { halfDay: null, beforeHoliday: null, afterHoliday: null };
    if (wd === 0 || wd === 6) return { halfDay: false, beforeHoliday: false, afterHoliday: false };
    var next = ms + (wd === 5 ? 3 : 1) * DAY, prev = ms - (wd === 1 ? 3 : 1) * DAY;
    return { halfDay: closeMinute(day) < 960, beforeHoliday: holiday(next),
             afterHoliday: holiday(prev) || ONCE.indexOf(new Date(prev).toISOString().slice(0, 10)) >= 0 };
  }
  // ── (2026-12-30: "how many days until the next fed meeting": the program held a list of meetings typed from memory, and three of its
  // 2027 days were of a schedule the Fed had since revised) THE DAYS THE MARKET WAITS FOR, by kind. Held day for day to
  // 'marketDays.json' (its sources are there) by 'jsLaneCalendar.test.js'. "2010 0127 0316": the year, then month and day.
  // ⛔ Scheduled days only: an unscheduled Fed move is never said, before or after. Past the last year held it says null, never a guess
  var DAYS = {
    fed: "2010 0127 0316 0428 0623 0810 0921 1103 1214; 2011 0126 0315 0427 0622 0809 0921 1102 1213; 2012 0125 0313 0425 0620 0801 0913 1024 1212" + "; " +
      "2013 0130 0320 0501 0619 0731 0918 1030 1218; 2014 0129 0319 0430 0618 0730 0917 1029 1217; 2015 0128 0318 0429 0617 0729 0917 1028 1216" + "; " +
      "2016 0127 0316 0427 0615 0727 0921 1102 1214; 2017 0201 0315 0503 0614 0726 0920 1101 1213; 2018 0131 0321 0502 0613 0801 0926 1108 1219" + "; " +
      "2019 0130 0320 0501 0619 0731 0918 1030 1211; 2020 0129 0429 0610 0729 0916 1105 1216; 2021 0127 0317 0428 0616 0728 0922 1103 1215" + "; " +
      "2022 0126 0316 0504 0615 0727 0921 1102 1214; 2023 0201 0322 0503 0614 0726 0920 1101 1213; 2024 0131 0320 0501 0612 0731 0918 1107 1218" + "; " +
      "2025 0129 0319 0507 0618 0730 0917 1029 1210; 2026 0128 0318 0429 0617 0729 0916 1028 1209; 2027 0127 0317 0428 0609 0728 0915 1117",
    cpi: "2010 0115 0219 0318 0414 0519 0617 0716 0813 0917 1015 1117 1215; 2011 0114 0217 0317 0415 0513 0615 0715 0818 0915 1019 1116 1216" + "; " +
      "2012 0119 0217 0316 0413 0515 0614 0717 0815 0914 1016 1115 1214; 2013 0116 0221 0315 0416 0516 0618 0716 0815 0917 1030 1120 1217" + "; " +
      "2014 0116 0220 0318 0415 0515 0617 0722 0819 0917 1022 1120 1217; 2015 0116 0226 0324 0417 0522 0618 0717 0819 0916 1015 1117 1215" + "; " +
      "2016 0120 0219 0316 0414 0517 0616 0715 0816 0916 1018 1117 1215; 2017 0118 0215 0315 0414 0512 0614 0714 0811 0914 1013 1115 1213" + "; " +
      "2018 0112 0214 0313 0411 0510 0612 0712 0810 0913 1011 1114 1212; 2019 0111 0213 0312 0410 0510 0612 0711 0813 0912 1010 1113 1211" + "; " +
      "2020 0114 0213 0311 0410 0512 0610 0714 0812 0911 1013 1112 1210; 2021 0113 0210 0310 0413 0512 0610 0713 0811 0914 1013 1110 1210" + "; " +
      "2022 0112 0210 0310 0412 0511 0610 0713 0810 0913 1013 1110 1213; 2023 0112 0214 0314 0412 0510 0613 0712 0810 0913 1012 1114 1212" + "; " +
      "2024 0111 0213 0312 0410 0515 0612 0711 0814 0911 1010 1113 1211; 2025 0115 0212 0312 0410 0513 0611 0715 0812 0911 1024 1218" + "; " +
      "2026 0113 0213 0311 0410 0512 0610 0714 0812 0911 1014 1110 1210; 2027 0113 0211 0310 0413 0512 0610 0714 0811 0914 1014 1110 1210",
    jobs: "2010 0108 0205 0305 0402 0507 0604 0702 0806 0903 1008 1105 1203; 2011 0107 0204 0304 0401 0506 0603 0708 0805 0902 1007 1104 1202" + "; " +
      "2012 0106 0203 0309 0406 0504 0601 0706 0803 0907 1005 1102 1207; 2013 0104 0201 0308 0405 0503 0607 0705 0802 0906 1022 1108 1206" + "; " +
      "2014 0110 0207 0307 0404 0502 0606 0703 0801 0905 1003 1107 1205; 2015 0109 0206 0306 0403 0508 0605 0702 0807 0904 1002 1106 1204" + "; " +
      "2016 0108 0205 0304 0401 0506 0603 0708 0805 0902 1007 1104 1202; 2017 0106 0203 0310 0407 0505 0602 0707 0804 0901 1006 1103 1208" + "; " +
      "2018 0105 0202 0309 0406 0504 0601 0706 0803 0907 1005 1102 1207; 2019 0104 0201 0308 0405 0503 0607 0705 0802 0906 1004 1101 1206" + "; " +
      "2020 0110 0207 0306 0403 0508 0605 0702 0807 0904 1002 1106 1204; 2021 0108 0205 0305 0402 0507 0604 0702 0806 0903 1008 1105 1203" + "; " +
      "2022 0107 0204 0304 0401 0506 0603 0708 0805 0902 1007 1104 1202; 2023 0106 0203 0310 0407 0505 0602 0707 0804 0901 1006 1103 1208" + "; " +
      "2024 0105 0202 0308 0405 0503 0607 0705 0802 0906 1004 1101 1206; 2025 0110 0207 0307 0404 0502 0606 0703 0801 0905 1120 1216" + "; " +
      "2026 0109 0211 0306 0403 0508 0605 0702 0807 0904 1002 1106 1204; 2027 0108 0205 0305 0402 0507 0604 0702 0806 0903 1008 1105 1203",
    ppi: "2010 0120 0218 0317 0422 0518 0616 0715 0817 0916 1014 1116 1214; 2011 0113 0216 0316 0414 0512 0614 0714 0817 0914 1018 1115 1215" + "; " +
      "2012 0118 0216 0315 0412 0511 0613 0713 0814 0913 1012 1114 1213; 2013 0115 0220 0314 0412 0515 0614 0712 0814 0913 1029 1121 1213" + "; " +
      "2014 0115 0219 0314 0411 0514 0613 0716 0815 0916 1015 1118 1212; 2015 0115 0218 0313 0414 0514 0612 0715 0814 0911 1014 1113 1211" + "; " +
      "2016 0115 0217 0315 0413 0513 0615 0714 0812 0915 1014 1116 1214; 2017 0113 0214 0314 0413 0511 0613 0713 0810 0913 1012 1114 1212" + "; " +
      "2018 0111 0215 0314 0410 0509 0613 0711 0809 0912 1010 1109 1211; 2019 0115 0214 0313 0411 0509 0611 0712 0809 0911 1008 1114 1212" + "; " +
      "2020 0115 0219 0312 0409 0513 0611 0710 0811 0910 1014 1113 1211; 2021 0115 0217 0312 0409 0513 0615 0714 0812 0910 1014 1109 1214" + "; " +
      "2022 0113 0215 0315 0413 0512 0614 0714 0811 0914 1012 1115 1209; 2023 0118 0216 0315 0413 0511 0614 0713 0811 0914 1011 1115 1213" + "; " +
      "2024 0112 0216 0314 0411 0514 0613 0712 0813 0912 1011 1114 1212; 2025 0114 0213 0313 0411 0515 0612 0716 0814 0910 1125" + "; " +
      "2026 0114 0130 0227 0318 0414 0513 0611 0715 0813 0910 1015 1113 1215; 2027 0114 0212 0312 0414 0513 0611 0715 0810 0910 1015 1112 1215"
  }, DAYS_FROM = "2010-01-01", DAYS_TO = "2027-12-31", RULE_FROM = "2000-01-03";
  // the names people write for them
  var KINDS = ["fed", "cpi", "jobs", "ppi", "expiration", "quadWitching", "holiday", "halfDay"];
  var ALSO = { fomc: "fed", fedmeeting: "fed", nfp: "jobs", payrolls: "jobs", inflation: "cpi", opex: "expiration", optionsexpiration: "expiration",
    quadwitching: "quadWitching", triplewitching: "quadWitching", halfday: "halfDay" };
  var dayLists = Object.create(null);
  function isoOf(ms) { return new Date(ms).toISOString().slice(0, 10); }
  function msOf(day) { return Date.parse(day + "T00:00:00Z"); }
  // the days of one kind that a rule gives, for one year
  function ruleDays(kind, y) {
    var out = [], m, t;
    if (kind === "expiration" || kind === "quadWitching") {
      for (m = kind === "expiration" ? 0 : 2; m < 12; m += kind === "expiration" ? 1 : 3) {
        t = Date.UTC(y, m, 15 + (5 - new Date(Date.UTC(y, m, 15)).getUTCDay() + 7) % 7);     // the third Friday; the day before when the market is shut
        out.push(isoOf(holiday(t) ? t - DAY : t));
      }
      return out;
    }
    for (t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += DAY) {
      var wd = new Date(t).getUTCDay();
      if (wd === 0 || wd === 6) continue;
      if (kind === "holiday" ? holiday(t) : closeMinute(isoOf(t)) < 960) out.push(isoOf(t));
    }
    return out;
  }
  // every day of the kind from the year before 'day' to the year after it, oldest first
  function daysNear(kind, day) {
    var list = dayLists[kind];
    if (DAYS[kind]) {
      if (!list) {
        list = dayLists[kind] = [];
        DAYS[kind].split("; ").forEach(function (part) {
          var w = part.split(" ");
          for (var q = 1; q < w.length; q++) list.push(w[0] + "-" + w[q].slice(0, 2) + "-" + w[q].slice(2));
        });
      }
      return list;
    }
    var y = +day.slice(0, 4);
    if (!list) list = dayLists[kind] = { years: Object.create(null), near: Object.create(null) };
    function year(n) { return list.years[n] || (list.years[n] = ruleDays(kind, n)); }
    return list.near[y] || (list.near[y] = year(y - 1).concat(year(y), year(y + 1)));
  }
  // how many sessions a year has had by the end of each of its days
  var openDays = Object.create(null);
  function yearDay(day) { return Math.round((msOf(day) - Date.UTC(+day.slice(0, 4), 0, 1)) / DAY); }
  function opensOf(y) {
    var list = openDays[y];
    if (list) return list;
    list = openDays[y] = [];
    for (var t = Date.UTC(y, 0, 1), n = 0; t < Date.UTC(y + 1, 0, 1); t += DAY) {
      var wd = new Date(t).getUTCDay();
      if (wd !== 0 && wd !== 6 && !holiday(t)) n++;
      list.push(n);
    }
    return list;
  }
  // what 'bar.calendar(kind)' answers for one New York day; null (no answer, so no day of it is counted as an ordinary one)
  // on a bar of a week or longer and outside the days held
  function calendarOf(kind, day) {
    var held = !!DAYS[kind];
    if (!day || day < (held ? DAYS_FROM : RULE_FROM) || (held && day > DAYS_TO)) return null;
    var list = daysNear(kind, day), lo = 0, hi = list.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (list[mid] < day) lo = mid + 1; else hi = mid; }
    var next = lo < list.length ? list[lo] : null, today = next === day, last = today ? day : lo > 0 ? list[lo - 1] : null, t0 = msOf(day);
    var out = { today: today, next: next, days: next === null ? null : Math.round((msOf(next) - t0) / DAY), sessions: null,
      last: last, since: last === null ? null : Math.round((t0 - msOf(last)) / DAY) };
    if (next !== null) {                 // the sessions after this day, that day's own included
      var y = +day.slice(0, 4), y2 = +next.slice(0, 4), a = opensOf(y);
      out.sessions = y2 === y ? a[yearDay(next)] - a[yearDay(day)] : a[a.length - 1] - a[yearDay(day)] + opensOf(y2)[yearDay(next)];
    }
    return out;
  }
  function calendar(sessionAt, weekly) {
    var seen = Object.create(null);
    return function (kind) {
      var k = typeof kind === "string" ? kind.trim() : "", low = k.toLowerCase().replace(/[^a-z]/g, "");
      if (KINDS.indexOf(k) < 0) k = KINDS.indexOf(low) >= 0 ? low : ALSO[low] || "";
      if (!k) throw new Error("bar.calendar(kind) takes one of '" + KINDS.join("', '") + "', not " + JSON.stringify(kind));
      var s = sessionAt(__i), day = weekly || !s ? "" : s.day, was = seen[k];
      if (!was || was.day !== day) was = seen[k] = { day: day, is: calendarOf(k, day) };
      var c = was.is;
      if (c === null) return null;       // a fresh object each time: a program may write on the one it was handed
      return { today: c.today, next: c.next, days: c.days, sessions: c.sessions, last: c.last, since: c.since };
    };
  }
  // ── the session the bar shows and the one before it, filled oldest to newest (a script may first ask on the last bar)
  function sessions(sessionAt, gap, kind) {
    var seen = [], cur = null, last = null, cut = null, gapMin = gap / 60000;
    function copy(s) { return s && !s.bad ? { date: s.date, open: s.open, high: s.high, low: s.low, close: s.close } : s ? { date: s.date, open: null, high: null, low: null, close: null } : null; }
    function step(q) {
      var s = sessionAt(q);
      if (!s) return { day: null, prev: null, isToday: false };
      var hi = __at("high", q), lo = __at("low", q), op = __at("open", q), cl = __at("close", q);
      var on = kind === "daily" || (s.weekday >= 1 && s.weekday <= 5 && s.minute >= 570 && s.minute < closeMinute(s.day));
      // a bar that starts before the open and ends after it holds both: where the next one does not start at 09:30, the
      // session's own high and low are not in these bars, and are not guessed
      if (kind !== "daily" && s.minute < 570 && s.minute + gapMin > 570) cut = s.day;
      if (on && hi !== null && lo !== null) {
        if (!cur || cur.date !== s.day) {
          if (cur) last = cur;
          cur = { date: s.day, open: op, high: hi, low: lo, close: cl, bad: kind !== "daily" && s.minute > 570 && (q === 0 || cut === s.day) };
        } else { if (hi > cur.high) cur.high = hi; if (lo < cur.low) cur.low = lo; if (cl !== null) cur.close = cl; }
      }
      return { day: copy(cur), prev: copy(cur && cur.date < s.day ? cur : last), isToday: !!cur && cur.date === s.day };
    }
    return function (i) { while (seen.length <= i) seen.push(step(seen.length)); return seen[i]; };
  }
  function dayOf(at, i) {
    var r = at ? at(i) : null, d = r && r.day, p = r && r.prev;
    return {
      open: d ? d.open : null, high: d ? d.high : null, low: d ? d.low : null, close: d ? d.close : null,
      prevOpen: p ? p.open : null, prevHigh: p ? p.high : null, prevLow: p ? p.low : null, prevClose: p ? p.close : null,
      date: d ? d.date : null, prevDate: p ? p.date : null, isToday: !!r && r.isToday,
      // what a label adds so it says which day it shows: nothing for today's, " (Dec 11)" before the open
      tag: d && !r.isToday ? " (" + MONTHS[+d.date.slice(5, 7) - 1] + " " + (+d.date.slice(8, 10)) + ")" : ""
    };
  }
  // ── ONE DEFINITION of the nearest level: a swing low is a low no lower than any of the n before it and lower than each of the
  // n after it (the rule of UCT's own pivots: a tie on the left is one, on the right is not). It is known n bars later, never
  // sooner; it holds until a bar CLOSES beyond it; the nearest is the highest one still holding
  function level(n, up) {
    if (typeof n !== "number" || !(n >= 1) || Math.floor(n) !== n) throw new Error("bar.ta." + (up ? "resistance" : "support") + "(n) needs a whole number of bars each side, at least 1");
    var key = "__level|" + up + "|" + n, m = __memo[key];
    if (!m) m = __memo[key] = { i: -1, held: [], vals: [] };
    var src = up ? "high" : "low", sign = up ? 1 : -1;
    while (m.i < __i) {
      var t = m.i + 1, c0 = __at("close", t), j = t - n, x = __at(src, j), ok = x !== null && j - n >= 0;
      for (var k = 1; ok && k <= n; k++) {
        var a = __at(src, j - k), b = __at(src, j + k);
        if (a === null || b === null || sign * (a - x) > 0 || sign * (b - x) >= 0) ok = false;
      }
      if (ok) m.held.push(x);
      if (c0 !== null) m.held = m.held.filter(function (v) { return sign * (v - c0) >= 0; });
      var best = null;
      for (var q = 0; q < m.held.length; q++) if (best === null || sign * (best - m.held[q]) > 0) best = m.held[q];
      m.vals[t] = best; m.i = t;
    }
    return m.vals[__i];
  }
  // ── Pine's ta.pivothigh / ta.pivotlow: on this bar, the value 'right' bars back where it beats every one of the 'right' bars
  // after it and matches or beats the 'left' before it (a plateau pivots once, on its last bar; an na on the left is skipped),
  // else null. The engine's own rule ('ast/interpret.js::pivotCol'), known 'right' bars after the pivot, never sooner
  function pivot(left, right, src, up) {
    var name = "bar.ta." + (up ? "pivothigh" : "pivotlow");
    if (right === undefined) right = left;
    if (typeof left !== "number" || !(left >= 0) || Math.floor(left) !== left || typeof right !== "number" || !(right >= 0) || Math.floor(right) !== right)
      throw new Error(name + "(left, right) needs whole numbers of bars, 0 or more");
    if (src === undefined) src = up ? "high" : "low";
    var j = __i - right;
    if (j - left < 0) return null;
    var v = __at(src, j);
    if (v === null) return null;
    for (var k = j - left; k <= __i; k++) {
      if (k === j) continue;
      var w = __at(src, k);
      if (w === null) { if (k < j) continue; return null; }
      if (!((up ? v > w : v < w) || (k < j && v === w))) return null;
    }
    return v;
  }
  // ── numbers as a trader reads them; a value there is none of is "n/a", never 0
  function commas(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  /** Does a size written to 'd' decimals show anything but zeros? */
  function shows(a, d) { return a >= 1 || +a.toFixed(d) > 0; }
  function fixed(v, d) {
    var a = Math.abs(v), s = a.toFixed(d);
    if (a >= 999) { var dot = s.indexOf("."); s = dot < 0 ? commas(s) : commas(s.slice(0, dot)) + s.slice(dot); }
    return v < 0 && shows(a, d) ? "-" + s : s;
  }
  var FORMATS = {
    price: function (v) { return fixed(v, Math.abs(v) < 1 && v !== 0 ? 4 : 2); },
    pct: function (v) { return fixed(v, 2) + "%"; },
    signedPct: function (v) { return (v > 0 && shows(v, 2) ? "+" : "") + fixed(v, 2) + "%"; },
    shares: function (v) { return fixed(v, 0); },
    big: function (v) {
      var a = Math.abs(v), u = ["", "K", "M", "B", "T"], k = 0;
      while (k < 4 && +(a / Math.pow(1000, k)).toFixed(2) >= 1000) k++;
      return k === 0 ? fixed(v, Math.floor(a) === a ? 0 : 2) : fixed(v / Math.pow(1000, k), 2) + u[k];
    },
    // (2026-12-25) an amount of money: $32,010 (whole dollars from 1,000 up), $12.50 and $0.42 below it, -$1,250
    money: function (v) { var a = Math.abs(v), d = +a.toFixed(2) >= 1000 ? 0 : 2; return (v < 0 && shows(a, d) ? "-$" : "$") + fixed(a, d); }
  };
  // ⭐ (2026-12-12) CHEAP ON EVERY BAR: a call keeps the newest rows of its id, and they are checked, formatted and drawn once,
  // after the last bar ('flush', called by '__run'), on the bar of that newest call. A script that forgets 'bar.isLast' costs a
  // copy of its rows per bar, not a table per bar
  var pendingRows = null;
  function rows(id, position, list, opts) {
    if (!pendingRows) pendingRows = new Map();
    if (Array.isArray(list)) list = list.map(function (r) { return Array.isArray(r) ? r.slice() : r; });
    pendingRows.delete(id);
    pendingRows.set(id, { i: __i, position: position, list: list, opts: opts });
    return id;
  }
  /** Draw every table 'bar.rows' left pending, each on the bar of its newest call; a removed one is not drawn. */
  function flush() {
    if (!pendingRows) return;
    var keep = __i, all = pendingRows; pendingRows = null;
    all.forEach(function (p, id) { __i = p.i; drawRows(id, p.position, p.list, p.opts); });
    __i = keep;
  }
  function forget(id) { return !!pendingRows && pendingRows.delete(id); }
  function drawRows(id, position, list, opts) {
    // (called on every bar by some scripts: what it says when it refuses is written only then)
    function who(r) { return "bar.rows(" + JSON.stringify(id) + ")" + (r === undefined ? "" : " row " + (r + 1)); }
    var o = opts === undefined || opts === null ? {} : __oopts(opts, who()), out = [];
    if (!Array.isArray(list) || !list.every(Array.isArray)) __refuse("script:object", who() + " takes rows of [label, value, format]");
    function pick(a, b) { return a === undefined || a === null ? b : a; }
    // (2026-12-13, live check LC11) A TITLE ROW: 'header: [left, right]', and a 'label' / 'value' that is a word, not a
    // colour ('{ label: "Metric", value: "Value" }', the two columns' titles), read as that title row. It was refused as
    // "not a colour" and the whole build with it, twice in a row on the owner's ATR table.
    var isInk = function (c) { return typeof c !== "string" || __HEX.test(c.trim()); };
    var head = Array.isArray(o.header) ? o.header.slice(0, 2) : null;
    if (!isInk(o.label) || !isInk(o.value)) {
      head = head || [isInk(o.label) ? "" : o.label, isInk(o.value) ? "" : o.value];
      o = Object.assign({}, o, { label: isInk(o.label) ? o.label : undefined, value: isInk(o.value) ? o.value : undefined });
    }
    if (head) out.push(head.length < 2 ? [{ text: String(head[0]) }] : [{ text: String(head[0]) }, { text: String(head[1]) }]);
    for (var r = 0; r < list.length; r++) {
      var row = list[r], v = row[1], f = row[2], own = row[3] === undefined || row[3] === null ? {} : __oopts(row[3], who(r)), blank = v === null || v === undefined || (typeof v === "number" && !isFinite(v));
      if (f !== undefined && f !== null && !Object.prototype.hasOwnProperty.call(FORMATS, f)) __refuse("script:object", who(r) + ": the format is one of " + Object.keys(FORMATS).join(", ") + ", not " + JSON.stringify(f));
      if (f && !blank && typeof v !== "number") __refuse("script:object", who(r) + ": '" + f + "' formats a number, not " + JSON.stringify(v));
      if (typeof v === "boolean") v = v ? "Yes" : "No";
      // (2026-12-21, N535: "Max drawdown +0.62%" read as a gain) a drawdown is a size, never a result: no plus sign, no win colour
      if (f === "signedPct" && /draw-?\s?down/i.test(String(row[0]))) f = "pct";
      var text = blank ? "n/a" : f ? FORMATS[f](v) : v;
      // ⛔ nothing else is coloured: a cell that names no colour or size is drawn in the chart's own table look ('objectTableLook.js')
      var ink = f === "signedPct" && !blank && shows(Math.abs(v), 2) ? (v > 0 ? pick(o.up, "#26A69A") : pick(o.down, "#EF5350")) : o.value;
      var sz = pick(own.size, o.size), bg = own.bg;
      var left = { text: row[0], color: pick(own.label, o.label), bg: bg, size: sz };
      out.push(row.length < 2 ? [left] : [left, { text: text, color: pick(own.color, ink), bg: bg, size: sz }]);
    }
    return __draw.table(id, position, out, { bg: o.bg === null ? undefined : o.bg, border: o.border === null ? undefined : o.border });
  }
  // ⭐⭐ (2026-12-21, capability N535, 7 of 12 gradings: a trade's result printed as "0", "0.17", "-0.54") 'bar.fmt(value,
  // format)': the text 'bar.rows' writes for that number, for a label or a cell written by hand. 'signedPct' is a result
  // (+0.17%, -0.54%, and 0.00% for one that rounds to nothing, never -0.00%); a value there is none of reads "n/a".
  function fmt(v, f) {
    if (typeof f !== "string" || !Object.prototype.hasOwnProperty.call(FORMATS, f)) __refuse("script:object", "bar.fmt(value, format): the format is one of " + Object.keys(FORMATS).join(", ") + ", not " + JSON.stringify(f));
    return typeof v === "number" && isFinite(v) ? FORMATS[f](v) : "n/a";
  }
  function pct(part, whole) {
    part = __num(part); whole = __num(whole);
    return part === null || whole === null || whole === 0 ? null : (part / whole) * 100;
  }
  // ── whole shares that lose 'riskPct' of the account at the stop, never more than the account buys
  function size(o) {
    if (!o || typeof o !== "object") throw new Error("bar.size({ account, riskPct, stop }) takes one object");
    if (o.side !== undefined && o.side !== "long" && o.side !== "short") throw new Error("bar.size: side is 'long' or 'short', not " + JSON.stringify(o.side));
    var acct = __num(o.account), risk = __num(o.riskPct), stop = __num(o.stop), entry = o.entry === undefined ? __at("close", __i) : __num(o.entry);
    if (acct === null || risk === null || stop === null || entry === null || !(acct > 0) || !(risk > 0) || !(entry > 0) || !(stop > 0)) return null;
    var per = o.side === "short" ? stop - entry : entry - stop;
    if (!(per > 0)) return null;
    // (a count a rounding error short of a whole number is that number: 1000 / (50.1 - 50) is 10,000 shares)
    function whole(v) { var r = Math.round(v); return Math.abs(v - r) < 1e-6 * Math.max(1, Math.abs(v)) ? r : Math.floor(v); }
    // ⭐ (2026-12-20, set N N506: the cap quietly overrode the risk-based count) 'cap: false' returns the risk count alone;
    // the default keeps the buying-power cap, and the writer is told to say when it binds
    var byRisk = whole((acct * risk / 100) / per);
    return o.cap === false ? byRisk : Math.min(byRisk, whole(acct / entry));
  }
  // ── ⭐⭐ (2026-12-13, path-69-to-99 rank 7, state_machine-023: a reset on 'EV-FRL-D0', the LATEST report only, painted
  // nothing in 19 years) EACH EARNINGS REPORT, read once from the every-report days-since read 'EV-FRD-D0' by the
  // catalogue's own rule ('data_catalogue.DAYS_SINCE_RULE'): a report is known on the session the read falls (x < x[1]),
  // or where it first appears at 4 days at most. Point in time: bar t reads bars t and t-1 only. 'gap' is the opening
  // gap of that session (its open against the close before), in percent. A fund or an index (no reports) is never
  // 'reported'. A run's columns are new arrays, so the memo is the run's own.
  // ⭐⭐ (2026-12-22, scoring run X056) ON A CHART OF WEEKS OR MONTHS the same rule finds the week or month a report became
  // known in: the count is to the bar's last session, so a first count is as long as the bar at most, not 4 days. The open
  // of such a bar against the close before is a week's or a month's move, not the report's gap, so 'gap' has no value there
  // and the indicator says so ('gapBlank'). A read with no value on any bar there is one the chart cannot place: 'reported'
  // has no value either, never "no report".
  // ⭐⭐ (2026-12-31) BELOW A DAY the read is the last FINISHED day's, so its fall is seen a session late, on the first bar of the
  // day after the reaction (a premarket one, where those are shown), and that bar's open against the bar before is no report's
  // gap: a program anchored on the reaction began a day late or, asking for a regular bar, never. The host hands the sessions
  // the reports became known in ('<read>|reports': {known, on}, two lists of dates), and the report is placed on the FIRST
  // REGULAR BAR of that session, its gap that bar's open against the last regular close before it. Point in time: a session
  // on or before the bar's own is all a bar reads. Handed none, it is as before.
  var EARN = "EV-FRD-D0", earnMemo = null, barDays = 0, gapAsked = false, belowADay = false, sessionOn = null;
  /** The reports the host handed beside the read on a chart below a day, or null. */
  function reportsHeld() {
    var held = belowADay ? __dvData[EARN + "|reports"] : null;
    return held && Array.isArray(held.known) && Array.isArray(held.on) ? held : null;
  }
  function dayNumber(iso) { return Math.round(Date.parse(iso + "T00:00:00Z") / DAY); }
  function reportsBelowADay(held, n) {
    var rep = [], since = [], gap = [], days = [], last = -1, lastGap = null, lastDay = null, lastRegular = -1, next = 0, on = null;
    for (var q = 0; q < n; q++) {
      var s = sessionOn(q), day = __tradeRegular(s) ? s.day : null, r = false;
      if (day !== null && day !== lastDay) {
        for (; next < held.known.length && held.known[next] <= day; next++) {
          on = held.on[next];
          r = lastDay !== null || held.known[next] === day;          // one from before the chart's first session is no event here
        }
        if (r) {
          var op = __at("open", q), pc = lastRegular >= 0 ? __at("close", lastRegular) : null;
          last = q; lastGap = op !== null && pc !== null && pc > 0 ? (op / pc - 1) * 100 : null;
        }
        lastDay = day;
      }
      if (day !== null) lastRegular = q;
      rep[q] = r; since[q] = last < 0 ? null : q - last; gap[q] = last < 0 ? null : lastGap;
      days[q] = on && s ? dayNumber(s.day) - dayNumber(on) : null;
    }
    return { rep: rep, since: since, gap: gap, days: days, blank: held.known.length === 0 };
  }
  /** Is bar t one a report is known from ('bar.earnings().reported')? False where the read is not listed or not supplied. */
  function reportedAt(t) { var d = __dataSeries && __dataSeries[EARN]; return !!d && !!reportsOf(d).rep[t]; }
  function reportsOf(d) {
    if (!earnMemo || earnMemo.col !== d) {
      var held = reportsHeld();
      if (held) {
        earnMemo = reportsBelowADay(held, d.length); earnMemo.col = d;
        return earnMemo;
      }
      var rep = [], since = [], gap = [], last = -1, lastGap = null;
      for (var q = 0; q < d.length; q++) {
        var x = d[q], p = q > 0 ? d[q - 1] : null;
        var r = x !== null && (p !== null ? x < p : x <= (barDays > 8 ? 31 : barDays > 2 ? 7 : 4));
        if (r) {
          last = q;
          var op = __at("open", q), pc = q > 0 ? __at("close", q - 1) : null;
          lastGap = op !== null && pc !== null && pc > 0 ? (op / pc - 1) * 100 : null;
        }
        rep[q] = r; since[q] = last < 0 ? null : q - last; gap[q] = last < 0 ? null : lastGap;
      }
      earnMemo = { col: d, rep: rep, since: since, gap: gap, blank: d.every(function (v) { return v === null; }) };
    }
    return earnMemo;
  }
  function earnings() {
    var d = __dataSeries && __dataSeries[EARN];
    // ⭐ (2026-12-20, set N N109) LISTED BUT NOT SUPPLIED is a symbol with no reports (a fund, an index) or a chart the read
    // does not reach: no report on any bar, never a stopped run. ⚰️ It threw "list it in the indicator's data" at a script
    // that had listed it, and the whole indicator (its lines, its labels) drew nothing on SPY 5m.
    if (!d && __declaredData.indexOf(EARN) >= 0) return { reported: false, barsSince: null, daysSince: null, gap: null };
    if (!d) throw new Error("bar.earnings() reads '" + EARN + "': list it in the indicator's data, data: ['" + EARN + "']");
    var m = reportsOf(d);
    if (barDays > 2) return { reported: m.blank ? null : !!m.rep[__i], barsSince: m.since[__i] === undefined ? null : m.since[__i],
      daysSince: d[__i] === undefined ? null : d[__i], get gap() { gapAsked = true; return null; } };
    return { reported: !!m.rep[__i], barsSince: m.since[__i] === undefined ? null : m.since[__i],
             daysSince: m.days ? m.days[__i] : d[__i] === undefined ? null : d[__i], gap: m.gap[__i] === undefined ? null : m.gap[__i] };
  }
  // ── ⭐⭐ (2026-12-30) THE OPTIONS PICTURE AS IT STANDS NOW, on the newest bar of any chart: the walls, zero gamma and every strike
  // UCT read. The host hands it at the end of a column as long as the bars ('<id>|now', 'optionsNow.js'), newest bar first:
  // asOf, spot, call wall, put wall, zero gamma, how many strikes, then five numbers a strike. It is a reading of NOW: null on
  // every earlier bar, and null where UCT holds none. (No read of where the chart ends, '__liveRead': the reading is said to be
  // of now, so an alert may be set on it; the bar it was read on moves with the chart by its nature.)
  var OPTIONS = "EV-FOS-D0";
  function options() {
    if (__declaredData.indexOf(OPTIONS) < 0) throw new Error("bar.options() reads '" + OPTIONS + "': list it in the indicator's data, data: ['" + OPTIONS + "']");
    if (__i !== __n - 1) return null;
    var col = __dvData[OPTIONS + "|now"], at = Array.isArray(col) ? col.length - 1 : -1;
    function read(k) { return at - k >= 0 ? __num(col[at - k]) : null; }
    var count = read(5), out = [];
    if (!count) return null;
    for (var q = 0; q < count; q++) {
      var b = 6 + 5 * q, co = read(b + 1) || 0, po = read(b + 2) || 0, cg = read(b + 3) || 0, pg = read(b + 4) || 0;
      out.push({ strike: read(b), callOI: co, putOI: po, totalOI: co + po, callGex: cg, putGex: pg, netGex: cg + pg });
    }
    return { asOf: read(0), spot: read(1), callWall: read(2), putWall: read(3), zeroGamma: read(4), strikes: out };
  }
  // ── ⭐⭐ (2026-12-31) THREE LISTS AS THEY STAND NOW, on the newest bar of any chart ('pictures.js'; the server's 'chart_pictures'):
  // the trades members of Congress disclosed, revenue by product and region, and the last earnings calls. Each is one object
  // under '<read>|now'; null on every earlier bar and where UCT holds none. An answer is made of new objects each time (a program
  // may write on what it is handed), and a day in it comes with the bar of this chart that day falls on, null off the chart.
  var CONGRESS = "EV-FCX-D0", SEGMENTS = "EV-FSG-D0", CALLS = "EV-FCL-D0";
  // and five more ('chart_lists'): news headlines, dark-pool blocks, options-flow prints, 13F holders, the options chain
  var HEADLINES = "EV-FHL-D0", BLOCKS = "EV-FDB-D0", PRINTS = "EV-FPR-D0", HOLDERS = "EV-FTH-D0", CHAIN = "EV-FCH-D0";
  function pictures(sessionAt, times, daily) {
    var days = null, lows = null;
    function held(id, who) {
      if (__declaredData.indexOf(id) < 0) throw new Error("bar." + who + "() reads '" + id + "': list it in the indicator's data, data: ['" + id + "']");
      if (__i !== __n - 1) return null;
      var p = __dvData[id + "|now"];
      return p && typeof p === "object" && !Array.isArray(p) ? p : null;
    }
    // a day below a week is on the first bar of that day or, a weekend or a holiday, of the next one; on a chart of weeks or
    // months it is on the bar it is inside
    function barOn(day) {
      if (!days) { days = []; for (var q = 0; q < __n; q++) { var s = sessionAt(q); days.push(s ? s.day : ""); } }
      if (!day || !__n || day < days[0]) return null;
      var lo = 0, hi = __n;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (days[mid] < day) lo = mid + 1; else hi = mid; }
      if (barDays > 2) return lo < __n && days[lo] === day ? lo : lo - 1;
      return lo < __n ? lo : null;
    }
    /** The bar a moment is inside, below a day; the bar of its day where that day holds no bar at or before it. */
    function barAt(at, day) {
      if (daily || __num(at) === null || !__n) return barOn(day);
      var lo = 0, hi = __n;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (times[mid] <= at * 1000) lo = mid + 1; else hi = mid; }
      var s = lo > 0 ? sessionAt(lo - 1) : null;
      return s && s.day === day ? lo - 1 : barOn(day);
    }
    /** What a program asked to find, in small letters, each once. */
    function wordsOf(words) {
      var asked = words === undefined || words === null ? [] : Array.isArray(words) ? words : [words];
      return asked.map(function (w) { return String(w).toLowerCase().trim(); }).filter(function (w, k, all) { return w && all.indexOf(w) === k; });
    }
    function copyOf(o, more) { var out = {}, k; for (k in o) out[k] = o[k]; for (k in more) out[k] = more[k]; return out; }
    function headlines(words) {
      var asked = wordsOf(words), p = held(HEADLINES, "headlines");
      if (!p) return null;
      return p.items.filter(function (h) {
        var low = h.title.toLowerCase();
        return !asked.length || asked.some(function (w) { return said(low, w)[1] > 0; });
      }).map(function (h) {
        return { title: h.title, source: h.source, day: h.day, time: h.time, mood: h.mood, kind: h.kind, bar: barAt(h.at, h.day),
          knownBar: h.known ? barAt(h.at, h.known) : null };
      });
    }
    function timed(x) { var o = copyOf(x, { bar: barAt(x.at, x.day) }); delete o.at; return o; }
    function blocks() {
      var p = held(BLOCKS, "blocks");
      return p ? { blocks: p.items.map(timed), of: p.of, since: p.since, total: p.total } : null;
    }
    function prints() {
      var p = held(PRINTS, "prints");
      return p ? { prints: p.items.map(timed), of: p.of, since: p.since, contracts: p.contracts.map(function (c) { return copyOf(c); }) } : null;
    }
    function holders() {
      var p = held(HOLDERS, "holders");
      return p ? { quarter: p.quarter, holders: p.items.map(function (h) { return copyOf(h); }) } : null;
    }
    function chain(o) {
      var want = o && o.days !== undefined ? __num(o.days) : 0, p = held(CHAIN, "chain");
      if (want === null) throw new Error("bar.chain({ days }) takes a number of days, not " + JSON.stringify(o.days));
      if (!p) return null;
      var leg = p.items.reduce(function (a, b) { return Math.abs(b.days - want) < Math.abs(a.days - want) ? b : a; });
      return { expiry: leg.expiry, days: leg.days, spot: leg.spot, move: leg.move, contracts: leg.contracts.map(function (c) { return copyOf(c); }),
        expiries: p.items.map(function (x) { return { expiry: x.expiry, days: x.days, move: x.move }; }) };
    }
    function congress() {
      var p = held(CONGRESS, "congress");
      if (!p) return null;
      var buys = 0, sells = 0, list = p.trades.map(function (t) {
        if (t.disclosed && p.asOf * 1000 - msOf(t.disclosed) <= 90 * DAY) { if (t.side === "buy") buys++; else if (t.side === "sell") sells++; }
        return { member: t.member, chamber: t.chamber, owner: t.owner, side: t.side, amount: t.amount, low: __num(t.low), high: __num(t.high),
          asset: t.asset, traded: t.traded, disclosed: t.disclosed, lag: __num(t.lag), tradedBar: barOn(t.traded), disclosedBar: barOn(t.disclosed) };
      });
      return { trades: list, buys: buys, sells: sells, missing: p.missing.slice() };
    }
    function segments(o) {
      var by = (o && o.by) || "product", period = (o && o.period) || "year";
      if (by !== "product" && by !== "region") throw new Error("bar.segments({ by }) takes 'product' or 'region', not " + JSON.stringify(by));
      if (period !== "year" && period !== "quarter") throw new Error("bar.segments({ period }) takes 'year' or 'quarter', not " + JSON.stringify(period));
      var p = held(SEGMENTS, "segments"), list = p ? p[by][period] : [];
      if (!list.length) return null;
      return list.map(function (x) {
        // the same period a year before it: its fiscal period ended about a year earlier
        var was = list.filter(function (w) { var d = (msOf(x.end) - msOf(w.end)) / DAY; return d >= 350 && d <= 380; })[0];
        return { label: x.label, end: x.end, bar: barOn(x.end), currency: x.currency, total: __num(x.total), segments: x.segments.map(function (s) {
          var old = was ? was.segments.filter(function (w) { return w[0] === s[0]; })[0] : null;
          return { name: s[0], revenue: __num(s[1]), share: __num(s[2]), growth: old && old[1] > 0 && __num(s[1]) !== null ? (s[1] / old[1] - 1) * 100 : null };
        }) };
      });
    }
    function wordish(ch) { return (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9"); }
    /** Where the whole word (or phrase) stands in the text, its plural and its 's counted with it: [first place, how many]. */
    function said(low, word) {
      var first = -1, count = 0;
      for (var at = low.indexOf(word); at >= 0; at = low.indexOf(word, at + word.length)) {
        if (at > 0 && wordish(low.charAt(at - 1))) continue;
        var after = low.substr(at + word.length, 3);
        if (wordish(after.charAt(0)) && !(after.charAt(0) === "s" && !wordish(after.charAt(1))) && !(after.slice(0, 2) === "es" && !wordish(after.charAt(2)))) continue;
        if (first < 0) first = at;
        count++;
      }
      return [first, count];
    }
    /** The sentence around a place in the text, 240 characters of it at most. */
    function sentenceAt(text, at) {
      var from = 0, to = text.length;
      [". ", "? ", "! "].forEach(function (stop) {
        var a = at > 0 ? text.lastIndexOf(stop, at - 1) : -1, b = text.indexOf(stop, at);
        if (a >= 0) from = Math.max(from, a + 2);
        if (b >= 0) to = Math.min(to, b + 1);
      });
      if (to - from <= 240) return text.slice(from, to);
      var start = Math.max(from, Math.min(at - 100, to - 240));
      return (start > from ? "..." : "") + text.slice(start, start + 240) + (start + 240 < to ? "..." : "");
    }
    function calls(words) {
      var asked = wordsOf(words), p = held(CALLS, "calls");
      if (!p || !p.calls.length) return null;
      if (!lows) lows = p.calls.map(function (c) { return c.turns.map(function (t) { return t[1].toLowerCase(); }); });
      return p.calls.map(function (c, k) {
        var count = 0, quote = null, speaker = null;
        for (var t = 0; t < c.turns.length; t++) for (var w = 0; w < asked.length; w++) {
          var r = said(lows[k][t], asked[w]);
          count += r[1];
          if (r[1] && quote === null) { quote = sentenceAt(c.turns[t][1], r[0]); speaker = c.turns[t][0] || null; }
        }
        return { quarter: c.quarter, date: c.date, bar: barOn(c.date), words: c.words, count: asked.length ? count : null,
          per1000: asked.length && c.words > 0 ? count / c.words * 1000 : null, quote: quote, speaker: speaker };
      });
    }
    // (2026-12-31) a build written with the lists' names guessed (s.annual, chain.expirations) read nothing and drew an empty table
    // under a reply that described a full one. The door's check hands made entries marked 'check': there, a name an answer does not
    // have stops the run and says the ones it has. A member's chart is handed its own list, with no mark, and nothing is wrapped.
    function named(v, who) {
      if (!v || typeof v !== "object") return v;
      var list = Array.isArray(v), k;
      for (k in v) v[k] = named(v[k], list ? who + "[" + k + "]" : who + "." + k);
      var has = Object.keys(list ? v[0] || {} : v).join(", ");
      return new Proxy(v, { get: function (t, key) {
        if (typeof key !== "string" || key in t || key === "toJSON" || (list && String(Number(key)) === key)) return t[key];
        throw new Error(who + (list ? " is a list, with no '" + key + "'" + (has ? "; each entry has " + has : "") : " has no '" + key + "'; it has " + has));
      } });
    }
    function checked(id, who, read) {
      return function (o) {
        var v = read(o), p = v ? __dvData[id + "|now"] : null;
        return p && p.check === true ? named(v, "bar." + who + "()") : v;
      };
    }
    return { congress: checked(CONGRESS, "congress", congress), segments: checked(SEGMENTS, "segments", segments), calls: checked(CALLS, "calls", calls),
      headlines: checked(HEADLINES, "headlines", headlines), blocks: checked(BLOCKS, "blocks", blocks), prints: checked(PRINTS, "prints", prints),
      holders: checked(HOLDERS, "holders", holders), chain: checked(CHAIN, "chain", chain) };
  }
  /** The new names, on this run's 'bar' and on 'bar.ta'. */
  function add(bar, sessionAt, daily, times) {
    // how long a bar is (its length, never a value of one): the shortest step between two. A chart of weeks holds no one session
    var gap = Infinity;
    for (var q = 1; q < times.length; q++) if (times[q] - times[q - 1] > 0) gap = Math.min(gap, times[q] - times[q - 1]);
    barDays = daily && gap !== Infinity ? gap / DAY : 0; gapAsked = false; belowADay = !daily; sessionOn = sessionAt;
    var kind = !daily ? "intraday" : gap !== Infinity && gap > 2 * DAY ? null : "daily";
    var at = kind ? sessions(sessionAt, gap, kind) : null;
    function name(on, k, v) { if (!(k in on)) Object.defineProperty(on, k, { value: v, writable: true, configurable: true, enumerable: false }); }
    Object.defineProperty(bar, "day", { configurable: true, enumerable: false,
      get: function () { return dayOf(at, __i); },
      set: function (v) { Object.defineProperty(bar, "day", { value: v, writable: true, configurable: true, enumerable: true }); } });
    name(bar, "pct", pct); name(bar, "size", size); name(bar, "rows", rows); name(bar, "earnings", earnings); name(bar, "options", options);
    // (2026-12-13) is this bar inside a session window ("0930-1600", "1800-0200:23456"), in New York or a UTC zone
    name(bar, "inSession", function (spec, tz) { return __inSession(times[__i], sessionAt(__i), daily, spec, tz); });
    name(bar, "fmt", fmt); name(bar, "calendar", calendar(sessionAt, !kind));
    var lists = pictures(sessionAt, times, daily);
    Object.keys(lists).forEach(function (k) { name(bar, k, lists[k]); });
    // (2026-12-15) bar.gradient / bar.alpha were taken back out: bisect H measured them -- builds that reached for them washed
    // colours out (aesthetics -1.29 across set d; -4.9 on the ideas that used alpha). Colours stay '#RRGGBB(AA)' literals.
    name(bar.ta, "support", function (n) { return level(n, false); });
    name(bar.ta, "resistance", function (n) { return level(n, true); });
    name(bar.ta, "pivothigh", function (l, r, src) { return typeof l === "string" ? pivot(r, src, l, true) : pivot(l, r, src, true); });
    name(bar.ta, "pivotlow", function (l, r, src) { return typeof l === "string" ? pivot(r, src, l, false) : pivot(l, r, src, false); });
  }
  return { add: add, closeMinute: closeMinute, dayKind: dayKind, flush: flush, forget: forget, reportedAt: reportedAt, onItsSession: function () { return !!reportsHeld(); }, gapBlank: function () { return gapAsked; } };
})();
// ⭐⭐⭐ (2026-12-12, change B of the plan to beat Deepvue) THE LIBRARY: the helpers a member's program used to write by hand
// (session and anchored VWAP with bands, supertrend, DMI / ADX, percent rank and percentiles, linear regression, running
// totals and extremes since an event, the value when an event last fired, pivot-point levels, a zigzag, ...), each one
// TradingView's own definition, checked bar for bar against UCT's engine in 'jsLaneLibrary.test.js'. Every one is listed
// for the writer in ONE table generated from 'helperTable.json', which that test holds equal to what this file attaches.
// ⛔ Like '__parts', each is a NEW name on 'bar.ta', left out of Object.keys(bar.ta); a script's own name of the same
// spelling keeps its own. Each is pure in the series' history (one forward pass, kept per argument list), never in which
// bars it was called on, and returns null where it has no value.
var __lib = (function () {
  var UNITS = ["D", "W", "M", "Q", "Y"];
  function whole(n, who, min) {
    if (typeof n !== "number" || !(n >= min) || Math.floor(n) !== n) throw new Error("bar.ta." + who + " needs a whole number of at least " + min + ", got " + JSON.stringify(n));
    return n;
  }
  function fin(v) { return typeof v === "number" && isFinite(v); }
  /** A per-argument state caught up, bar by bar, to bar j: 'step(state, t)' answers bar t, once. */
  function walk(key, j, init, step) {
    var m = __memo[key];
    if (!m) m = __memo[key] = { i: -1, vals: [], s: init() };
    while (m.i < j) { var t = m.i + 1; m.vals[t] = step(m.s, t); m.i = t; }
    return j >= 0 ? m.vals[j] : null;
  }
  function copy(o) { if (!o || typeof o !== "object") return o; var c = {}; for (var k in o) c[k] = o[k]; return c; }
  function wmaAt(src, len, j) {
    if (j - len + 1 < 0) return null;
    var s = 0, d = 0;
    for (var k = 0; k < len; k++) { var v = __at(src, j - len + 1 + k); if (v === null) return null; s += v * (k + 1); d += k + 1; }
    return s / d;
  }
  // ── does an anchor restart on bar t: a New York period ('D' a session day, 'W', 'M', 'Q', 'Y'; the chart's first bar
  // starts one), 'RTH' the regular session, or the name of a series set with bar.set that is non-zero on the bars it restarts
  function anchorKey(anchor, who) {
    if (typeof anchor !== "string" || !anchor) throw new Error("bar.ta." + who + ": the anchor is 'D', 'W', 'M', 'Q', 'Y', 'RTH' or the name of a series set with bar.set");
    return anchor;
  }
  function periodOf(unit, t) {
    var s = __sessionAt ? __sessionAt(t) : null;
    if (!s) return null;
    return unit === "D" ? s.day : __PERIOD_KEYS[unit](s.day);
  }
  function fires(anchor, t) {
    if (UNITS.indexOf(anchor) >= 0) return t === 0 || periodOf(anchor, t) !== periodOf(anchor, t - 1);
    var c = __at(anchor, t);
    return c !== null && c !== 0;
  }
  // ⭐ (2026-12-25) THE ANCHOR 'RTH': the regular session alone. 'D' restarts on the New York day's first bar, 04:00 on an
  // extended-hours chart, so its line carries the pre-market's volume into the open. 'RTH' restarts on the bar that holds
  // the 09:30 open (or the day's first regular bar, when that one is missing) and has no value outside the session. Its
  // bars are bar.session.regular's and .opens's own: an hourly chart's 09:00 bar holds the open, so the sum starts there.
  // On daily and longer bars every bar is a session of its own. A series a script set as 'RTH' keeps that name.
  function regularDay(t) {
    var s = __sessionAt ? __sessionAt(t) : null;
    return s && (s.regular || s.opens) ? s.day : null;
  }
  // ⭐⭐ (2027-01-01, multi_part-013) A YEAR, QUARTER OR MONTH THAT BEGAN BEFORE AN INTRADAY CHART'S FIRST BAR. ⚰️ A 5 minute chart
  // holds some weeks, and "VWAP from the start of the year" was summed from its first bar: a wrong number under a true name (the
  // same one as the VWAP from the chart's high, so the two lines stood on each other). Now the days before the chart are
  // summed from the daily bars where the program declares 'D' (each day's own price times its volume), from the chart's first
  // whole day on; without them the line has no value until a period begins on the chart. A ported program keeps its own.
  function beganEarlier(unit) {
    if (unit === "D" || unit === "W" || UNITS.indexOf(unit) < 0 || __portedAnswers() || !__dvResolution().isintraday) return false;
    var s = __sessionAt ? __sessionAt(0) : null;
    if (!s) return false;
    var key = periodOf(unit, 0), missed = 0;
    for (var ms = Date.parse(s.day + "T00:00:00Z") - 86400000; ; ms -= 86400000) {
      var day = new Date(ms).toISOString().slice(0, 10), wd = new Date(ms).getUTCDay();
      if (__PERIOD_KEYS[unit](day) !== key) break;
      if (wd !== 0 && wd !== 6 && day.slice(5) !== "01-01") missed++;
    }
    return missed > 1 || (missed === 1 && s.afterHoliday !== true);
  }
  // the period's daily bars before 'day', summed; null where they are not held back to its start
  function daysBefore(src, unit, day) {
    if (__readsSupplied === null || __tfs.indexOf("D") < 0 || ["open", "high", "low", "close", "hl2", "hlc3", "ohlc4"].indexOf(src) < 0) return null;
    var of = function (f) { return __readCol("", "D", f, "raw"); };
    var tm = of("time"), O = of("open"), H = of("high"), L = of("low"), C = of("close"), V = of("volume");
    var key = __PERIOD_KEYS[unit](day), r = { pv: 0, v: 0, ppv: 0 }, before = false;
    for (var k = 0; k < tm.length; k++) {
      var d = __isoDay(tm[k]);
      if (d === null) continue;
      if (d >= day) break;
      if (__PERIOD_KEYS[unit](d) !== key) { before = true; continue; }
      var p = src === "open" ? O[k] : src === "high" ? H[k] : src === "low" ? L[k] : src === "close" ? C[k] : src === "hl2" ? (H[k] + L[k]) / 2
        : src === "hlc3" ? (H[k] + L[k] + C[k]) / 3 : (O[k] + H[k] + L[k] + C[k]) / 4;
      if (!fin(p) || !fin(V[k])) return null;
      r.pv += p * V[k]; r.v += V[k]; r.ppv += V[k] * p * p;
    }
    return before ? r : null;
  }
  // ── TradingView's anchored ta.vwap, summed from each restart: null before the first restart, and a bar with no price
  // or volume leaves no value until the next restart (Pine's na + x). The deviation is the volume-weighted one its bands use
  function vwapAt(src, anchor, j) {
    return walk("__vwap|" + src + "|" + anchor, j, function () { return { pv: NaN, v: NaN, ppv: NaN }; }, function (s, t) {
      var rth = anchor === "RTH" && !__S[anchor], day = rth ? regularDay(t) : null;
      if (rth && day === null) return null;
      var p = __at(src, t), vol = __at("volume", t);
      var pv = p === null || vol === null ? NaN : p * vol, ppv = p === null || vol === null ? NaN : vol * (p * p), vv = vol === null ? NaN : vol;
      if (t === 0 && !rth && beganEarlier(anchor)) s.late = __sessionAt(0).day;
      if (s.late && (t === 0 || !fires(anchor, t))) {
        var now = __sessionAt(t), held = now && now.day !== s.late ? daysBefore(src, anchor, now.day) : null;
        if (now && now.day !== s.late) s.late = null;              // the chart's first whole day: from here on it runs as any other
        if (held === null) return null;
        s.pv = held.pv + pv; s.v = held.v + vv; s.ppv = held.ppv + ppv;
      } else if (rth ? day !== regularDay(t - 1) : fires(anchor, t)) { s.late = null; s.pv = pv; s.v = vv; s.ppv = ppv; } else { s.pv += pv; s.v += vv; s.ppv += ppv; }
      if (!(s.v > 0) || !fin(s.pv)) return null;
      var w = s.pv / s.v, varc = s.ppv / s.v - w * w;
      return { vwap: w, dev: Math.sqrt(varc < 0 ? 0 : varc) };
    });
  }
  function vwap(src, anchor) {
    src = src === undefined ? "hlc3" : src; anchor = anchorKey(anchor === undefined ? "D" : anchor, "vwap");
    var r = vwapAt(src, anchor, __i); return r ? r.vwap : null;
  }
  function vwapBands(src, anchor, mult) {
    src = src === undefined ? "hlc3" : src; anchor = anchorKey(anchor === undefined ? "D" : anchor, "vwapBands");
    mult = mult === undefined ? 1 : mult;
    var r = vwapAt(src, anchor, __i);
    return r ? { vwap: r.vwap, upper: r.vwap + mult * r.dev, lower: r.vwap - mult * r.dev } : { vwap: null, upper: null, lower: null };
  }
  // ── the VWAP from bar 'index' (this bar or an earlier one, a bar.index) to this bar: an anchor found later is still summed
  // from its own bar
  function avwap(index, src) {
    src = src === undefined ? "hlc3" : src;
    if (typeof index !== "number" || !isFinite(index) || Math.floor(index) !== index || index < 0) throw new Error("bar.ta.avwap(index): index is a bar index (bar.index of the anchor bar), got " + JSON.stringify(index));
    if (index > __i) return null;
    var key = "__avwap|" + src + "|" + index, m = __memo[key];
    if (!m) m = __memo[key] = { i: index - 1, pv: 0, v: 0, ok: true, vals: [] };
    while (m.i < __i) {
      var t = m.i + 1, p = __at(src, t), vol = __at("volume", t);
      if (p === null || vol === null) m.ok = false; else { m.pv += p * vol; m.v += vol; }
      m.vals[t] = m.ok && m.v > 0 ? m.pv / m.v : null; m.i = t;
    }
    return m.vals[__i];
  }
  // ── running totals and extremes: from the chart's first bar ('cum') or from the last bar a series set with bar.set was
  // non-zero, that bar included (null before it fires); a bar with no value of 'src' is null there and the total is held
  function since(kind, cond, src, j) {
    return walk("__since|" + kind + "|" + cond + "|" + src, j, function () { return { on: cond === null, v: kind === "sum" ? 0 : null }; }, function (s, t) {
      if (cond !== null) { var c = __at(cond, t); if (c !== null && c !== 0) { s.on = true; s.v = kind === "sum" ? 0 : null; } }
      if (!s.on) return null;
      var x = __at(src, t);
      if (x === null) return null;
      if (kind === "sum") s.v += x; else if (s.v === null || (kind === "max" ? x > s.v : x < s.v)) s.v = x;
      return s.v;
    });
  }
  function needName(cond, who) { if (typeof cond !== "string" || !cond) throw new Error("bar.ta." + who + ": the event is the name of a series set with bar.set (non-zero on the bars it fires)"); return cond; }
  // ── TradingView's ta.valuewhen: 'src' on the bar where the event fired 'occurrence' times back (0 the latest)
  function valuewhen(cond, src, occurrence) {
    needName(cond, "valuewhen"); occurrence = occurrence === undefined ? 0 : whole(occurrence, "valuewhen", 0);
    var at = walk("__when|" + cond, __i, function () { return { idx: [] }; }, function (s, t) {
      var c = __at(cond, t); if (c !== null && c !== 0) s.idx.push(t); return s.idx.length;
    });
    var list = __memo["__when|" + cond].s.idx, k = at - 1 - occurrence;
    return k >= 0 ? __at(src, list[k]) : null;
  }
  // ── TradingView's ta.supertrend(factor, atrPeriod) on hl2 and ta.atr; 'dir' is 1 while price is above it (TradingView's -1)
  // (2026-12-22) a missing bar goes through its published lines as any other, a comparison with no value being false: the
  // line stands, and the bar after it starts below (direction 1 while the ATR one bar back has no value), as on the first bar
  function supertrend(factor, len) {
    factor = factor === undefined ? 3 : factor; len = whole(len === undefined ? 10 : len, "supertrend", 1);
    __ta.atr(len);
    var r = walk("__st|" + factor + "|" + len, __i, function () { return { up: null, dn: null, st: null, dir: null }; }, function (s, t) {
      var atr = __recursive("rma", "__tr", len, 1 / len, t), atr1 = t > 0 ? __recursive("rma", "__tr", len, 1 / len, t - 1) : null;
      var h = __at("high", t), l = __at("low", t), c = __at("close", t), c1 = __at("close", t - 1);
      var gap = atr === null || h === null || l === null;
      if (gap && !s.on) { s.up = null; s.dn = null; s.st = null; return null; }
      s.on = true;
      var mid = gap ? null : (h + l) / 2, lo = gap ? null : mid - factor * atr, hi = gap ? null : mid + factor * atr;
      var pLo = s.dn === null ? 0 : s.dn, pHi = s.up === null ? 0 : s.up, pSt = s.st;
      if (!((lo !== null && lo > pLo) || (c1 !== null && c1 < pLo))) lo = pLo;
      if (!((hi !== null && hi < pHi) || (c1 !== null && c1 > pHi))) hi = pHi;
      var dir;
      if (atr1 === null) dir = 1;
      else if (pSt === pHi) dir = c !== null && c > hi ? -1 : 1;
      else dir = c !== null && c < lo ? 1 : -1;
      s.dn = lo; s.up = hi; s.st = dir === -1 ? lo : hi;
      // (2026-12-22) an upper band of 0 is no band yet (Pine's nz() of none, with no close before it): no line there, never 0
      return s.st === null || (dir === 1 && hi === 0) ? null : { value: s.st, dir: -dir };
    });
    return r ? copy(r) : { value: null, dir: null };
  }
  // ── ⭐⭐ (2026-12-20, set N N189 / N496 / N574; reworked 2026-12-21 after a six-sample drive: 16 of 18 builds wrote their own
  // machine, and the two that called the first cut sat in 'rally' for five years, because a rally attempt past 'maxDay' had
  // no way out) THE MARKET CYCLE, one tested machine in which EVERY STATE HAS AN EXIT.
  //   'correction' the low reached pct% under the reference high     -> 'rally' (day 1) | 'uptrend' (recovered)
  //   'rally'      a rally attempt: day 1 was the first up close     -> 'uptrend' (follow-through day, or recovered)
  //                                                                     | 'correction' (rally low undercut, or maxDay passed)
  //   'uptrend'    confirmed (and where the bars open: no correction seen yet) -> 'pressure' | 'correction'
  //   'pressure'   distMax or more live distribution days            -> 'uptrend' (they expired) | 'correction'
  // THE REFERENCE HIGH is the highest high of the last 'highLen' bars, never looking back past the low of the latest
  // correction: a market 3% off its low is not "8% under the old high" all over again (one decline is one correction).
  // THE RALLY LOW is the lowest low since the correction began, day 1's bar included; a low under it ('failed') goes back to
  // 'correction' from 'rally', 'uptrend' or 'pressure', and the first up close from there (that bar included) is a new day 1.
  // A FOLLOW-THROUGH DAY is day minDay..maxDay closing gain% or more above the session before, on more volume than it when
  // 'volume' is true ('waive': the volume test is dropped on the exchange's 13:00 closes, or on bars where a named series is
  // non-zero). With a 'maxDay', an attempt that reaches it unconfirmed has 'lapsed': back to 'correction', and day 1 needs a
  // down close first. RECOVERED: a close above every high of the 'highLen' bars before it ends a correction or an attempt
  // with no follow-through day (a market at a new high is not correcting), so neither can outlast the window it is measured in.
  // A DISTRIBUTION DAY closes distPct% or more down on more volume than the session before. It stays live for distLen bars,
  // or until a close distGain% above its own close, and the list starts empty at each new uptrend. 'symbol' runs the whole
  // machine on another declared symbol's bars (an index ETF), on the chart's own bar indexes; a bar that symbol has no bar
  // for changes nothing, and "the session before" is its last bar.
  // (2026-12-22, rig N496, six of six builds) 'exit' is the MEMBER'S OWN END of a confirmed uptrend. Asked to keep a
  // follow-through day "on until the rally low is undercut", every build read the state above, which also ends on a new
  // decline from the uptrend's high: the shading stopped with the low never touched. exit: 'rallyLow' drops that second way
  // out for an uptrend a follow-through day began (and only for it: the opening uptrend and a recovered one have no
  // follow-through day's low to wait for, so they still correct on the decline, and every state still has an exit).
  // ⭐⭐ (2026-12-22, the drive of that option) WITH 'rallyLow' THE CYCLE KEPT NO COUNT WHILE THE SIGNAL WAS ON: no later decline
  // of pct% began a correction, so in a rising market the first follow-through day's signal stayed on for years. The count now
  // runs underneath exactly as with 'any' (one machine, 'cycle' below); the option only says what is ON over it. A SIGNAL is an
  // uptrend a follow-through day began. It is on from that day until the first of two ends:
  //   its own rally low is undercut ('failed'), or
  //   a later correction's new attempt gets its own follow-through day: that signal takes over, on its own, higher, low ('ftd').
  // While a signal is on over a later correction the state stays 'uptrend' or 'pressure' and 'newCount' is that count:
  // { state 'correction' | 'rally', daysInRally, day1Bar, rallyLow, rallyLowBar, correction, day1, failed, lapsed } (the last four
  // true on the bar they happen), else null. It ends in a follow-through day, a recovery, or with the signal.
  // 'signalLow' and 'signalLowBar' are the low that ends the signal, given exactly while one is on, whatever 'exit' is.
  // ⭐⭐ (2026-12-22, nine of nine written programs misread the fields above) TWO PLAIN ANSWERS, THE SAME WHATEVER 'exit' IS:
  //   'on'   a signal is on: from its follow-through day until a low under that day's own rally low. A later correction that has
  //          not undercut it leaves it on; that correction's own follow-through day takes it over, on its own low.
  //   'off'  that undercut, on its bar only ('failed' is also true where an attempt fails with no signal on).
  var MC_OPTS = ["symbol", "pct", "highLen", "minDay", "maxDay", "gain", "volume", "waive", "exit", "distPct", "distLen", "distGain", "distMax"];
  var MC_ON = { on: true, off: false }, MC_OFF = { on: false, off: true }, MC_NONE = { on: false, off: false };
  function marketCycle(o) {
    o = o === undefined ? {} : o;
    if (o === null || typeof o !== "object") throw new Error("bar.ta.marketCycle takes one object of options: " + MC_OPTS.join(", "));
    for (var name in o) if (MC_OPTS.indexOf(name) < 0) throw new Error("bar.ta.marketCycle has no option '" + name + "': it takes " + MC_OPTS.join(", "));
    function num(k, d) {
      var x = o[k];
      if (x === undefined) return d;
      if (typeof x !== "number" || !isFinite(x) || x < 0) throw new Error("bar.ta.marketCycle: " + k + " is a number of 0 or more (percent), got " + JSON.stringify(x));
      return x;
    }
    function int(k, d, min) { return whole(o[k] === undefined ? d : o[k], "marketCycle", min); }
    var pct = num("pct", 8), highLen = int("highLen", 252, 1), minDay = int("minDay", 4, 1);
    var maxDay = o.maxDay === undefined || o.maxDay === null ? null : int("maxDay", null, minDay);
    var gain = num("gain", 1.25), vol = o.volume !== false, distPct = num("distPct", 0.2), distLen = int("distLen", 25, 1);
    var distGain = o.distGain === null ? null : num("distGain", 5), distMax = int("distMax", 6, 1);
    var waive = o.waive === undefined || o.waive === null || o.waive === false ? null : o.waive;
    if (waive !== null && (typeof waive !== "string" || !waive)) throw new Error("bar.ta.marketCycle: waive is 'halfDay' or the name of a series set with bar.set");
    var exit = o.exit === undefined || o.exit === null ? "any" : o.exit;
    if (exit !== "any" && exit !== "rallyLow") throw new Error("bar.ta.marketCycle: exit is 'any' or 'rallyLow', got " + JSON.stringify(exit));
    var sym = null;
    if (o.symbol !== undefined && o.symbol !== null && o.symbol !== "") {
      sym = String(o.symbol).trim().toUpperCase();
      if (__syms.indexOf(sym) < 0) throw new Error("bar.ta.marketCycle({ symbol: '" + sym + "' }) is not declared in the indicator's symbols list");
    }
    // a check run supplies no other symbol: every bar of it reads as missing, and the state stays where the bars open
    function rd(f, t) {
      if (!sym) return __at(f, t);
      return __readsSupplied === null || t < 0 ? null : __num(__readCol(sym, "", f, 0)[t]);
    }
    function waived(t) {
      if (waive === null) return false;
      if (waive !== "halfDay") { var w = __at(waive, t); return w !== null && w !== 0; }
      var ss = __sessionAt ? __sessionAt(t) : null;
      return !!ss && __parts.closeMinute(ss.day) < 960;
    }
    var key = "__mc|" + [sym, pct, highLen, minDay, maxDay, gain, vol, waive, distPct, distLen, distGain, distMax].join("|");
    // the distribution days still live on bar t, out of 'list' ([bar, close] pairs)
    function live(list, t, c) { return list.filter(function (d) { return t - d[0] < distLen && (distGain === null || c < d[1] * (1 + distGain / 100)); }); }
    var cycle = walk(key, __i, function () {
      return { state: "uptrend", low: null, lowBar: null, floor: 0, top: null, day: null, d1: null, ftdAt: null, wait: false, dist: [], changed: null, pc: null, pv: null };
    }, function (s, t) {
      var h = rd("high", t), l = rd("low", t), c = rd("close", t), v = rd("volume", t);
      var ev = { correction: false, day1: false, ftd: false, ftdWaived: false, failed: false, lapsed: false, recovered: false, pressure: false, distDay: false };
      if (h === null || l === null || c === null) return mcSnap(s, ev);
      var pc = s.pc, pv = s.pv, was = s.state;
      var up = pc !== null && c > pc, down = pc !== null && c < pc, chg = pc !== null && pc > 0 ? (c / pc - 1) * 100 : null;
      var volUp = v !== null && pv !== null && v > pv;
      s.pc = c; s.pv = v;
      function highOf(a, b) { var m = null; for (var k = Math.max(0, a); k <= b; k++) { var x = rd("high", k); if (x !== null && (m === null || x > m)) m = x; } return m; }
      function newHigh() { var m = highOf(t - highLen, t - 1); return m !== null && c > m; }
      function lowAt() { s.low = l; s.lowBar = t; s.floor = t; s.day = null; s.d1 = null; s.wait = false; }
      function confirm() { s.state = "uptrend"; s.dist = []; }
      if (was === "uptrend" || was === "pressure") {
        s.top = highOf(Math.max(t - highLen + 1, s.floor), t);
        var under = s.low !== null && l < s.low;
        if (under || (s.top !== null && l <= s.top * (1 - pct / 100))) { s.state = "correction"; lowAt(); s.ftdAt = null; ev.correction = true; ev.failed = under; }
        else if (s.day !== null) s.day += 1;
      } else if (was === "rally") {
        if (l < s.low) { s.state = "correction"; lowAt(); ev.failed = true; }
        else {
          s.day += 1;
          var off = vol && !volUp && waived(t);
          if (s.day >= minDay && (maxDay === null || s.day <= maxDay) && chg !== null && chg >= gain && (!vol || volUp || off)) { confirm(); s.ftdAt = t; ev.ftd = true; ev.ftdWaived = off; }
          else if (newHigh()) { confirm(); ev.recovered = true; }
          else if (maxDay !== null && s.day >= maxDay) { s.state = "correction"; s.day = null; s.d1 = null; s.wait = true; ev.lapsed = true; }
        }
      } else if (l < s.low) lowAt();
      else if (newHigh()) { confirm(); ev.recovered = true; }
      // day 1: the first up close of a correction (the bar that set its low included); after a lapse, the first after a down close
      if (s.state === "correction" && !ev.lapsed) {
        if (s.wait) { if (down) s.wait = false; }
        else if (up) { s.state = "rally"; s.day = 1; s.d1 = t; ev.day1 = true; }
      }
      if (chg !== null && chg <= -distPct && volUp) { ev.distDay = true; s.dist.push([t, c]); }
      s.dist = live(s.dist, t, c);
      if (s.state === "uptrend" && s.dist.length >= distMax) { s.state = "pressure"; ev.pressure = true; }
      else if (s.state === "pressure" && s.dist.length < distMax) s.state = "uptrend";
      if (s.state !== was) s.changed = t;
      return mcSnap(s, ev);
    });
    // the signal held over the cycle, bar by bar ('sig'): 'on' and 'off' for either exit, and with exit 'rallyLow' the whole
    // answer over it (its distribution list is its own, since a new count under it is not a new uptrend)
    var full = exit === "rallyLow";
    var held = walk(key + (full ? "|rallyLow" : "|on"), __i, function () { return { sig: null, state: "uptrend", changed: null }; }, function (h, t) {
      var m = __memo[key].vals[t], sig = h.sig;
      if (!full && !sig && !m.ev.ftd) return MC_NONE;
      var l = rd("low", t), c = rd("close", t);
      if (rd("high", t) === null || l === null || c === null) return full ? heldSnap(h, m, m.ev, false) : MC_ON;
      var off = !!sig && l < sig.low;
      if (off) h.sig = null;
      if (m.ev.ftd) h.sig = { low: m.low, lowBar: m.lowBar, day: m.day, d1: m.d1, ftdAt: t, dist: [] };
      if (!full) return h.sig ? MC_ON : off ? MC_OFF : MC_NONE;
      var was = h.state, ev = copy(m.ev);
      if (off) ev.correction = ev.failed = true;
      else if (h.sig) {
        // what happens to the count under a signal is said in newCount, never as the state's own; a new day 1 is one either way
        ev.correction = ev.failed = ev.lapsed = ev.recovered = false;
        if (h.sig === sig) {
          sig.day += 1;
          if (m.ev.distDay) sig.dist.push([t, c]);
          sig.dist = live(sig.dist, t, c);
        }
      }
      h.state = !h.sig ? m.state : h.sig.dist.length >= distMax ? "pressure" : "uptrend";
      if (h.sig) ev.pressure = h.state === "pressure" && was !== "pressure";
      if (h.state !== was) h.changed = t;
      return heldSnap(h, m, ev, off);
    });
    var r = exit === "any" ? cycle : held;
    var e = r ? r.ev : {}, signal = !!r && r.ftdAt !== null;
    return { state: r ? r.state : "uptrend", daysInRally: r ? r.day : null, day1Bar: r ? r.d1 : null, rallyLow: r ? r.low : null,
      rallyLowBar: r ? r.lowBar : null, ftdBar: r ? r.ftdAt : null, high: r ? r.top : null,
      distributionCount: r ? r.dist.length : 0, distributionBars: r ? r.dist.slice() : [], lastChange: r ? r.changed : null,
      correction: !!e.correction, day1: !!e.day1, ftd: !!e.ftd, ftdWaived: !!e.ftdWaived, failed: !!e.failed, lapsed: !!e.lapsed,
      recovered: !!e.recovered, pressure: !!e.pressure, distDay: !!e.distDay,
      signalLow: signal ? r.low : null, signalLowBar: signal ? r.lowBar : null, newCount: r && r.count ? copy(r.count) : null,
      on: !!held && held.on, off: !!held && held.off };
  }
  // the cycle's answer 'm' with the signal held over it
  function heldSnap(h, m, ev, off) {
    var g = h.sig, o = copy(m);
    o.state = h.state; o.changed = h.changed; o.ev = ev; o.count = null; o.on = !!g; o.off = off;
    if (!g) return o;
    o.day = g.day; o.d1 = g.d1; o.low = g.low; o.lowBar = g.lowBar; o.ftdAt = g.ftdAt; o.dist = g.dist.map(function (d) { return d[0]; });
    if (m.state === "correction" || m.state === "rally") o.count = { state: m.state, daysInRally: m.day, day1Bar: m.d1, rallyLow: m.sLow, rallyLowBar: m.sLowBar,
      correction: m.ev.correction, day1: m.ev.day1, failed: m.ev.failed && !m.ev.correction, lapsed: m.ev.lapsed };
    return o;
  }
  // one bar's answer: the rally's own fields only while there is a rally (an attempt, or the uptrend it became)
  function mcSnap(s, ev) {
    var on = s.state === "rally" || s.state === "uptrend" || s.state === "pressure";
    return { state: s.state, day: on ? s.day : null, d1: on ? s.d1 : null, low: on ? s.low : null, lowBar: on ? s.lowBar : null,
      sLow: s.low, sLowBar: s.lowBar, ftdAt: s.state === "uptrend" || s.state === "pressure" ? s.ftdAt : null, top: s.top,
      dist: s.dist.map(function (d) { return d[0]; }), changed: s.changed, ev: ev };
  }
  // ── TradingView's ta.dmi(diLength, adxSmoothing): +DI, -DI and ADX (Wilder's averages; a DI with no value keeps its last)
  function dmi(len, smooth) {
    len = whole(len === undefined ? 14 : len, "dmi", 1); smooth = whole(smooth === undefined ? len : smooth, "dmi", 1);
    __series("__trna", function (j) { var h = __at("high", j), l = __at("low", j), pc = __at("close", j - 1); return h === null || l === null || pc === null ? null : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); });
    function moves(j) {
      var h = __at("high", j), h1 = __at("high", j - 1), l = __at("low", j), l1 = __at("low", j - 1);
      return { up: h === null || h1 === null ? null : h - h1, down: l === null || l1 === null ? null : l1 - l };
    }
    __series("__pdm", function (j) { var m = moves(j); return m.up === null ? null : m.down !== null && m.up > m.down && m.up > 0 ? m.up : 0; });
    __series("__mdm", function (j) { var m = moves(j); return m.down === null ? null : m.up !== null && m.down > m.up && m.down > 0 ? m.down : 0; });
    function di(name, j) {
      return walk("__di|" + name + "|" + len, j, function () { return { last: null }; }, function (s, t) {
        var a = __recursive("rma", name, len, 1 / len, t), b = __recursive("rma", "__trna", len, 1 / len, t);
        var v = a === null || b === null || b === 0 ? null : 100 * a / b;
        if (v !== null) s.last = v;
        return s.last;
      });
    }
    var dx = "__dx|" + len;
    __series(dx, function (j) { var p = di("__pdm", j), m = di("__mdm", j); if (p === null || m === null) return null; var sm = p + m; return Math.abs(p - m) / (sm === 0 ? 1 : sm); });
    var a = __recursive("rma", dx, smooth, 1 / smooth, __i);
    return { plus: di("__pdm", __i), minus: di("__mdm", __i), adx: a === null ? null : 100 * a };
  }
  // ── TradingView's ta.percentrank: the percent of the 'len' bars BEFORE this one at or below this bar's value
  function percentrank(src, len) {
    len = whole(len, "percentrank", 1);
    var cur = __at(src, __i); if (cur === null || __i - len < 0) return null;
    // (2026-12-21) the bars read straight from the series (a read through __at per bar of the window was most of a program's
    // time: Deepvue #179, two 100-bar ranks, 5 s on 18,747 5m bars); a number is the same on every bar, so every bar counts
    if (typeof src === "number") return 100;
    var a = __src(src);
    if (len > 16) { var r = __rankSliding(a, src, len, __i, cur); if (r !== null) return r; }
    return __rankScan(a, len, __i, cur);
  }
  // ── TradingView's ta.percentile_linear_interpolation (p from 0 to 100) and ta.median
  function percentile(src, len, p) {
    len = whole(len, "percentile", 1);
    if (typeof p !== "number" || !(p >= 0 && p <= 100)) throw new Error("bar.ta.percentile(src, len, p): p is a percent from 0 to 100");
    var w = __sortedWindow(src, len, __i); if (!w) return null;
    // (2026-12-23) the rank TradingView reads is len * p / 100 - 0.5, held inside the window (hist-check-121 and -122)
    var pos = Math.min(Math.max(len * p / 100 - 0.5, 0), len - 1), lo = Math.floor(pos), f = pos - lo, v = __nth(w, lo);
    return f === 0 ? v : v * (1 - f) + __nth(w, lo + 1) * f;
  }
  function median(src, len) {
    len = whole(len, "median", 1);
    var w = __sortedWindow(src, len, __i); if (!w) return null;
    var m = Math.floor(len / 2);
    return len % 2 ? __nth(w, m) : (__nth(w, m - 1) + __nth(w, m)) / 2;
  }
  // ── TradingView's ta.linreg(source, length, offset): the least-squares line through the window, read 'offset' bars back
  function linreg(src, len, offset) {
    len = whole(len, "linreg", 1); offset = offset === undefined ? 0 : offset;
    // (2026-12-22) the bars read straight from the series, the same additions in the same order. The two sums of k alone
    // are whole numbers under 2^53 at any length a run can hold (32,768 bars), so their formulas give the loop's values
    var at = __i - len + 1, w; if (at < 0) return null;
    if (typeof src === "number") { w = __window(src, len, __i); if (!w) return null; at = 0; }
    else { w = __src(src); if (!__noGap(w, src, at, __i)) return null; }
    var sx = len * (len - 1) / 2, sy = 0, sxy = 0, sxx = (len - 1) * len * (2 * len - 1) / 6;
    for (var k = 0, v; k < len; k++) { v = w[at + k]; sy += v; sxy += k * v; }
    var den = len * sxx - sx * sx, slope = den === 0 ? 0 : (len * sxy - sx * sy) / den, icpt = (sy - slope * sx) / len;
    return icpt + slope * (len - 1 - offset);
  }
  function correlation(a, b, len) {
    len = whole(len, "correlation", 1);
    // (2026-12-22) the bars read straight from both series, the same additions in the same order (a level is made a list)
    var lo = __i - len + 1; if (lo < 0) return null;
    var x, y, ax = lo, ay = lo, u, v;
    if (typeof a === "number") { x = __window(a, len, __i); ax = 0; } else { x = __src(a); if (!__noGap(x, a, lo, __i)) x = null; }
    if (typeof b === "number") { y = __window(b, len, __i); ay = 0; } else { y = __src(b); if (!__noGap(y, b, lo, __i)) y = null; }
    if (!x || !y || __flat(x, ax, len) || __flat(y, ay, len)) return null;
    var mx = 0, my = 0, mxy = 0; for (var k = 0; k < len; k++) { u = x[ax + k]; v = y[ay + k]; mx += u; my += v; mxy += u * v; }
    mx /= len; my /= len; mxy /= len;
    var vx = 0, vy = 0; for (var q = 0; q < len; q++) { u = x[ax + q] - mx; v = y[ay + q] - my; vx += u * u; vy += v * v; }
    var d = Math.sqrt(vx / len) * Math.sqrt(vy / len);
    return d === 0 ? null : (mxy - mx * my) / d;
  }
  function roc(src, len) {
    len = whole(len, "roc", 1);
    var a = __at(src, __i), b = __at(src, __i - len);
    return a === null || b === null || b === 0 ? null : 100 * (a - b) / b;
  }
  function vwma(src, len) {
    len = whole(len, "vwma", 1);
    var pv = 0, v = 0;
    if (__i - len + 1 < 0) return null;
    for (var k = __i - len + 1; k <= __i; k++) { var p = __at(src, k), q = __at("volume", k); if (p === null || q === null) return null; pv += p * q; v += q; }
    return v === 0 ? null : pv / v;
  }
  function hma(src, len) {
    len = whole(len, "hma", 2);
    var half = Math.floor(len / 2), root = __portedAnswers() ? Math.round(Math.sqrt(len)) : Math.floor(Math.sqrt(len)), name = "__hma|" + src + "|" + len;
    __series(name, function (j) { var a = wmaAt(src, half, j), b = wmaAt(src, len, j); return a === null || b === null ? null : 2 * a - b; });
    return wmaAt(name, root, __i);
  }
  // ── TradingView's ta.mfi(hlc3, length): a bar with no bar before it counts its flow on both sides, as TradingView's does
  function mfi(len) {
    var of = "hlc3"; if (arguments.length >= 2) { of = arguments[0]; len = arguments[1]; }     // (2026-12-29) Pine's mfi(source, length)
    var up = "__mfiU" + (of === "hlc3" ? "" : "|" + of), dn = "__mfiD" + (of === "hlc3" ? "" : "|" + of);
    len = whole(len === undefined ? 14 : len, "mfi", 1);
    __series(up, function (j) { var p = __at(of, j), q = __at("volume", j), p1 = __at(of, j - 1); if (p === null || q === null) return null; return p1 !== null && p - p1 <= 0 ? 0 : q * p; });
    __series(dn, function (j) { var p = __at(of, j), q = __at("volume", j), p1 = __at(of, j - 1); if (p === null || q === null) return null; return p1 !== null && p - p1 >= 0 ? 0 : q * p; });
    var u = __total(up, len, __i), d = __total(dn, len, __i);
    return u === null || d === null ? null : d === 0 ? 100 : 100 - 100 / (1 + u / d);
  }
  // ── pivot-point levels from the LAST FINISHED period's high, low and close (a New York day 'D', 'W', 'M', 'Q' or 'Y';
  // below a day, its regular-session bars). Kinds: 'traditional', 'classic', 'fibonacci', 'camarilla'
  var PIVOTS = {
    traditional: function (h, l, c, p) { return { r1: 2 * p - l, s1: 2 * p - h, r2: p + (h - l), s2: p - (h - l), r3: h + 2 * (p - l), s3: l - 2 * (h - p) }; },
    classic: function (h, l, c, p) { return { r1: 2 * p - l, s1: 2 * p - h, r2: p + (h - l), s2: p - (h - l), r3: p + 2 * (h - l), s3: p - 2 * (h - l) }; },
    fibonacci: function (h, l, c, p) { var r = h - l; return { r1: p + 0.382 * r, s1: p - 0.382 * r, r2: p + 0.618 * r, s2: p - 0.618 * r, r3: p + r, s3: p - r }; },
    camarilla: function (h, l, c, p) { var r = 1.1 * (h - l); return { r1: c + r / 12, s1: c - r / 12, r2: c + r / 6, s2: c - r / 6, r3: c + r / 4, s3: c - r / 4 }; }
  };
  function pivotPoints(kind, period) {
    kind = kind === undefined ? "traditional" : kind; period = period === undefined ? "D" : period;
    if (!PIVOTS[kind]) throw new Error("bar.ta.pivotPoints(kind, period): kind is one of " + Object.keys(PIVOTS).join(", ") + ", not " + JSON.stringify(kind));
    if (UNITS.indexOf(period) < 0) throw new Error("bar.ta.pivotPoints(kind, period): period is 'D', 'W', 'M', 'Q' or 'Y', not " + JSON.stringify(period));
    var r = walk("__pp|" + period, __i, function () { return { key: null, cur: null, prev: null }; }, function (s, t) {
      var ses = __sessionAt ? __sessionAt(t) : null, k = periodOf(period, t);
      var h = __at("high", t), l = __at("low", t), c = __at("close", t);
      if (k !== null && k !== s.key) { if (s.cur) s.prev = s.cur; s.cur = null; s.key = k; }
      if (ses && ses.regular && h !== null && l !== null && c !== null) {
        if (!s.cur) s.cur = { h: h, l: l, c: c }; else { if (h > s.cur.h) s.cur.h = h; if (l < s.cur.l) s.cur.l = l; s.cur.c = c; }
      }
      return s.prev ? { h: s.prev.h, l: s.prev.l, c: s.prev.c } : null;
    });
    if (!r) return { p: null, r1: null, s1: null, r2: null, s2: null, r3: null, s3: null };
    var p = (r.h + r.l + r.c) / 3, lv = PIVOTS[kind](r.h, r.l, r.c, p);
    lv.p = p;
    return lv;
  }
  // ── a percent zigzag on highs and lows: a swing is CONFIRMED on the bar price has come back 'pct' percent from it (never
  // sooner, so nothing repaints); { index, price, isHigh } is the newest confirmed swing, prevIndex / prevPrice the one before
  function zigzag(pct) {
    pct = pct === undefined ? 5 : pct;
    if (typeof pct !== "number" || !(pct > 0)) throw new Error("bar.ta.zigzag(pct): pct is a percent above 0");
    var f = pct / 100;
    var r = walk("__zz|" + pct, __i, function () { return { dir: 0, hi: null, hiI: -1, lo: null, loI: -1, last: null, prev: null }; }, function (s, t) {
      var h = __at("high", t), l = __at("low", t);
      function confirm(i, p, isHigh) { s.prev = s.last; s.last = { index: i, price: p, isHigh: isHigh }; }
      if (h === null || l === null) { /* nothing traded: the newest swing stands */ }
      else if (s.dir === 0) {
        if (s.hi === null || h > s.hi) { s.hi = h; s.hiI = t; }
        if (s.lo === null || l < s.lo) { s.lo = l; s.loI = t; }
        if (s.hiI > s.loI && s.hi >= s.lo * (1 + f)) { confirm(s.loI, s.lo, false); s.dir = 1; }
        else if (s.loI > s.hiI && s.lo <= s.hi * (1 - f)) { confirm(s.hiI, s.hi, true); s.dir = -1; }
      } else if (s.dir === 1) {
        if (h > s.hi) { s.hi = h; s.hiI = t; }
        else if (l <= s.hi * (1 - f)) { confirm(s.hiI, s.hi, true); s.dir = -1; s.lo = l; s.loI = t; }
      } else {
        if (l < s.lo) { s.lo = l; s.loI = t; }
        else if (h >= s.lo * (1 + f)) { confirm(s.loI, s.lo, false); s.dir = 1; s.hi = h; s.hiI = t; }
      }
      return s.last ? { index: s.last.index, price: s.last.price, isHigh: s.last.isHigh,
                        prevIndex: s.prev ? s.prev.index : null, prevPrice: s.prev ? s.prev.price : null } : null;
    });
    return r ? copy(r) : null;
  }
  // ⭐⭐ (2026-12-15, JS capability wave 1) THE REST OF PINE'S ta.* A MEMBER'S IDEA REACHES FOR, each TradingView's own
  // definition and checked bar for bar against the Pine door's translation in 'jsLaneLibrary.test.js'
  function emaAt(src, len, j) { return __recursive("ema", src, len, 2 / (len + 1), j); }
  function smaAt(src, len, j) { var t = __total(src, len, j); return t === null ? null : t / len; }
  // ── ta.alma(series, length, offset, sigma): Gaussian weights centred offset of the way through the window
  function alma(src, len, offset, sigma) {
    len = whole(len, "alma", 1); offset = offset === undefined ? 0.85 : offset; sigma = sigma === undefined ? 6 : sigma;
    var w = __window(src, len, __i); if (!w) return null;
    var m = offset * (len - 1), sd = len / sigma, norm = 0, sum = 0;
    for (var k = 0; k < len; k++) { var wt = Math.exp(-((k - m) * (k - m)) / (2 * sd * sd)); norm += wt; sum += w[k] * wt; }
    return norm === 0 ? null : sum / norm;
  }
  // ── ta.mom(source, length): this value less the one length bars back
  function mom(src, len) {
    len = whole(len, "mom", 1);
    var a = __at(src, __i), b = __at(src, __i - len);
    return a === null || b === null ? null : a - b;
  }
  // ── ta.dev(source, length): the mean absolute deviation from the window's average
  function dev(src, len) {
    len = whole(len, "dev", 1);
    var w = __window(src, len, __i); if (!w) return null;
    var mean = __mean(w);
    var d = 0; for (var q = 0; q < len; q++) d += Math.abs(w[q] - mean);
    return d / len;
  }
  // ── ta.variance(source, length): the population variance (Pine's default, biased)
  function variance(src, len) {
    len = whole(len, "variance", 1);
    var w = __window(src, len, __i); if (!w) return null;
    var mean = __mean(w);
    var v = 0; for (var q = 0; q < len; q++) v += (w[q] - mean) * (w[q] - mean);
    return v / len;
  }
  // ── ta.cmo(series, length): Chande momentum, 100 x (gains - losses) / (gains + losses) of the bar-to-bar changes
  function cmo(src, len) {
    len = whole(len, "cmo", 1);
    var up = "__cmoU|" + src, dn = "__cmoD|" + src;
    __series(up, function (j) { var a = __at(src, j), b = __at(src, j - 1); return a === null || b === null ? null : a - b >= 0 ? a - b : 0; });
    __series(dn, function (j) { var a = __at(src, j), b = __at(src, j - 1); return a === null || b === null ? null : a - b >= 0 ? 0 : b - a; });
    var u = __total(up, len, __i), d = __total(dn, len, __i);
    return u === null || d === null || u + d === 0 ? null : 100 * (u - d) / (u + d);
  }
  // ── ta.tsi(source, short, long): the true strength index, the change double-smoothed (EMA long, then EMA short) over
  // the absolute change double-smoothed the same way
  function tsi(src, shortLen, longLen) {
    shortLen = whole(shortLen === undefined ? 13 : shortLen, "tsi", 1); longLen = whole(longLen === undefined ? 25 : longLen, "tsi", 1);
    var pc = "__tsiPc|" + src, apc = "__tsiApc|" + src, k = "|" + longLen;
    __series(pc, function (j) { var a = __at(src, j), b = __at(src, j - 1); return a === null || b === null ? null : a - b; });
    __series(apc, function (j) { var v = __at(pc, j); return v === null ? null : Math.abs(v); });
    __series("__tsiE1" + pc + k, function (j) { return emaAt(pc, longLen, j); });
    __series("__tsiE1" + apc + k, function (j) { return emaAt(apc, longLen, j); });
    var n = emaAt("__tsiE1" + pc + k, shortLen, __i), d = emaAt("__tsiE1" + apc + k, shortLen, __i);
    return n === null || d === null || d === 0 ? null : n / d;
  }
  // ── ta.rising / ta.falling(source, length): TradingView's, vendor-pinned (engine 56 / 78): the value rose (fell) on each of
  // the last length bars in a row, compared with Pine's epsilon (1e-10, inclusive: a step that small is not a rise); a bar
  // where either value is na holds the run, neither advancing nor resetting it; false, never na, while it warms up
  function run(src, len, up, who) {
    len = whole(len, who, 1);
    var r = walk("__run|" + (up ? "u" : "d") + "|" + src, __i, function () { return { n: 0, prev: null }; }, function (st, t) {
      var v = __at(src, t), p = st.prev;
      st.prev = v;
      if (v !== null && p !== null) {
        var moved = up ? v > p : v < p, eq = v === p || Math.abs(v - p) <= 1e-10;
        st.n = moved && !eq ? st.n + 1 : 0;
      }
      return st.n;
    });
    return r >= len;
  }
  function rising(src, len) { return run(src, len, true, "rising"); }
  function falling(src, len) { return run(src, len, false, "falling"); }
  // ── ta.swma(source): the symmetric 4-bar weighted average, weights 1/6, 2/6, 2/6, 1/6
  function swma(src) {
    var w = __window(src, 4, __i); if (!w) return null;
    return (w[0] + 2 * w[1] + 2 * w[2] + w[3]) / 6;
  }
  // ── ta.cog(source, length): the centre of gravity, -sum(x[i] * (i + 1)) / sum(x) over i = 0 (this bar) to length - 1
  function cog(src, len) {
    len = whole(len, "cog", 1);
    var w = __window(src, len, __i); if (!w) return null;
    var num = 0, sum = 0; for (var i = 0; i < len; i++) { var v = w[len - 1 - i]; num += v * (i + 1); sum += v; }
    return sum === 0 ? null : -num / sum;
  }
  // ── ta.range(source, length): the window's highest less its lowest
  function range(src, len) {
    len = whole(len, "range", 1);
    var w = __window(src, len, __i); if (!w) return null;
    return Math.max.apply(null, w) - Math.min.apply(null, w);
  }
  // ── ta.highestbars / ta.lowestbars(source, length): the offset (0 or negative) to the window's highest (lowest) value
  function extremeBars(src, len, hi, who) {
    len = whole(len, who, 1);
    if (len > 8 && __i - len + 1 >= 0 && typeof src !== "number") {
      var at = __extremeIndex(__src(src), src, __i - len + 1, __i, hi);
      if (at === null) return null;
      if (at >= 0) return at - __i;
    }
    var w = __window(src, len, __i); if (!w) return null;
    var best = 0; for (var k = 1; k < len; k++) if (hi ? w[len - 1 - k] > w[len - 1 - best] : w[len - 1 - k] < w[len - 1 - best]) best = k;
    return -best;
  }
  // ── ta.kc(series, length, mult, useTrueRange = true): Keltner channels, an EMA of the series with an EMA of the true
  // range (or high - low) times mult either side; ta.kcw is their width over the basis
  function kc(src, len, mult, useTR) {
    len = whole(len === undefined ? 20 : len, "kc", 1); mult = mult === undefined ? 2 : mult; useTR = useTR !== false;
    var rng = useTR ? "__kcTr" : "__kcHl";
    __series(rng, useTR
      ? function (j) { var h = __at("high", j), l = __at("low", j), pc = __at("close", j - 1); return h === null || l === null || pc === null ? null : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); }
      : function (j) { var h = __at("high", j), l = __at("low", j); return h === null || l === null ? null : h - l; });
    var b = emaAt(src, len, __i), r = emaAt(rng, len, __i);
    return { basis: b, upper: b === null || r === null ? null : b + r * mult, lower: b === null || r === null ? null : b - r * mult };
  }
  function kcw(src, len, mult, useTR) {
    var k = kc(src, len, mult, useTR);
    // (2026-12-22) the average is known a bar before its range is, and after a gap too: no width there, never 0
    return k.basis === null || k.basis === 0 || k.upper === null ? null : (k.upper - k.lower) / k.basis;
  }
  // ── ta.bbw(series, length, mult): the Bollinger band width over the basis, IN PERCENT (population deviation, as bb)
  function bbw(src, len, mult) {
    len = whole(len === undefined ? 20 : len, "bbw", 1); mult = mult === undefined ? 2 : mult;
    var b = smaAt(src, len, __i), w = __window(src, len, __i); if (b === null || !w || b === 0) return null;
    var v = 0; for (var q = 0; q < len; q++) v += (w[q] - b) * (w[q] - b);
    return 100 * 2 * mult * Math.sqrt(v / len) / b;      // in percent, as TradingView's ta.bbw (ta.kcw is a ratio)
  }
  // ── ta-style Ichimoku: the conversion and base lines (the middle of the high-low range of conv / base bars), span A
  // (their average), span B (the middle of spanB bars) and the lagging close. The chart's displacement is the OUTPUTS'
  // own: span A and B declared 'offset: base - 1' (drawn ahead), the lagging line 'offset: -(base - 1)' (drawn back)
  function ichimoku(conv, base, spanBLen) {
    conv = whole(conv === undefined ? 9 : conv, "ichimoku", 1); base = whole(base === undefined ? 26 : base, "ichimoku", 1);
    spanBLen = whole(spanBLen === undefined ? 52 : spanBLen, "ichimoku", 1);
    function mid(n) { var h = __window("high", n, __i), l = __window("low", n, __i); return !h || !l ? null : (Math.max.apply(null, h) + Math.min.apply(null, l)) / 2; }
    var c = mid(conv), b = mid(base);
    return { conversion: c, base: b, spanA: c === null || b === null ? null : (c + b) / 2, spanB: mid(spanBLen), lagging: __at("close", __i) };
  }
  // ── Parabolic SAR, the chart's own rule ('indicators.js::computeParabolicSAR', the indicator a member can add): seeded at
  // bar 1 (up if the close rose), the stop clamped to the two prior lows (highs), a flip resetting af to step. Walked over
  // the WHOLE history, so any step is exact (the formula lane's windowed sar refuses one below 0.02). dir 1 up, -1 down
  function sar(step, maxStep) {
    step = step === undefined ? 0.02 : step; maxStep = maxStep === undefined ? 0.2 : maxStep;
    if (typeof step !== "number" || !(step > 0) || typeof maxStep !== "number" || !(maxStep >= step)) throw new Error("bar.ta.sar(step, maxStep): step above 0 and maxStep at least step, e.g. (0.02, 0.2)");
    var r = walk("__sar|" + step + "|" + maxStep, __i, function () { return { up: null, sar: null, ep: null, af: step }; }, function (st, t) {
      var h = __at("high", t), l = __at("low", t), h0, l0;
      if (t === 0 || h === null || l === null) return null;
      if (st.up === null) {
        var c1 = __at("close", t), c0 = __at("close", t - 1);
        h0 = __at("high", t - 1); l0 = __at("low", t - 1);
        if (c1 === null || c0 === null || h0 === null || l0 === null) return null;
        st.up = c1 > c0; st.sar = st.up ? l0 : h0; st.ep = st.up ? h0 : l0; st.af = step;
      }
      var next = st.sar + st.af * (st.ep - st.sar), l1 = __at("low", t - 1), l2 = __at("low", t - 2), h1 = __at("high", t - 1), h2 = __at("high", t - 2);
      if (st.up) {
        if (l1 !== null) next = Math.min(next, l1); if (l2 !== null) next = Math.min(next, l2);   // (2026-12-22) a missing low was read as 0
        if (l < next) { st.up = false; next = st.ep; st.ep = l; st.af = step; }
        else if (h > st.ep) { st.ep = h; st.af = Math.min(st.af + step, maxStep); }
      } else {
        if (h1 !== null) next = Math.max(next, h1); if (h2 !== null) next = Math.max(next, h2);
        if (h > next) { st.up = true; next = st.ep; st.ep = h; st.af = step; }
        else if (l < st.ep) { st.ep = l; st.af = Math.min(st.af + step, maxStep); }
      }
      st.sar = next;
      return { value: next, dir: st.up ? 1 : -1 };
    });
    return r ? copy(r) : { value: null, dir: null };
  }
  // ⭐⭐ (2026-12-15, JS capability: market structure) FAIR VALUE GAPS: a bullish gap where this bar's low is above the high two
  // bars back (the middle bar's range left unfilled), a bearish one where this bar's high is under the low two bars back. Each
  // gap is open until price trades back through it (a bullish gap's bottom touched by a low, a bearish gap's top by a high).
  // Returns { created: the gap made on THIS bar or null, open: [the open gaps, newest first] }; a gap is
  // { side: 'bull' | 'bear', top, bottom, bar (the middle bar), sizePct }.
  function fvg(minPct, keep) {
    minPct = minPct === undefined ? 0 : minPct; keep = whole(keep === undefined ? 10 : keep, "fvg", 1);
    if (typeof minPct !== "number" || !(minPct >= 0)) throw new Error("bar.ta.fvg(minPct, keep): minPct is a percent from 0");
    var r = walk("__fvg|" + minPct + "|" + keep, __i, function () { return { open: [] }; }, function (st, t) {
      var h = __at("high", t), l = __at("low", t), h2 = __at("high", t - 2), l2 = __at("low", t - 2), created = null;
      if (h === null || l === null) return { created: null, open: st.open.slice() };
      st.open = st.open.filter(function (g) { return g.side === "bull" ? l > g.bottom : h < g.top; });
      if (h2 !== null && l2 !== null) {
        if (l > h2 && 100 * (l - h2) / h2 >= minPct) created = { side: "bull", top: l, bottom: h2, bar: t - 1, sizePct: 100 * (l - h2) / h2 };
        else if (h < l2 && 100 * (l2 - h) / l2 >= minPct) created = { side: "bear", top: l2, bottom: h, bar: t - 1, sizePct: 100 * (l2 - h) / l2 };
      }
      if (created) { st.open.unshift(created); if (st.open.length > keep) st.open.length = keep; }
      return { created: created, open: st.open.slice() };
    });
    if (!r) return { created: null, open: [] };
    return { created: r.created ? copy(r.created) : null, open: r.open.map(copy) };
  }
  // the pivot rule both helpers read: the bar j whose high (low) is above (below) the 'left' bars before it and the 'right'
  // bars after it, an equal earlier bar allowed; null when it is not one or its window is not all there
  function swingAt(j, up, left, right) {
    var src = up ? "high" : "low", own = __at(src, j);
    if (own === null || j - left < 0) return null;
    for (var q = j - left; q <= j + right; q++) {
      if (q === j) continue;
      var x = __at(src, q);
      if (x === null) { if (q < j) continue; return null; }
      var beyond = up ? own > x : own < x;
      if (!(beyond || (q < j && own === x))) return null;
    }
    return own;
  }
  // ── MARKET STRUCTURE: the latest confirmed swing high and low (each known 'right' bars after it); a CLOSE beyond one breaks
  // it, once: in the trend's direction a break of structure (bos), against it a change of character (choch, the trend
  // flips). The first break sets the trend. Returns { trend: 1 | -1 | 0, bos, choch, broke: the level broken or null,
  // swingHigh, swingLow }.
  function structure(left, right) {
    left = whole(left === undefined ? 5 : left, "structure", 1); right = whole(right === undefined ? left : right, "structure", 1);
    var r = walk("__structure|" + left + "|" + right, __i, function () { return { trend: 0, hi: null, lo: null }; }, function (st, t) {
      var j = t - right, out = { trend: st.trend, bos: false, choch: false, broke: null };
      if (j >= 0) {
        var ph = swingAt(j, true, left, right), pl = swingAt(j, false, left, right);
        if (ph !== null) st.hi = { price: ph, used: false };
        if (pl !== null) st.lo = { price: pl, used: false };
      }
      var c = __at("close", t);
      if (c !== null) {
        if (st.hi && !st.hi.used && c > st.hi.price) {
          st.hi.used = true; out.broke = st.hi.price;
          if (st.trend === -1) out.choch = true; else out.bos = st.trend === 1;
          st.trend = 1;
        } else if (st.lo && !st.lo.used && c < st.lo.price) {
          st.lo.used = true; out.broke = st.lo.price;
          if (st.trend === 1) out.choch = true; else out.bos = st.trend === -1;
          st.trend = -1;
        }
      }
      out.trend = st.trend; out.swingHigh = st.hi ? st.hi.price : null; out.swingLow = st.lo ? st.lo.price : null;
      return out;
    });
    return r ? copy(r) : { trend: 0, bos: false, choch: false, broke: null, swingHigh: null, swingLow: null };
  }
  // ── (2026-12-16, JS capability: market structure) ORDER BLOCKS (supply and demand zones): when a CLOSE breaks the latest
  // confirmed swing high (the rule bar.ta.structure reads), the bullish block is the bar with the lowest low between that
  // swing and the break: the last base before the move, a demand zone from its low to its high. A break of a swing low
  // makes a bearish block (a supply zone) of the bar with the highest high. A block is open until a close goes through
  // its far side (under a bullish block's bottom, over a bearish block's top); 'touched' once a later bar trades back
  // into it. Returns { created: the block made on THIS bar or null, open: [the open blocks, newest first] }; a block is
  // { side: 'bull' | 'bear', top, bottom, bar, touched }.
  // (2027-01-01, drawing_set-016: a strong move with no strength to set) minMove: how far past the block's near side the
  // breaking close must be, in average true ranges of the 14 bars ending on the base bar; 0: every break, as before.
  function orderBlocks(left, right, keep, minMove) {
    left = whole(left === undefined ? 5 : left, "orderBlocks", 1); right = whole(right === undefined ? left : right, "orderBlocks", 1);
    keep = whole(keep === undefined ? 10 : keep, "orderBlocks", 1);
    minMove = minMove === undefined || minMove === null ? 0 : Number(minMove);
    if (!(minMove >= 0)) throw new Error("bar.ta.orderBlocks: minMove is a number of average ranges, 0 or more");
    var r = walk("__ob|" + left + "|" + right + "|" + keep + "|" + minMove, __i, function () { return { hi: null, lo: null, open: [] }; }, function (st, t) {
      var j = t - right, created = null;
      if (j >= 0) {
        var ph = swingAt(j, true, left, right), pl = swingAt(j, false, left, right);
        if (ph !== null) st.hi = { price: ph, bar: j, used: false };
        if (pl !== null) st.lo = { price: pl, bar: j, used: false };
      }
      var c = __at("close", t), h = __at("high", t), l = __at("low", t);
      if (c === null || h === null || l === null) return { created: null, open: st.open.slice() };
      st.open = st.open.filter(function (b) { return b.side === "bull" ? c >= b.bottom : c <= b.top; });
      for (var k = 0; k < st.open.length; k++) {
        var b = st.open[k];
        if (!b.touched && (b.side === "bull" ? l <= b.top : h >= b.bottom)) st.open[k] = { side: b.side, top: b.top, bottom: b.bottom, bar: b.bar, touched: true };
      }
      var up = st.hi && !st.hi.used && c > st.hi.price, dn = !up && st.lo && !st.lo.used && c < st.lo.price;
      if (up || dn) {
        var sw = up ? st.hi : st.lo, at = -1, ext = null;
        sw.used = true;
        for (var q = sw.bar; q < t; q++) {
          var x = __at(up ? "low" : "high", q);
          if (x !== null && (ext === null || (up ? x <= ext : x >= ext))) { ext = x; at = q; }
        }
        var bh = at < 0 ? null : __at("high", at), bl = at < 0 ? null : __at("low", at);
        if (bh !== null && bl !== null && (minMove === 0 || (up ? c - bh : bl - c) >= minMove * rangeTo(at))) {
          created = { side: up ? "bull" : "bear", top: bh, bottom: bl, bar: at, touched: false };
          st.open.unshift(created); if (st.open.length > keep) st.open.length = keep;
        }
      }
      return { created: created, open: st.open.slice() };
    });
    if (!r) return { created: null, open: [] };
    return { created: r.created ? copy(r.created) : null, open: r.open.map(copy) };
  }
  // the average true range of the (up to) 14 bars ending on bar j; Infinity when none can be read, so nothing is that far
  function rangeTo(j) {
    var sum = 0, n = 0;
    for (var q = Math.max(0, j - 13); q <= j; q++) {
      var h = __at("high", q), l = __at("low", q), p = q > 0 ? __at("close", q - 1) : null;
      if (h === null || l === null) continue;
      sum += p === null ? h - l : Math.max(h - l, Math.abs(h - p), Math.abs(l - p)); n++;
    }
    return n ? sum / n : Infinity;
  }
  // ── SWING POINTS: each confirmed pivot high / low (the bar whose high is above the 'left' bars before it and the 'right'
  // bars after it -- an equal earlier bar allowed -- known 'right' bars later), newest first:
  // [{ index, price, isHigh, kind, n }], at most 'keep'
  // ⭐⭐ (2027-01-01, style_heavy-012: every higher low read LL and every lower low HL, worked out by hand) EACH SWING SAYS
  // WHAT IT IS: kind is 'HH' | 'LH' | 'EH' of a high and 'HL' | 'LL' | 'EL' of a low against the one before it on its own side
  // (E: the same price), null for the first of a side. 'turns': highs and lows take turns, as a zigzag reads them: of several
  // in a row on one side the most extreme stands, in place of the one before it. n numbers the swings and a swing that takes
  // another's place takes its number, so a drawing's id made of n moves with it
  function swings(left, right, keep, turns) {
    left = whole(left === undefined ? 5 : left, "swings", 1); right = whole(right === undefined ? left : right, "swings", 1);
    keep = whole(keep === undefined ? 20 : keep, "swings", 1);
    function pivotAt(j, up) { return swingAt(j, up, left, right); }
    turns = turns === true || (turns !== null && typeof turns === "object" && turns.turns === true);
    function add(st, j, price, up) {
      var top = st.list[0], n = st.n + 1;
      if (turns && top && top.isHigh === up) {
        if (up ? price <= top.price : price >= top.price) return;
        st.list.shift(); n = top.n;                                     // it takes the place of the one before it
      } else { st.was[up ? 0 : 1] = st.now[up ? 0 : 1]; st.n = n; }
      st.now[up ? 0 : 1] = price;
      var was = st.was[up ? 0 : 1];
      var kind = was === null ? null : (price > was ? "H" : price < was ? "L" : "E") + (up ? "H" : "L");
      st.list.unshift({ index: j, price: price, isHigh: up, kind: kind, n: n });
    }
    var r = walk("__swings|" + left + "|" + right + "|" + keep + (turns ? "|turns" : ""), __i, function () { return { list: [], n: 0, now: [null, null], was: [null, null] }; }, function (st, t) {
      var j = t - right;
      if (j >= 0) {
        var ph = pivotAt(j, true), pl = pivotAt(j, false);
        if (ph !== null) add(st, j, ph, true);
        if (pl !== null) add(st, j, pl, false);
        if (st.list.length > keep) st.list.length = keep;
      }
      return st.list.slice();
    });
    return r ? r.map(copy) : [];
  }
  // ⭐⭐ (2026-12-20, set N N145 x3: "a flat base is any 25-bar window under 15%", "cup with handle left out", "a daily
  // chart sized in weeks") BASES AS A GROWTH TRADER READS THEM, in WEEKS (5 bars a week on a daily chart, 1 on a weekly),
  // each starting at its own peak after a prior advance of at least priorGain percent off the low of the priorWeeks before
  // it (26: at 12 an index fund had one base in six years), measured on the bars before this one (never repainting):
  //   flat          at least flatWeeks long, at most flatDepth percent deep; pivot = the peak
  //   cup-handle    at least cupWeeks long, cupDepth[0]..cupDepth[1] percent deep; after the low the right side's high, then
  //                 a handle of at least handleWeeks, at most handleDepth percent deep, its low in the cup's upper half;
  //                 pivot = the handle's high
  //   double-bottom at least cupWeeks long, the same depth; a second low undercutting the first by at most 5 percent, with
  //                 a middle peak at least 40 percent back up the first decline; pivot = the middle peak
  // ⭐⭐ (2026-12-21, P5599 x6 on five ideas, 13 of 30 against 8 of 30) THE ANSWER IS THE NEWEST BASE, AND IT SAYS WHERE IT
  // STANDS. Three faults of the first cut, each read off the saved builds:
  //   * a base was dropped the bar after one HIGH poked over its peak, so the close above its pivot a month later was no
  //     breakout (three bases in a row on the rig's chart, the newest breakout two years old). A base found once now stays
  //     armed at its pivot, growing bar by bar, until a close above the pivot (breakout), a close under its low or a run
  //     past maxWeeks (failed), or a newer base;
  //   * 'last' was the newest BREAKOUT's base and builds read it as "the newest base": a plan drawn off a pivot two years
  //     old, 30 percent under the price. There is no 'last': the answer is the newest base itself, kept after it ends,
  //     with status 'forming' | 'breakout' | 'failed' and age (bars since its last bar, 0 while forming);
  //   * every kind was drawn as one box. 'points' are the corners of the shape itself, ready for bar.polyline: the peak,
  //     the low(s), the middle peak or the right side and the handle's low, the last bar (a flat base: its four corners).
  // After a breakout the next base starts at or after the breakout bar: the same cup is not bought twice off a new handle.
  // { kind (null before the first base), status, age, start, end, pivot, depth, length, weeks, low, lowIndex,
  //   mid (the right side's high or the middle peak), points, breakout (true on the ONE bar that first closes above the
  //   pivot), breakoutBar }
  function bases(opts) {
    opts = opts || {};
    function num(v, d, who) { v = v === undefined ? d : v; if (typeof v !== "number" || !(v > 0)) throw new Error("bar.ta.bases(opts): " + who + " is a number above 0, got " + JSON.stringify(v)); return v; }
    var flatWeeks = num(opts.flatWeeks, 5, "flatWeeks"), flatDepth = num(opts.flatDepth, 15, "flatDepth"),
      cupWeeks = num(opts.cupWeeks, 7, "cupWeeks"), handleWeeks = num(opts.handleWeeks, 1, "handleWeeks"),
      handleDepth = num(opts.handleDepth, 12, "handleDepth"), priorGain = num(opts.priorGain, 20, "priorGain"),
      priorWeeks = num(opts.priorWeeks, 26, "priorWeeks"), maxWeeks = num(opts.maxWeeks, 40, "maxWeeks");
    var cupDepth = opts.cupDepth === undefined ? [12, 35] : opts.cupDepth;
    if (!Array.isArray(cupDepth) || cupDepth.length !== 2 || !(cupDepth[0] >= 0) || !(cupDepth[1] > cupDepth[0])) throw new Error("bar.ta.bases(opts): cupDepth is [min, max] percent, got " + JSON.stringify(cupDepth));
    var key = "__bases|" + [flatWeeks, flatDepth, cupWeeks, cupDepth[0], cupDepth[1], handleWeeks, handleDepth, priorGain, priorWeeks, maxWeeks].join("|");
    var none = function () { return { kind: null, status: null, age: null, start: null, end: null, pivot: null, depth: null, length: null, weeks: null, low: null, lowIndex: null, mid: null, points: [], breakout: false, breakoutBar: null }; };
    var r = walk(key, __i, function () { return { cur: null, minStart: 0, wk: null }; }, function (st, t) {
      if (st.wk === null) { var res0 = __dvResolution(); st.wk = res0.isweekly ? 1 : res0.ismonthly ? 0.25 : 5; }
      var wk = st.wk, e = t - 1, maxLen = Math.round(maxWeeks * wk);
      if (e < 1) return none();
      function baseFrom(P) {
      var H = __at("high", P), q;
      var len = e - P + 1;
      if (len < Math.round(Math.min(flatWeeks, cupWeeks) * wk)) return null;
      var L = null, Li = -1;
      for (q = P + 1; q <= e; q++) { var lq = __at("low", q); if (lq !== null && (L === null || lq < L)) { L = lq; Li = q; } }
      if (L === null) return null;
      var pl = null;
      for (q = Math.max(0, P - Math.round(priorWeeks * wk)); q < P; q++) { var x = __at("low", q); if (x !== null && (pl === null || x < pl)) pl = x; }
      if (pl === null || !(H / pl - 1 >= priorGain / 100)) return null;
      var depth = (H - L) / H * 100, out = null;
      if (depth >= cupDepth[0] && depth <= cupDepth[1] && len >= Math.round(cupWeeks * wk)) {
        var R = null, Ri = -1;
        for (q = Li + 1; q <= e; q++) { var hr = __at("high", q); if (hr !== null && (R === null || hr >= R)) { R = hr; Ri = q; } }
        if (R !== null && e - Ri + 1 >= Math.round(handleWeeks * wk)) {
          var hl = null, hli = -1;
          for (q = Ri + 1; q <= e; q++) { var lh = __at("low", q); if (lh !== null && (hl === null || lh < hl)) { hl = lh; hli = q; } }
          if (hl !== null && (R - hl) / R * 100 <= handleDepth && hl >= L + (H - L) / 2)
            out = { kind: "cup-handle", pivot: R, mid: Ri, pts: [[P, H], [Li, L], [Ri, R], [hli, hl]] };
        }
        if (!out && Li - P > Math.round(wk)) {
          var L1 = null, L1i = -1;
          for (q = P + 1; q <= Li - Math.max(1, Math.round(wk)); q++) { var l1 = __at("low", q); if (l1 !== null && (L1 === null || l1 < L1)) { L1 = l1; L1i = q; } }
          if (L1 !== null && L <= L1 && L >= L1 * 0.95) {
            var M = null, Mi = -1;
            for (q = L1i + 1; q < Li; q++) { var hm = __at("high", q); if (hm !== null && (M === null || hm > M)) { M = hm; Mi = q; } }
            if (M !== null && (M - L1) / (H - L1) >= 0.4) {
              var above = false;
              for (q = Mi + 1; q <= e; q++) { var hx = __at("high", q); if (hx !== null && hx > M) { above = true; break; } }
              if (!above) out = { kind: "double-bottom", pivot: M, mid: Mi, pts: [[P, H], [L1i, L1], [Mi, M], [Li, L]] };
            }
          }
        }
      }
      if (!out && depth <= flatDepth && len >= Math.round(flatWeeks * wk)) out = { kind: "flat", pivot: H, mid: null, pts: [] };
      if (!out) return null;
      return { P: P, len: len, L: L, Li: Li, depth: depth, out: out };
      }
      // the window's highest high (tried first, as before), and the TOPS no later bar (up to e) has exceeded, newest first:
      // a bar of a decline (lower than the bar before) is no top, or a crash's own bars would fill the tries
      var top = -1, run = null, tops = [];
      for (var q = e; q >= Math.max(0, e - maxLen + 1); q--) {
        var hq = __at("high", q);
        if (hq === null || (run !== null && !(hq > run))) continue;
        run = hq; top = q;
        var hb = q > 0 ? __at("high", q - 1) : null;
        if (hb === null || hq >= hb) tops.push(q);
      }
      // ⭐ (2026-12-20, P5599: "no arrow where price visibly closed above the drawn pivot", 6 breakouts in 1500 bars) a base
      // that forms under an older, higher peak (a stock rebuilding after a deep correction) is measured from its OWN peak:
      // the window's highest high first, then up to six newer tops, oldest first; none before the last breakout's bar
      var found = null;
      if (top >= 0) {
        var tries = [top].concat(tops.filter(function (x) { return x !== top; }).reverse()).filter(function (x) { return x >= st.minStart; }).slice(0, 7);
        for (var ti = 0; ti < tries.length && !found; ti++) found = baseFrom(tries[ti]);
      }
      var c = __at("close", t), cur = st.cur, breakout = false;
      // a cup or double bottom whose handle or second low is unsettled for a bar reads as a flat base from the same peak:
      // it is still the base it was, armed at the pivot it had
      if (found && cur && cur.status === "forming" && cur.kind !== "flat" && found.out.kind === "flat" && found.P === cur.start) found = null;
      if (found) {
        // (2027-01-01, stats_table-022: a base of a year ago still "forming") the base this one follows, as it ended
        if (cur && cur.start !== found.P) (st.ended = st.ended || []).push(cur);
        cur = st.cur = { kind: found.out.kind, status: "forming", start: found.P, end: e, pivot: found.out.pivot, depth: found.depth,
          low: found.L, lowIndex: found.Li, mid: found.out.mid, shape: found.out.pts, breakoutBar: null };
      } else if (cur && cur.status === "forming") {
        // found before and not on this bar (a high over its peak, a wick too deep): still the base, armed at its pivot
        var ce = __at("close", e);
        if (e - cur.start + 1 > maxLen || (ce !== null && ce < cur.low)) cur.status = "failed";
        else cur.end = e;
      }
      if (cur && cur.status === "forming" && c !== null) {
        if (c > cur.pivot) { cur.status = "breakout"; cur.breakoutBar = t; st.minStart = t; breakout = true; }
        else if (!found && c < cur.low) cur.status = "failed";
      }
      if (!cur) return none();
      var len = cur.end - cur.start + 1, pts;
      if (cur.kind === "flat") pts = [[cur.start, cur.pivot], [cur.end, cur.pivot], [cur.end, cur.low], [cur.start, cur.low]];
      else {
        pts = cur.shape.slice();
        var cl = __at("close", cur.end);
        if (cl !== null && cur.end > pts[pts.length - 1][0]) pts.push([cur.end, cl]);
      }
      return { kind: cur.kind, status: cur.status, age: cur.status === "forming" ? 0 : t - cur.end, start: cur.start, end: cur.end,
        pivot: cur.pivot, depth: cur.depth, length: len, weeks: len / wk, low: cur.low, lowIndex: cur.lowIndex, mid: cur.mid,
        points: pts, breakout: breakout, breakoutBar: cur.breakoutBar, before: st.ended ? st.ended.length : 0, ended: st.ended, wk: wk };
    });
    if (!r || r.kind === null) { var no = none(); no.past = []; return no; }
    var o = copy(r); o.points = r.points.map(function (p) { return p.slice(); });
    // the bases before this one, newest first: how each ENDED ('replaced': a newer base formed first) and where it broke out
    o.past = (r.ended || []).slice(Math.max(0, r.before - 20), r.before).reverse().map(function (b) {
      var n = b.end - b.start + 1;
      return { kind: b.kind, status: b.status === "forming" ? "replaced" : b.status, age: __i - b.end, start: b.start, end: b.end, pivot: b.pivot,
        depth: b.depth, length: n, weeks: n / r.wk, low: b.low, lowIndex: b.lowIndex, mid: b.mid, breakoutBar: b.breakoutBar };
    });
    delete o.before; delete o.ended; delete o.wk;
    return o;
  }
  // ⭐⭐ (2026-12-20, set N N126 x3: "relative volume divides by an average that includes today", "readings meant in days use
  // chart bars") TWO READINGS EVERY GROWTH TRADER USES, each defined once:
  //   adr(len = 20): average daily range percent, 100 * (the mean of high / low over the last len bars, this one included - 1)
  //   rvol(len): on a daily or longer chart, this bar's volume over the mean volume of the len bars BEFORE it (len 50); on an
  //     intraday chart, the regular session's volume so far over the mean of the same time of day's session volume so far
  //     on the len sessions before (len 20; known once 5 such sessions are), null outside the regular session
  function adr(len) {
    len = whole(len === undefined ? 20 : len, "adr", 1);
    if (__i - len + 1 < 0) return null;
    var s = 0;
    for (var k = 0; k < len; k++) { var hh = __at("high", __i - k), ll = __at("low", __i - k); if (hh === null || ll === null || !(ll > 0)) return null; s += hh / ll; }
    return 100 * (s / len - 1);
  }
  function rvol(len) {
    var intraday = __dvResolution().isintraday;
    len = whole(len === undefined ? (intraday ? 20 : 50) : len, "rvol", 1);
    if (!intraday) {
      var v0 = __at("volume", __i);
      if (v0 === null || __i - len < 0) return null;
      var s = 0;
      for (var k = 1; k <= len; k++) { var vk = __at("volume", __i - k); if (vk === null) return null; s += vk; }
      return s > 0 ? v0 / (s / len) : null;
    }
    return walk("__rvol|" + len, __i, function () { return { day: null, cum: 0, hist: {} }; }, function (st, t) {
      var ses = __sessionAt ? __sessionAt(t) : null, v = __at("volume", t);
      if (!ses || !ses.regular || v === null) return null;
      if (st.day !== ses.day) { st.day = ses.day; st.cum = 0; }
      st.cum += v;
      var at = st.hist[ses.minute] || (st.hist[ses.minute] = []), out = null;
      if (at.length >= Math.min(len, 5)) {
        var sum = 0;
        for (var q = 0; q < at.length; q++) sum += at[q];
        out = sum > 0 ? st.cum / (sum / at.length) : null;
      }
      at.push(st.cum);
      if (at.length > len) at.shift();
      return out;
    });
  }
  // ⭐⭐ (2026-12-20, set N N148 x3: "divergence fires once in 1500 bars") DIVERGENCE between price and an oscillator, from
  // swings confirmed 'right' bars later (never repainting). on 'price' (the default) the swings are price's lows / highs and
  // the oscillator is read on those bars; on 'osc' the swings are the oscillator's own and price is read on its bars
  // (TradingView's built-in Divergence Indicator). Each swing is compared with the one before of its kind, from 'minBars'
  // to 'maxBars' bars earlier:
  //   regular bull: price a lower low, the oscillator a higher low   hidden bull: price a higher low, oscillator a lower low
  //   regular bear: price a higher high, oscillator a lower high     hidden bear: price a lower high, oscillator a higher high
  // { bull, bear, hiddenBull, hiddenBear, low, high }: true on the bar the newer swing is confirmed; low / high is
  // { from: {index, price, osc}, to: {index, price, osc} } for a swing confirmed on this bar (to draw the pair), else null
  // ⭐⭐ (2026-12-22, a daily divergence asked for on a 5 minute chart) opts.tf 'D', 'W' or 'M' (from the indicator's timeframes
  // list) takes the swings on THAT timeframe's finished periods, read by 'bar.tf': left, right, minBars and maxBars then
  // count its periods. A period is known on the first bar its read gives it, so a swing is confirmed once 'right' more have
  // finished, and is never moved or taken back. 'osc' is still a series of this chart, holding the oscillator OF THAT TIMEFRAME as
  // bar.set('rsi', bar.tfTa('D', 'rsi', 'close', 14)): a period's value is the one it holds on the bar the period becomes known.
  // Each swing also carries 'time' (the period's start, ms), 'confirmed' and 'confirmedIndex' (the time and the index of the
  // chart bar that confirmed it); its 'index' is the chart bar inside the period that made its high or low (a regular-session
  // one where there is one). A period this chart has no bar of has nowhere to be drawn and starts no pair.
  var tfRead = null;              // this run's own bar.tf ('add')
  function divergence(osc, opts) {
    if (typeof osc !== "string" || !osc) throw new Error("bar.ta.divergence(osc, opts): osc is the name of a series set with bar.set, as 'rsi'");
    opts = opts || {};
    var left = whole(opts.left === undefined ? 5 : opts.left, "divergence", 1), right = whole(opts.right === undefined ? left : opts.right, "divergence", 1);
    var minBars = whole(opts.minBars === undefined ? 5 : opts.minBars, "divergence", 1), maxBars = whole(opts.maxBars === undefined ? 60 : opts.maxBars, "divergence", 1);
    var on = opts.on === undefined ? "price" : opts.on;
    if (on !== "price" && on !== "osc") throw new Error("bar.ta.divergence(osc, opts): on is 'price' or 'osc', got " + JSON.stringify(on));
    var tf = __tfOf(opts.tf, "bar.ta.divergence");
    if (tf && tf !== "D" && tf !== "W" && tf !== "M") throw new Error("bar.ta.divergence(osc, opts): tf is 'D', 'W' or 'M' (the timeframes whose periods have a date), not " + JSON.stringify(tf));
    function none() { return { bull: false, bear: false, hiddenBull: false, hiddenBear: false, low: null, high: null }; }
    // the value at j when it is a swing of 'read' (known 'right' later), else null
    function swingAt(read, j, up) {
      var own = read(j);
      if (own === null || j - left < 0) return null;
      for (var q = j - left; q <= j + right; q++) {
        if (q === j) continue;
        var x = read(q);
        if (x === null) { if (q < j) continue; return null; }
        if (!((up ? own > x : own < x) || (q < j && own === x))) return null;
      }
      return own;
    }
    // a confirmed swing against the one before of its kind, 'n' its place among the bars (or periods) counted
    function compare(st, up, pt, n, res) {
      var was = up ? st.hi : st.lo;
      if (up) st.hi = { pt: pt, n: n }; else st.lo = { pt: pt, n: n };
      if (!was || n - was.n < minBars || n - was.n > maxBars) return;
      var prev = was.pt, pair = { from: copy(prev), to: copy(pt) };
      if (up) {
        res.high = pair;
        if (pt.price > prev.price && pt.osc < prev.osc) res.bear = true;
        if (pt.price < prev.price && pt.osc > prev.osc) res.hiddenBear = true;
      } else {
        res.low = pair;
        if (pt.price < prev.price && pt.osc > prev.osc) res.bull = true;
        if (pt.price > prev.price && pt.osc < prev.osc) res.hiddenBull = true;
      }
    }
    function onChart(st, t) {
      var res = none(), j = t - right;
      if (j < 0) return res;
      for (var k = 0; k < 2; k++) {
        var up = k === 1, px = up ? "high" : "low", src = on === "price" ? px : osc;
        if (swingAt(function (q) { return __at(src, q); }, j, up) === null) continue;
        var pt = { index: j, price: __at(px, j), osc: __at(osc, j) };
        if (pt.price !== null && pt.osc !== null) compare(st, up, pt, j, res);
      }
      return res;
    }
    // ── the finished periods of 'tf', each added once, on the bar its read first gives it
    function period(t, back, last) {   // as bar t reads it (a call that first asks later catches the earlier bars up)
      var was = __i; __i = t;
      try {
        var time = tfRead(tf, "time", back);
        if (last !== null && time !== null && time <= last) return { time: time };        // one already added: nothing more to read
        return { time: time, high: tfRead(tf, "high", back), low: tfRead(tf, "low", back), osc: null, hiAt: null, loAt: null };
      } finally { __i = was; }
    }
    function drawn(st, t) {      // the chart's own bars, so a swing knows where it is drawn
      var s = __sessionAt ? __sessionAt(t) : null, h = __at("high", t), l = __at("low", t);
      if (!s) return;
      var key = periodOf(tf, t), at = st.at[key];
      if (!at || (s.regular && !at.regular)) at = st.at[key] = { regular: s.regular, hi: null, hiAt: null, lo: null, loAt: null };
      if (at.regular && !s.regular) return;
      if (h !== null && (at.hi === null || h > at.hi)) { at.hi = h; at.hiAt = t; }
      if (l !== null && (at.lo === null || l < at.lo)) { at.lo = l; at.loAt = t; }
    }
    function onPeriods(st, t) {
      if (__readsSupplied === null) return none();              // a check run reads nothing
      var res = none(), now = period(t, 0, st.last), fresh = [now], k, p;
      drawn(st, t);
      if (st.last === null) for (k = 1; k <= left; k++) { p = period(t, k, null); if (p.time !== null) fresh.unshift(p); }   // what the first swings are measured against
      if (__readsPending || now.time === null || (st.last !== null && now.time <= st.last)) return res;
      if (st.last !== null) for (k = 1; k <= __READ_BACK_MAX && !__readsPending; k++) {           // a period the chart had no bar after
        p = period(t, k, st.last);
        if (p.time !== null && p.time <= st.last) break;
        if (p.time !== null) fresh.unshift(p);
      }
      st.last = now.time; now.osc = __at(osc, t);
      for (k = 0; k < fresh.length; k++) {
        p = fresh[k];
        var iso = __isoDay(p.time), key = tf === "M" ? iso.slice(0, 7) : iso, at = st.at[key];
        if (at) { p.hiAt = at.hiAt; p.loAt = at.loAt; delete st.at[key]; }
        st.all.push(p);
        var j = st.all.length - 1 - right;
        if (j < 0) continue;
        for (var m = 0; m < 2; m++) {
          var up = m === 1, f = on === "price" ? (up ? "high" : "low") : "osc", w = st.all[j];
          if (swingAt(function (q) { return st.all[q][f]; }, j, up) === null) continue;
          var pt = { index: up ? w.hiAt : w.loAt, price: up ? w.high : w.low, osc: w.osc, time: w.time, confirmed: __S.time[t], confirmedIndex: t };
          if (pt.index !== null && pt.price !== null && pt.osc !== null) compare(st, up, pt, j, res);
        }
      }
      return res;
    }
    var r = walk("__div|" + osc + "|" + left + "|" + right + "|" + minBars + "|" + maxBars + "|" + on + "|" + tf, __i,
      function () { return { lo: null, hi: null, all: [], at: {}, last: null }; }, tf ? onPeriods : onChart);
    if (!r) return none();
    return { bull: r.bull, bear: r.bear, hiddenBull: r.hiddenBull, hiddenBear: r.hiddenBear,
      low: r.low ? { from: copy(r.low.from), to: copy(r.low.to) } : null, high: r.high ? { from: copy(r.high.from), to: copy(r.high.to) } : null };
  }
  // ⭐⭐ (2026-12-16, JS capability: chart patterns) THE CLASSIC SHAPES, read off confirmed swings so nothing repaints: a
  // swing is known 'right' bars after it forms, and a pattern is CONFIRMED only by a close through its line.
  //   two tops / bottoms within 'tol' percent, the dip between them at least 'tol' deep, come from beyond the neckline
  //     -> double-top / double-bottom (confirmed by a close through the dip's price; gone on a close beyond the tops)
  //   three such tops / bottoms -> triple-top / triple-bottom (the neckline is the deeper dip's price)
  //   three highs, the middle 'tol' percent over both others, the others within 'tol' of each other
  //     -> head-shoulders / inverse-head-shoulders (the neckline runs through the two swings between)
  //   the last five swings, three on one line and two on the other, the two lines closing in on each other: a line is
  //   flat when it moves less than tol / 2 percent over the pattern
  //     -> ascending- / descending- / symmetrical-triangle, rising- / falling-wedge (confirmed by a close outside either
  //        line; gone when the lines meet, or when a newer swing no longer fits)
  // { confirmed: [the ones completing on this bar], forming: [at most one reversal and one triangle or wedge], last }
  // a pattern: { kind, bias, status, dir, start, end, bar, target, neckline, upper, lower, points, lines }
  function chartPatterns(left, right, tol) {
    left = whole(left === undefined ? 5 : left, "chartPatterns", 1); right = whole(right === undefined ? left : right, "chartPatterns", 1);
    tol = tol === undefined ? 3 : tol;
    if (typeof tol !== "number" || !(tol > 0) || tol > 20) throw new Error("bar.ta.chartPatterns(left, right, tol): tol is a percent above 0 and up to 20, got " + JSON.stringify(tol));
    function lineAt(a, b, x) { return a.price + (b.price - a.price) * (x - a.index) / (b.index - a.index); }
    function pt(q) { return { index: q.index, price: q.price, isHigh: q.isHigh }; }
    // the pattern as bar t reads it: its lines run to this bar
    function snap(p, t) {
      var o = { kind: p.kind, bias: p.bias, status: p.status, dir: p.dir, start: p.pts[0].index, end: p.pts[p.pts.length - 1].index,
                bar: p.bar, target: p.target, neckline: null, upper: null, lower: null, points: p.pts.map(pt), lines: [] };
      if (p.neck) {
        o.neckline = lineAt(p.neck[0], p.neck[1], t);
        o.lines.push({ x1: p.neck[0].index, y1: p.neck[0].price, x2: t, y2: o.neckline });
      } else {
        o.upper = lineAt(p.up[0], p.up[1], t); o.lower = lineAt(p.lo[0], p.lo[1], t);
        o.lines.push({ x1: p.up[0].index, y1: p.up[0].price, x2: t, y2: o.upper }, { x1: p.lo[0].index, y1: p.lo[0].price, x2: t, y2: o.lower });
      }
      return o;
    }
    function clone(o) {
      var c = {}; for (var k in o) c[k] = o[k];
      c.points = o.points.map(pt); c.lines = o.lines.map(copy);
      return c;
    }
    function reversal(sw) {
      var n = sw.length, a, b, c, d, e;
      if (n >= 5) {
        a = sw[n - 5]; b = sw[n - 4]; c = sw[n - 3]; d = sw[n - 2]; e = sw[n - 1];
        var hi = e.isHigh, sg = hi ? 1 : -1;
        if (sg * (c.price - a.price) / c.price * 100 >= tol && sg * (c.price - e.price) / c.price * 100 >= tol
            && Math.abs(a.price - e.price) / c.price * 100 <= tol) {
          return { kind: hi ? "head-shoulders" : "inverse-head-shoulders", bias: hi ? "bearish" : "bullish", down: hi, pts: [a, b, c, d, e],
                   neck: [b, d], inval: c.price, height: Math.abs(c.price - lineAt(b, d, c.index)) };
        }
      }
      // (2026-12-16) three tops within 'tol' of one another, both dips between them at least 'tol' deep, come from beyond
      // the neckline (the DEEPER dip's price): read before the double it grows out of, so the third top renames it
      if (n >= 6) {
        var o = sw[n - 6], t1 = sw[n - 5], d1 = sw[n - 4], t2 = sw[n - 3], d2 = sw[n - 2], t3 = sw[n - 1];
        var up3 = t3.isHigh, s3 = up3 ? 1 : -1;
        var far3 = up3 ? Math.max(t1.price, t2.price, t3.price) : Math.min(t1.price, t2.price, t3.price);
        var near3 = up3 ? Math.min(t1.price, t2.price, t3.price) : Math.max(t1.price, t2.price, t3.price);
        var neck3 = up3 ? Math.min(d1.price, d2.price) : Math.max(d1.price, d2.price);
        var shallow3 = up3 ? Math.max(d1.price, d2.price) : Math.min(d1.price, d2.price);
        if (Math.abs(far3 - near3) / far3 * 100 <= tol && s3 * (near3 - shallow3) / near3 * 100 >= tol && s3 * (neck3 - o.price) > 0) {
          return { kind: up3 ? "triple-top" : "triple-bottom", bias: up3 ? "bearish" : "bullish", down: up3, pts: [t1, d1, t2, d2, t3],
                   neck: [{ index: d1.index, price: neck3 }, { index: d1.index + 1, price: neck3 }], inval: far3, height: Math.abs(far3 - neck3) };
        }
      }
      if (n >= 4) {
        a = sw[n - 4]; b = sw[n - 3]; c = sw[n - 2]; d = sw[n - 1];
        var top = d.isHigh, s2 = top ? 1 : -1, near = top ? Math.min(b.price, d.price) : Math.max(b.price, d.price);
        var far = top ? Math.max(b.price, d.price) : Math.min(b.price, d.price);
        if (Math.abs(d.price - b.price) / b.price * 100 <= tol && s2 * (near - c.price) / near * 100 >= tol && s2 * (c.price - a.price) > 0) {
          return { kind: top ? "double-top" : "double-bottom", bias: top ? "bearish" : "bullish", down: top, pts: [b, c, d],
                   neck: [c, { index: c.index + 1, price: c.price }], inval: far, height: Math.abs(far - c.price) };
        }
      }
      return null;
    }
    // five swings in a row: three on one line (the middle one within tol / 2 percent of the line through the outer two) and
    // two on the other. Four swings fit two lines always, and nearly any pullback then reads as a triangle.
    function consolidation(sw) {
      var n = sw.length; if (n < 5) return null;
      var q = sw.slice(n - 5), three = [q[0], q[4]], two = [q[1], q[3]], flat = tol / 2;
      if (Math.abs(q[2].price - lineAt(q[0], q[4], q[2].index)) / q[2].price * 100 > flat) return null;
      var hs = q[0].isHigh ? three : two, ls = q[0].isHigh ? two : three;
      var first = q[0].index, end = q[4].index, span = end - first, mid = (lineAt(hs[0], hs[1], end) + lineAt(ls[0], ls[1], end)) / 2;
      if (span < 1 || !(mid > 0)) return null;
      var w0 = lineAt(hs[0], hs[1], first) - lineAt(ls[0], ls[1], first), w1 = lineAt(hs[0], hs[1], end) - lineAt(ls[0], ls[1], end);
      if (!(w1 > 0) || !(w1 < w0)) return null;                       // the two lines must be closing in, and not yet met
      var du = (hs[1].price - hs[0].price) / (hs[1].index - hs[0].index) * span / mid * 100;
      var dl = (ls[1].price - ls[0].price) / (ls[1].index - ls[0].index) * span / mid * 100;
      var kind = null, bias = "neutral";
      if (Math.abs(du) < flat && dl >= flat) { kind = "ascending-triangle"; bias = "bullish"; }
      else if (Math.abs(dl) < flat && du <= -flat) { kind = "descending-triangle"; bias = "bearish"; }
      else if (du <= -flat && dl >= flat) kind = "symmetrical-triangle";
      else if (du >= flat && dl >= flat) { kind = "rising-wedge"; bias = "bearish"; }
      else if (du <= -flat && dl <= -flat) { kind = "falling-wedge"; bias = "bullish"; }
      if (kind === null) return null;
      return { kind: kind, bias: bias, pts: q, up: hs, lo: ls, height: w0 };
    }
    function fresh(p) { p.status = "forming"; p.dir = null; p.bar = null; p.target = null; p.key = p.kind + "|" + p.pts[0].index; return p; }
    var r = walk("__cpat|" + left + "|" + right + "|" + tol, __i, function () { return { sw: [], rev: null, con: null, last: null, doneRev: "", doneCon: "" }; }, function (st, t) {
      var j = t - right, changed = false, done = [];
      function add(isHigh, price) {
        var s = st.sw, z = s.length ? s[s.length - 1] : null;
        if (z && z.isHigh === isHigh) {                                // two highs running: the higher one is the swing
          if (isHigh ? price > z.price : price < z.price) { s[s.length - 1] = { index: j, price: price, isHigh: isHigh }; return true; }
          return false;
        }
        s.push({ index: j, price: price, isHigh: isHigh }); if (s.length > 8) s.shift();
        return true;
      }
      if (j >= 0) {
        var ph = swingAt(j, true, left, right), pl = swingAt(j, false, left, right);
        var lastHigh = st.sw.length ? st.sw[st.sw.length - 1].isHigh : false;
        // a bar that is both a swing high and a swing low: the one that alternates is taken first
        if (lastHigh) { if (pl !== null && add(false, pl)) changed = true; if (ph !== null && add(true, ph)) changed = true; }
        else { if (ph !== null && add(true, ph)) changed = true; if (pl !== null && add(false, pl)) changed = true; }
      }
      if (changed) {
        var rv = reversal(st.sw);
        if (rv && rv.kind + "|" + rv.pts[0].index !== st.doneRev) st.rev = fresh(rv);
        var cn = consolidation(st.sw);
        st.con = cn && cn.kind + "|" + cn.pts[0].index !== st.doneCon ? fresh(cn) : null;
      }
      var c = __at("close", t), p, nk;
      if (c !== null && st.rev) {
        p = st.rev; nk = lineAt(p.neck[0], p.neck[1], t);
        var endR = p.pts[p.pts.length - 1].index;
        if (p.down ? c < nk : c > nk) {
          p.status = "confirmed"; p.dir = p.down ? "down" : "up"; p.bar = t; p.target = p.down ? nk - p.height : nk + p.height;
          st.last = snap(p, t); done.push(st.last); st.doneRev = p.key; st.rev = null;
        } else if ((p.down ? c > p.inval : c < p.inval) || t - endR > Math.max(20, 2 * (endR - p.pts[0].index))) st.rev = null;
      }
      if (c !== null && st.con) {
        p = st.con;
        var u = lineAt(p.up[0], p.up[1], t), l = lineAt(p.lo[0], p.lo[1], t);
        if (!(u > l)) st.con = null;                                   // the lines have met: nothing left to break out of
        else if (c > u || c < l) {
          p.status = "confirmed"; p.dir = c > u ? "up" : "down"; p.bar = t; p.target = c > u ? u + p.height : l - p.height;
          st.last = snap(p, t); done.push(st.last); st.doneCon = p.key; st.con = null;
        }
      }
      var forming = []; if (st.rev) forming.push(snap(st.rev, t)); if (st.con) forming.push(snap(st.con, t));
      return { confirmed: done, forming: forming, last: st.last };
    });
    if (!r) return { confirmed: [], forming: [], last: null };
    return { confirmed: r.confirmed.map(clone), forming: r.forming.map(clone), last: r.last ? clone(r.last) : null };
  }
  // ⭐⭐ (2026-12-15, JS capability: statistics) "WHAT HAPPENS AFTER X": over every past firing of the event whose 'horizon'
  // bars have fully passed (never a look ahead), the return from the event bar's close to the close 'horizon' bars later:
  // { count, avgPct, medianPct, winRate, bestPct, worstPct } (null before the first completes)
  // ⭐⭐ (2026-12-22, an earnings study that left out the earnings move) opts.base is the close the return is measured FROM:
  // 'event' (the default) the event bar's own, 'before' the bar before it, so the event bar's move is in the return. The end
  // stays the close 'horizon' bars after the EVENT bar, and with 'before' a horizon of 0 is the event bar's move alone.
  // AN EARNINGS REPORT is an event 'bar.earnings()' places by when it went public: before the open on its own session, after
  // the close on the next one. On a daily chart (or longer) that bar holds the reaction either way, so the bar before it
  // is the last close that did not know. BELOW A DAY the read is the last finished day's, so 'reported' is true a session
  // late, on the first bar of the session AFTER the reaction, and the bar before that one is the reaction's own last bar:
  // there the base is the last regular close before the reaction session (a report after the close trades that same evening,
  // so an after-hours bar would know it). (2026-12-31) Handed the reports' own sessions, 'reported' is already on the first
  // regular bar of the reaction, and the base is the last regular close before that session.
  function eventBase(e) {
    if (!__dvResolution().isintraday || !__parts.reportedAt(e)) return e - 1;
    var day = function (q) { var s = __sessionAt ? __sessionAt(q) : null; return __tradeRegular(s) ? s.day : null; };
    var own = __sessionAt ? __sessionAt(e) : null, react = null;
    for (var q = e - 1; own && q >= 0; q--) {
      var d = day(q);
      if (d === null || d === own.day) continue;
      if (__parts.onItsSession()) return q;
      if (react === null) react = d; else if (d !== react) return q;
    }
    return -1;                     // the chart does not hold that session: the report is not counted
  }
  function eventStats(cond, horizon, opts) {
    needName(cond, "eventStats");
    if (opts !== undefined && opts !== null) {
      if (typeof opts !== "object") throw new Error("bar.ta.eventStats(event, horizon, opts): opts is an object, { base: 'before' }");
      for (var on in opts) if (on !== "base") throw new Error("bar.ta.eventStats has no option '" + on + "': it takes base");
    }
    var base = !opts || opts.base === undefined || opts.base === null ? "event" : opts.base;
    if (base !== "event" && base !== "before") throw new Error("bar.ta.eventStats: base is 'event' or 'before', got " + JSON.stringify(base));
    horizon = whole(horizon === undefined ? 5 : horizon, "eventStats", base === "before" ? 0 : 1);
    var key = "__evst|" + cond + "|" + horizon + "|" + base;
    var r = walk(key, __i, function () { return { done: [] }; }, function (st, t) {
      var e = t - horizon;
      if (e >= 0) {
        var c = __at(cond, e);
        if (c !== null && c !== 0) {
          var a = __at("close", base === "before" ? eventBase(e) : e), b = __at("close", t);
          if (a !== null && b !== null && a !== 0) st.done.push(100 * (b - a) / a);
        }
      }
      return st.done.length;
    });
    var done = __memo[key].s.done.slice(0, r);
    var n = done.length;
    if (!n) return { count: 0, avgPct: null, medianPct: null, winRate: null, bestPct: null, worstPct: null };
    var sorted = done.slice().sort(function (x, y) { return x - y; }), sum = 0, wins = 0;
    for (var q = 0; q < n; q++) { sum += done[q]; if (done[q] > 0) wins += 1; }
    var m = Math.floor(n / 2);
    return { count: n, avgPct: sum / n, medianPct: n % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2, winRate: 100 * wins / n,
             bestPct: sorted[n - 1], worstPct: sorted[0] };
  }
  // ── how many (population) deviations this value sits from its window's average
  function zscore(src, len) {
    len = whole(len, "zscore", 2);
    var w = __window(src, len, __i); if (!w) return null;
    var mean = __mean(w);
    var v = 0; for (var q = 0; q < len; q++) v += (w[q] - mean) * (w[q] - mean);
    var sd = Math.sqrt(v / len);
    return sd === 0 ? null : (w[len - 1] - mean) / sd;
  }
  // ⭐⭐ (2026-12-16, tools on demand) VOLUME PROFILE over the last 'len' bars: the range from their lowest low to their
  // highest high cut into 'rows' equal price rows, each bar's volume shared equally over the rows its own range reaches into (a high resting on a row's floor is not in it).
  // poc = the middle of the row with the most volume; the value area grows from that row, taking the larger neighbour
  // each time, until it holds 'valueArea' percent of the volume (vah its top, val its bottom). null until two bars with
  // a range and some volume. { poc, vah, val, top, bottom, start: the first bar's index, rows: [{ low, high, volume, pct }] }
  function volumeProfile(len, rows, valueArea) {
    len = whole(len === undefined ? 100 : len, "volumeProfile", 2); rows = whole(rows === undefined ? 24 : rows, "volumeProfile", 2);
    valueArea = valueArea === undefined ? 70 : valueArea;
    if (rows > 200) throw new Error("bar.ta.volumeProfile(len, rows, valueArea): at most 200 rows");
    if (typeof valueArea !== "number" || !(valueArea > 0 && valueArea <= 100)) throw new Error("bar.ta.volumeProfile(len, rows, valueArea): valueArea is a percent from 1 to 100");
    var from = Math.max(0, __i - len + 1), top = -Infinity, bottom = Infinity, t, hi, lo, vv, k;
    for (t = from; t <= __i; t++) {
      hi = __at("high", t); lo = __at("low", t);
      if (hi === null || lo === null) continue;
      if (hi > top) top = hi; if (lo < bottom) bottom = lo;
    }
    if (!(top > bottom)) return null;
    var step = (top - bottom) / rows, vol = [], total = 0;
    for (k = 0; k < rows; k++) vol.push(0);
    for (t = from; t <= __i; t++) {
      hi = __at("high", t); lo = __at("low", t); vv = __at("volume", t);
      if (hi === null || lo === null || vv === null || !(vv > 0)) continue;
      var a = Math.min(rows - 1, Math.floor((lo - bottom) / step)), b = Math.max(a, Math.min(rows - 1, Math.ceil((hi - bottom) / step) - 1));
      var share = vv / (b - a + 1);
      for (k = a; k <= b; k++) vol[k] += share;
      total += vv;
    }
    if (!(total > 0)) return null;
    var poc = 0; for (k = 1; k < rows; k++) if (vol[k] > vol[poc]) poc = k;
    var low = poc, high = poc, got = vol[poc], need = total * valueArea / 100;
    while (got < need - 1e-9 * total && (low > 0 || high < rows - 1)) {
      var up = high < rows - 1 ? vol[high + 1] : -1, down = low > 0 ? vol[low - 1] : -1;
      if (up >= down) { high += 1; got += up; } else { low -= 1; got += down; }
    }
    var out = [];
    for (k = 0; k < rows; k++) out.push({ low: bottom + k * step, high: bottom + (k + 1) * step, volume: vol[k], pct: 100 * vol[k] / total });
    return { poc: bottom + (poc + 0.5) * step, vah: bottom + (high + 1) * step, val: bottom + low * step, top: top, bottom: bottom, start: from, rows: out };
  }
  // ⭐⭐ (2026-12-16, tools on demand) SEASONALITY: the return of every FINISHED calendar period on the chart (its last
  // close over the last close of the period before it), grouped by 'month' (Jan..Dec), 'quarter' (Q1..Q4) or 'weekday'
  // (Mon..Sun, each session against the one before). The period still forming is never counted (no look ahead).
  // { current: this bar's group, rows: [{ label, count, avgPct, winRate }] } (avgPct and winRate null while count is 0)
  var __SEASON = {
    month: { unit: "M", labels: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], at: function (key) { return +key.slice(5, 7) - 1; } },
    quarter: { unit: "Q", labels: ["Q1", "Q2", "Q3", "Q4"], at: function (key) { return +key.slice(5); } },
    weekday: { unit: "D", labels: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], at: function (key) { return (new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10))).getUTCDay() + 6) % 7; } }
  };
  function seasonality(by) {
    by = by === undefined ? "month" : by;
    var kind = typeof by === "string" ? __SEASON[by] : null;
    if (!kind) throw new Error("bar.ta.seasonality(by): by is 'month', 'quarter' or 'weekday'");
    var n = kind.labels.length;
    var r = walk("__season|" + by, __i, function () {
      var z = []; for (var k = 0; k < 3 * n; k++) z.push(0);
      return { cur: null, last: null, prev: null, acc: z };
    }, function (st, t) {
      // (2026-12-22, set x X051) a weekly bar's days where the program declares 'D': a week does not end when its month does
      var days = __daysIn(t);
      (days && days.length ? days : [__ownClose(t)]).forEach(function (x) {
        if (x[0] === null) return;
        var key = kind.unit === "D" ? x[0] : __PERIOD_KEYS[kind.unit](x[0]), c = x[1];
        if (st.cur !== null && key !== st.cur) {
          if (st.prev !== null && st.last !== null && st.prev !== 0) {
            var g = kind.at(st.cur), ret = 100 * (st.last - st.prev) / st.prev;
            st.acc[3 * g] += 1; st.acc[3 * g + 1] += ret; if (ret > 0) st.acc[3 * g + 2] += 1;
          }
          if (st.last !== null) { st.prev = st.last; st.last = null; }   // (2026-12-22) a period with no close counted as a 0% one
        }
        st.cur = key;
        if (c !== null) st.last = c;
      });
      return { cur: st.cur === null ? null : kind.at(st.cur), acc: st.acc.slice() };
    });
    var rows = [];
    for (var k = 0; k < n; k++) {
      var cnt = r ? r.acc[3 * k] : 0;
      rows.push({ label: kind.labels[k], count: cnt, avgPct: cnt ? r.acc[3 * k + 1] / cnt : null, winRate: cnt ? 100 * r.acc[3 * k + 2] / cnt : null });
    }
    return { current: r && r.cur !== null ? kind.labels[r.cur] : null, rows: rows };
  }
  // ⭐⭐ (2026-12-16, JS capability: the pattern library) CANDLESTICK PATTERNS, UCT's own catalogue: the same 66 patterns, numbers
  // and trend rules the screener and the candle library name a bar by (api/services/chart_iq/engine/uct_candles), so a script
  // and a scan agree on what a hammer is. One shape per bar (a hammer needs a decline before it, the same shape after an advance
  // is a hanging man, with no trend an umbrella), plus every multi-bar pattern that completes on this bar. Sizes are measured
  // against this symbol's own recent bars (15 bodies, 20 ranges, a 14-bar average true range), the trend from a 10-bar EMA.
  // Returns { type, label, bias: 'bullish' | 'bearish' | 'neutral', kind: 'reversal' | 'continuation' | 'indecision' | 'plain',
  // bars (how many bars the first pattern spans), trend: 'up' | 'down' | 'neutral' | 'unknown', matches: [every key, first
  // ranked first] }; every field null and matches [] on a bar with no range.
  // CDL-TABLE-BEGIN  [key, label, bars, bias, kind, rank, trend]  (generated from candle_catalog.py; tests/test_js_candles.py)
  var CDL = [
    ["hammer", "Hammer", 1, "bullish", "reversal", 200, "down"],
    ["hanging-man", "Hanging Man", 1, "bearish", "reversal", 201, "up"],
    ["shooting-star", "Shooting Star", 1, "bearish", "reversal", 202, "up"],
    ["inverted-hammer", "Inverted Hammer", 1, "bullish", "reversal", 203, "down"],
    ["umbrella", "Umbrella", 1, "neutral", "indecision", 210, null],
    ["inverted-umbrella", "Inverted Umbrella", 1, "neutral", "indecision", 211, null],
    ["bullish-belt-hold", "Bullish Belt Hold", 1, "bullish", "reversal", 220, "down"],
    ["bearish-belt-hold", "Bearish Belt Hold", 1, "bearish", "reversal", 221, "up"],
    ["white-marubozu", "White Marubozu", 1, "bullish", "continuation", 250, null],
    ["black-marubozu", "Black Marubozu", 1, "bearish", "continuation", 251, null],
    ["dragonfly-doji", "Dragonfly Doji", 1, "bullish", "reversal", 300, null],
    ["gravestone-doji", "Gravestone Doji", 1, "bearish", "reversal", 301, null],
    ["long-legged-doji", "Long-Legged Doji", 1, "neutral", "indecision", 302, null],
    ["doji", "Doji", 1, "neutral", "indecision", 303, null],
    ["high-wave", "High Wave", 1, "neutral", "indecision", 340, null],
    ["spinning-top", "Spinning Top", 1, "neutral", "indecision", 350, null],
    ["long-white", "Long White", 1, "bullish", "plain", 400, null],
    ["long-black", "Long Black", 1, "bearish", "plain", 401, null],
    ["white-candle", "White Candle", 1, "bullish", "plain", 410, null],
    ["black-candle", "Black Candle", 1, "bearish", "plain", 411, null],
    ["short-white", "Short White", 1, "bullish", "plain", 420, null],
    ["short-black", "Short Black", 1, "bearish", "plain", 421, null],
    ["rising-three-methods", "Rising Three Methods", 5, "bullish", "continuation", 20, "up"],
    ["falling-three-methods", "Falling Three Methods", 5, "bearish", "continuation", 21, "down"],
    ["abandoned-baby-bullish", "Abandoned Baby (Bull)", 3, "bullish", "reversal", 10, "down"],
    ["abandoned-baby-bearish", "Abandoned Baby (Bear)", 3, "bearish", "reversal", 11, "up"],
    ["morning-doji-star", "Morning Doji Star", 3, "bullish", "reversal", 13, "down"],
    ["evening-doji-star", "Evening Doji Star", 3, "bearish", "reversal", 14, "up"],
    ["morning-star", "Morning Star", 3, "bullish", "reversal", 15, "down"],
    ["evening-star", "Evening Star", 3, "bearish", "reversal", 16, "up"],
    ["three-black-crows", "Three Black Crows", 3, "bearish", "reversal", 17, "up"],
    ["three-white-soldiers", "Three White Soldiers", 3, "bullish", "reversal", 18, "down"],
    ["identical-three-crows", "Identical Three Crows", 3, "bearish", "reversal", 19, "up"],
    ["three-outside-up", "Three Outside Up", 3, "bullish", "reversal", 22, "down"],
    ["three-outside-down", "Three Outside Down", 3, "bearish", "reversal", 23, "up"],
    ["three-inside-up", "Three Inside Up", 3, "bullish", "reversal", 24, "down"],
    ["three-inside-down", "Three Inside Down", 3, "bearish", "reversal", 25, "up"],
    ["tri-star", "Tri-Star", 3, "neutral", "reversal", 26, null],
    ["two-crows", "Two Crows", 3, "bearish", "reversal", 27, "up"],
    ["upside-tasuki-gap", "Upside Tasuki Gap", 3, "bullish", "continuation", 28, "up"],
    ["downside-tasuki-gap", "Downside Tasuki Gap", 3, "bearish", "continuation", 29, "down"],
    ["stick-sandwich", "Stick Sandwich", 3, "bullish", "reversal", 30, "down"],
    ["advance-block", "Advance Block", 3, "bearish", "reversal", 31, "up"],
    ["deliberation", "Deliberation", 3, "bearish", "reversal", 32, "up"],
    ["hikkake-bull-confirmed", "Hikkake Confirmed (Bull)", 6, "bullish", "reversal", 33, null],
    ["hikkake-bear-confirmed", "Hikkake Confirmed (Bear)", 6, "bearish", "reversal", 34, null],
    ["hikkake-bull", "Hikkake (Bull)", 3, "bullish", "reversal", 35, null],
    ["hikkake-bear", "Hikkake (Bear)", 3, "bearish", "reversal", 36, null],
    ["kicking-bullish", "Kicking (Bull)", 2, "bullish", "reversal", 40, null],
    ["kicking-bearish", "Kicking (Bear)", 2, "bearish", "reversal", 41, null],
    ["bullish-engulfing", "Bullish Engulfing", 2, "bullish", "reversal", 45, "down"],
    ["bearish-engulfing", "Bearish Engulfing", 2, "bearish", "reversal", 46, "up"],
    ["last-engulfing-top", "Last Engulfing Top", 2, "bearish", "reversal", 47, "up"],
    ["last-engulfing-bottom", "Last Engulfing Bottom", 2, "bullish", "reversal", 48, "down"],
    ["dark-cloud-cover", "Dark Cloud Cover", 2, "bearish", "reversal", 50, "up"],
    ["piercing-line", "Piercing Line", 2, "bullish", "reversal", 51, "down"],
    ["harami-cross", "Harami Cross", 2, "neutral", "reversal", 52, null],
    ["bullish-harami", "Bullish Harami", 2, "bullish", "reversal", 53, "down"],
    ["bearish-harami", "Bearish Harami", 2, "bearish", "reversal", 54, "up"],
    ["tweezer-top", "Tweezer Top", 2, "bearish", "reversal", 55, "up"],
    ["tweezer-bottom", "Tweezer Bottom", 2, "bullish", "reversal", 56, "down"],
    ["thrusting", "Thrusting Line", 2, "bearish", "continuation", 57, "down"],
    ["on-neck", "On-Neck Line", 2, "bearish", "continuation", 58, "down"],
    ["matching-low", "Matching Low", 2, "bullish", "reversal", 59, "down"],
    ["homing-pigeon", "Homing Pigeon", 2, "bullish", "reversal", 60, "down"],
    ["separating-lines", "Separating Lines", 2, "neutral", "continuation", 61, null]
  ];
  // CDL-TABLE-END
  var CDL_BY = {}; for (var cq = 0; cq < CDL.length; cq++) CDL_BY[CDL[cq][0]] = CDL[cq];
  function cdB(x) { return Math.abs(x.c - x.o); }
  function cdR(x) { return x.h - x.l; }
  function cdUp(x) { return x.c >= x.o; }
  function cdHi(x) { return Math.max(x.o, x.c); }
  function cdLo(x) { return Math.min(x.o, x.c); }
  function cdCur(q) { return q.bs[q.n - 1]; }
  function cdPrev(q, k) { return q.n >= k + 1 ? q.bs[q.n - 1 - k] : null; }
  function cdBand(q) { return Math.max(0.05 * q.atr, q.tick); }
  function cdEq(q, a, b) { return Math.abs(a - b) <= cdBand(q); }
  function cdLong(q, x) { return !!q.avgBody && cdB(x) >= q.avgBody; }
  function cdNontrivial(q, x) { return cdB(x) > Math.max(0.1 * q.avgBody, q.tick); }
  function cdDoji(x) { var r = cdR(x); return r > 0 && cdB(x) / r <= 0.1; }
  function cdAtExtreme(q, k, bull) {
    if (q.n < k + 10) return false;
    var i, lo = Infinity, hi = -Infinity, plo = Infinity, phi = -Infinity;
    for (i = q.n - k; i < q.n; i++) { lo = Math.min(lo, q.bs[i].l); hi = Math.max(hi, q.bs[i].h); }
    for (i = q.n - k - 10; i < q.n - k; i++) { plo = Math.min(plo, q.bs[i].l); phi = Math.max(phi, q.bs[i].h); }
    var band = 0.25 * q.atr;
    return bull ? lo <= plo + band : hi >= phi - band;
  }
  function cdMoveOk(q, k, trend) {
    if ((trend !== "up" && trend !== "down") || q.n < k + 11 || !q.atr) return false;
    var d = q.bs[q.n - k - 1].c - q.bs[q.n - k - 11].c;
    return trend === "up" ? d >= 2 * q.atr : d <= -2 * q.atr;
  }
  function cdGapUp(q, a, b) { return cdLo(b) > cdHi(a) + cdBand(q); }
  function cdGapDn(q, a, b) { return cdHi(b) < cdLo(a) - cdBand(q); }
  function cdShadowUp(q, a, b) { return b.l > a.h + cdBand(q); }
  function cdShadowDn(q, a, b) { return b.h < a.l - cdBand(q); }
  function cdEngulf(q, bull) {
    var p = cdPrev(q, 1);
    if (p === null || !cdNontrivial(q, p)) return false;
    var cur = cdCur(q);
    if (cdUp(cur) !== bull || cdUp(p) === bull) return false;
    var lo = cdLo(p), hi = cdHi(p);
    return bull ? cur.o <= lo && cur.c >= hi && (cur.o < lo || cur.c > hi) : cur.o >= hi && cur.c <= lo && (cur.o > hi || cur.c < lo);
  }
  function cdHarami(q, bull) {
    var p = cdPrev(q, 1);
    if (p === null || !cdNontrivial(q, p)) return false;
    var cur = cdCur(q);
    if (cdUp(p) === bull || cdB(p) < q.avgBody) return false;
    return cdHi(cur) <= cdHi(p) && cdLo(cur) >= cdLo(p) && cdB(cur) < cdB(p) && cdB(cur) <= 0.5 * cdB(p);
  }
  function cdHaramiCross(q) {
    if (!cdDoji(cdCur(q))) return false;
    return (cdHarami(q, true) && q.trend === "down") || (cdHarami(q, false) && q.trend === "up");
  }
  // how far this close reaches back into the bar before's body, as a share of it; null with no body to measure
  function cdDepth(q) {
    var p = cdPrev(q, 1);
    if (p === null || cdB(p) <= 0) return null;
    return !cdUp(p) ? (cdCur(q).c - cdLo(p)) / cdB(p) : (cdHi(p) - cdCur(q).c) / cdB(p);
  }
  function cdMaru(q, x, bull) {
    var r = cdR(x);
    if (r <= 0 || cdB(x) / r < 0.9 || !cdLong(q, x)) return false;
    return cdUp(x) === bull;
  }
  function cdStar(q, bull, dojiStar) {
    var b1 = cdPrev(q, 2), b2 = cdPrev(q, 1), b3 = cdCur(q);
    if (b1 === null || b2 === null) return false;
    if (cdB(b1) < q.avgBody || cdUp(b1) === bull) return false;
    if (cdB(b2) >= cdB(b1) * 0.5) return false;
    if (cdDoji(b2) !== dojiStar) return false;
    if (cdUp(b3) !== bull) return false;
    if (!(bull ? cdGapDn(q, b1, b2) : cdGapUp(q, b1, b2))) return false;
    var mid1 = (b1.o + b1.c) / 2.0;
    return (bull ? b3.c > mid1 : b3.c < mid1) && q.trend === (bull ? "down" : "up");
  }
  function cdAbandoned(q, bull) {
    var b1 = cdPrev(q, 2), b2 = cdPrev(q, 1), b3 = cdCur(q);
    if (b1 === null || b2 === null) return false;
    if (!(cdB(b2) <= Math.max(0.1 * cdR(b2), q.tick))) return false;
    if (!cdLong(q, b1)) return false;
    if (bull) return cdShadowDn(q, b1, b2) && cdShadowUp(q, b2, b3) && !cdUp(b1) && cdUp(b3) && q.trend === "down";
    return cdShadowUp(q, b1, b2) && cdShadowDn(q, b2, b3) && cdUp(b1) && !cdUp(b3) && q.trend === "up";
  }
  // three bars one way, each opening inside the body before it and closing further: the bars, or null
  function cdThreeRun(q, bull) {
    var b = [cdPrev(q, 2), cdPrev(q, 1), cdCur(q)], i;
    if (b[0] === null || b[1] === null) return null;
    for (i = 0; i < 3; i++) if (cdUp(b[i]) !== bull || cdB(b[i]) < q.avgBody * 0.5 || cdR(b[i]) <= 0) return null;
    for (i = 1; i < 3; i++) {
      var prv = b[i - 1], cur = b[i];
      if (!(cdLo(prv) <= cur.o && cur.o <= cdHi(prv) && (bull ? cur.c > prv.c : cur.c < prv.c))) return null;
    }
    return b;
  }
  function cdAllLong(q, b) { return cdLong(q, b[0]) && cdLong(q, b[1]) && cdLong(q, b[2]); }
  function cdIdenticalCrows(q) {
    var b = cdThreeRun(q, false);
    if (b === null || q.trend !== "up" || !cdAllLong(q, b)) return false;
    return cdEq(q, b[1].o, b[0].c) && cdEq(q, b[2].o, b[1].c);
  }
  function cdDeliberation(q) {
    var b = cdThreeRun(q, true);
    return b !== null && q.trend === "up" && cdB(b[2]) < q.avgBody * 0.5;
  }
  function cdInsidePair(q, bull) {
    var a = cdPrev(q, 2), b = cdPrev(q, 1);
    if (a === null || b === null || cdB(a) < q.avgBody || cdUp(a) === bull) return false;
    return cdHi(b) <= cdHi(a) && cdLo(b) >= cdLo(a) && cdB(b) < cdB(a) && cdB(b) <= 0.5 * cdB(a);
  }
  function cdOutsidePair(q, bull) {
    var a = cdPrev(q, 2), b = cdPrev(q, 1);
    if (a === null || b === null || cdB(a) <= 0 || cdUp(a) === bull || cdUp(b) !== bull) return false;
    var lo = cdLo(a), hi = cdHi(a);
    return bull ? b.o <= lo && b.c >= hi && (b.o < lo || b.c > hi) : b.o >= hi && b.c <= lo && (b.o > hi || b.c < lo);
  }
  function cdMethods(q, bull) {
    if (q.n < 5) return false;
    var b1 = q.bs[q.n - 5], b5 = cdCur(q), last = q.bs[q.n - 2];
    if (cdUp(b1) !== bull || cdB(b1) < q.avgBody) return false;
    for (var i = q.n - 4; i < q.n - 1; i++) { var m = q.bs[i]; if (m.h > b1.h || m.l < b1.l || cdB(m) > 0.5 * cdB(b1)) return false; }
    if (cdUp(b5) !== bull || cdB(b5) < q.avgBody * 0.5) return false;
    if (bull ? b5.o <= last.c : b5.o >= last.c) return false;
    return bull ? b5.c > b1.c : b5.c < b1.c;
  }
  function cdTasuki(q, bull) {
    var b1 = cdPrev(q, 2), b2 = cdPrev(q, 1), b3 = cdCur(q);
    if (b1 === null || b2 === null) return false;
    if (cdUp(b1) !== bull || cdUp(b2) !== bull || cdUp(b3) === bull) return false;
    if (!(bull ? cdGapUp(q, b1, b2) : cdGapDn(q, b1, b2))) return false;
    var inside = cdLo(b2) < b3.o && b3.o < cdHi(b2);
    var holds = bull ? cdHi(b1) < b3.c && b3.c < cdLo(b2) : cdHi(b2) < b3.c && b3.c < cdLo(b1);
    return inside && holds;
  }
  // an inside bar, then a bar breaking out of it: 1 a break DOWN (the bullish trap), -1 a break up, 0 neither
  function cdHikkake(q, back) {
    var j = q.n - 1 - back;
    if (j < 2) return 0;
    var b1 = q.bs[j - 2], ins = q.bs[j - 1], brk = q.bs[j];
    if (!(ins.h < b1.h && ins.l > b1.l)) return 0;
    if (brk.h < ins.h && brk.l < ins.l) return 1;
    if (brk.h > ins.h && brk.l > ins.l) return -1;
    return 0;
  }
  function cdHikkakeConfirmed(q, bull) {
    if (cdHikkake(q, 0)) return false;
    var c = cdCur(q).c;
    for (var back = 1; back <= 3; back++) {
      var sig = cdHikkake(q, back);
      if (!sig) continue;
      var ins = q.bs[q.n - 2 - back];
      if (bull && sig === 1 && c > ins.h) return true;
      if (!bull && sig === -1 && c < ins.l) return true;
    }
    return false;
  }
  var CDL_DETECT = {
    "rising-three-methods": function (q) { return cdMethods(q, true) && q.trend === "up"; },
    "falling-three-methods": function (q) { return cdMethods(q, false) && q.trend === "down"; },
    "abandoned-baby-bullish": function (q) { return cdAbandoned(q, true); },
    "abandoned-baby-bearish": function (q) { return cdAbandoned(q, false); },
    "morning-doji-star": function (q) { return cdStar(q, true, true) && !cdAbandoned(q, true); },
    "evening-doji-star": function (q) { return cdStar(q, false, true) && !cdAbandoned(q, false); },
    "morning-star": function (q) { return cdStar(q, true, false); },
    "evening-star": function (q) { return cdStar(q, false, false); },
    "three-black-crows": function (q) {
      var b = cdThreeRun(q, false);
      if (b === null || q.trend !== "up" || !cdAllLong(q, b)) return false;
      for (var i = 0; i < 3; i++) if (b[i].c - b[i].l > 0.25 * cdR(b[i])) return false;
      return !cdIdenticalCrows(q);
    },
    "three-white-soldiers": function (q) {
      var b = cdThreeRun(q, true);
      if (b === null || q.trend !== "down" || !cdAllLong(q, b)) return false;
      var far = 0.6 * q.avgRange5;
      for (var i = 0; i < 3; i++) if (b[i].h - b[i].c > 0.25 * cdR(b[i])) return false;
      return !(cdB(b[1]) < cdB(b[0]) - far || cdB(b[2]) < cdB(b[1]) - far);
    },
    "identical-three-crows": cdIdenticalCrows,
    "three-outside-up": function (q) { return cdOutsidePair(q, true) && cdUp(cdCur(q)) && cdCur(q).c > cdPrev(q, 1).c && q.trend === "down"; },
    "three-outside-down": function (q) { return cdOutsidePair(q, false) && !cdUp(cdCur(q)) && cdCur(q).c < cdPrev(q, 1).c && q.trend === "up"; },
    "three-inside-up": function (q) { return cdInsidePair(q, true) && cdUp(cdCur(q)) && cdCur(q).c > cdHi(cdPrev(q, 2)) && q.trend === "down"; },
    "three-inside-down": function (q) { return cdInsidePair(q, false) && !cdUp(cdCur(q)) && cdCur(q).c < cdLo(cdPrev(q, 2)) && q.trend === "up"; },
    "tri-star": function (q) {
      var a = cdPrev(q, 2), b = cdPrev(q, 1), c = cdCur(q);
      if (a === null || b === null || !cdDoji(a) || !cdDoji(b) || !cdDoji(c)) return false;
      if (q.trend === "up") return cdGapUp(q, a, b) && cdGapDn(q, b, c);
      if (q.trend === "down") return cdGapDn(q, a, b) && cdGapUp(q, b, c);
      return false;
    },
    "two-crows": function (q) {
      var b1 = cdPrev(q, 2), b2 = cdPrev(q, 1), b3 = cdCur(q);
      if (b1 === null || b2 === null) return false;
      return cdUp(b1) && cdB(b1) >= q.avgBody && !cdUp(b2) && !cdUp(b3) && cdGapUp(q, b1, b2) && cdLo(b2) <= b3.o && b3.o <= cdHi(b2)
        && cdLo(b1) < b3.c && b3.c < cdHi(b1) && q.trend === "up";
    },
    "upside-tasuki-gap": function (q) { return cdTasuki(q, true) && q.trend === "up"; },
    "downside-tasuki-gap": function (q) { return cdTasuki(q, false) && q.trend === "down"; },
    "stick-sandwich": function (q) {
      var b1 = cdPrev(q, 2), b2 = cdPrev(q, 1), b3 = cdCur(q);
      if (b1 === null || b2 === null) return false;
      return !cdUp(b1) && cdUp(b2) && !cdUp(b3) && cdEq(q, b3.c, b1.c) && q.trend === "down";
    },
    "advance-block": function (q) {
      var b = cdThreeRun(q, true);
      if (b === null || q.trend !== "up") return false;
      var far = 0.6 * q.avgRange5;
      var shrinking = cdB(b[1]) < cdB(b[0]) - far || cdB(b[2]) < cdB(b[1]) - far;
      return (shrinking || b[2].h - b[2].c > 0.25 * cdR(b[2])) && !cdDeliberation(q);
    },
    "deliberation": cdDeliberation,
    "hikkake-bull-confirmed": function (q) { return cdHikkakeConfirmed(q, true); },
    "hikkake-bear-confirmed": function (q) { return cdHikkakeConfirmed(q, false); },
    "hikkake-bull": function (q) { return cdHikkake(q, 0) === 1; },
    "hikkake-bear": function (q) { return cdHikkake(q, 0) === -1; },
    "kicking-bullish": function (q) { var p = cdPrev(q, 1); return p !== null && cdMaru(q, p, false) && cdMaru(q, cdCur(q), true) && cdCur(q).l > p.h; },
    "kicking-bearish": function (q) { var p = cdPrev(q, 1); return p !== null && cdMaru(q, p, true) && cdMaru(q, cdCur(q), false) && cdCur(q).h < p.l; },
    "bullish-engulfing": function (q) { return cdEngulf(q, true) && q.trend === "down"; },
    "bearish-engulfing": function (q) { return cdEngulf(q, false) && q.trend === "up"; },
    "last-engulfing-top": function (q) { return cdEngulf(q, true) && q.trend === "up"; },
    "last-engulfing-bottom": function (q) { return cdEngulf(q, false) && q.trend === "down"; },
    "dark-cloud-cover": function (q) {
      var p = cdPrev(q, 1), cur = cdCur(q), depth = cdDepth(q);
      if (depth === null || !cdUp(p) || cdUp(cur) || !cdNontrivial(q, p) || !cdLong(q, p)) return false;
      return q.trend === "up" && cur.o > p.h && depth > 0.5 && cur.c > p.o;
    },
    "piercing-line": function (q) {
      var p = cdPrev(q, 1), cur = cdCur(q), depth = cdDepth(q);
      if (depth === null || cdUp(p) || !cdUp(cur) || !cdNontrivial(q, p) || !cdLong(q, p)) return false;
      return q.trend === "down" && cur.o < p.l && depth > 0.5 && cur.c < p.o;
    },
    "harami-cross": cdHaramiCross,
    "bullish-harami": function (q) { return cdHarami(q, true) && q.trend === "down" && !cdHaramiCross(q); },
    "bearish-harami": function (q) { return cdHarami(q, false) && q.trend === "up" && !cdHaramiCross(q); },
    "tweezer-top": function (q) { var p = cdPrev(q, 1), cur = cdCur(q); return p !== null && q.trend === "up" && cdEq(q, cur.h, p.h) && cdUp(p) && !cdUp(cur); },
    "tweezer-bottom": function (q) { var p = cdPrev(q, 1), cur = cdCur(q); return p !== null && q.trend === "down" && cdEq(q, cur.l, p.l) && !cdUp(p) && cdUp(cur); },
    "thrusting": function (q) {
      var p = cdPrev(q, 1), cur = cdCur(q), depth = cdDepth(q);
      if (depth === null || cdUp(p) || !cdUp(cur) || !cdNontrivial(q, p) || !cdLong(q, p)) return false;
      return q.trend === "down" && cur.o < p.l && depth >= 0.25 && depth <= 0.5;
    },
    "on-neck": function (q) {
      var p = cdPrev(q, 1), cur = cdCur(q);
      if (p === null || cdUp(p) || !cdUp(cur) || !cdLong(q, p)) return false;
      return q.trend === "down" && cur.o < p.l && cdEq(q, cur.c, p.l);
    },
    "matching-low": function (q) {
      var p = cdPrev(q, 1), cur = cdCur(q);
      if (p === null || cdUp(p) || cdUp(cur)) return false;
      return q.trend === "down" && cdEq(q, cur.c, p.c);
    },
    "homing-pigeon": function (q) {
      var p = cdPrev(q, 1), cur = cdCur(q);
      if (p === null || cdUp(p) || cdUp(cur) || !cdNontrivial(q, p)) return false;
      return q.trend === "down" && cdHi(cur) <= cdHi(p) && cdLo(cur) >= cdLo(p) && cdB(cur) < cdB(p) && cdLong(q, p) && cdB(cur) <= 0.5 * cdB(p);
    },
    "separating-lines": function (q) {
      var p = cdPrev(q, 1), cur = cdCur(q);
      if (p === null) return false;
      var order = (q.trend === "up" && !cdUp(p) && cdUp(cur)) || (q.trend === "down" && cdUp(p) && !cdUp(cur));
      return order && cdEq(q, cur.o, p.o) && cdB(cur) >= q.avgBody;
    }
  };
  // the trend a pattern of 'k' bars is read in: the bar before it against a 10-bar EMA of the closes up to that bar
  function cdTrend(st, n, k, atr) {
    var first = n - k, anchor = first - 1;
    if (anchor < 40) return "unknown";
    var now = st.ema[anchor], back3 = st.ema[anchor - 3], b1 = st.bs[first], mid = (b1.o + b1.c) / 2.0, dead = 0.25 * atr;
    if (mid > now + dead && now > back3) return "up";
    if (mid < now - dead && now < back3) return "down";
    return "neutral";
  }
  function cdPlain(x) {
    if (x.longBody) return x.up ? "long-white" : "long-black";
    if (x.shortBody) return x.up ? "short-white" : "short-black";
    return x.up ? "white-candle" : "black-candle";
  }
  function cdShape(q, x) {
    if (x.noise) return cdPlain(x);
    if (x.bodyPct <= 0.01) {
      if (x.upperPct <= 0.1 && x.lowerPct >= 0.6) return "dragonfly-doji";
      if (x.lowerPct <= 0.1 && x.upperPct >= 0.6) return "gravestone-doji";
    }
    var bottom = q.trend === "down" && cdAtExtreme(q, 1, true) && cdMoveOk(q, 1, "down");
    var top = q.trend === "up" && cdAtExtreme(q, 1, false) && cdMoveOk(q, 1, "up");
    if (x.lowerPct >= 2 * x.bodyPct && x.upperPct <= 0.1) return bottom ? "hammer" : top ? "hanging-man" : "umbrella";
    if (x.upperPct >= 2 * x.bodyPct && x.lowerPct <= 0.1) return bottom ? "inverted-hammer" : top ? "shooting-star" : "inverted-umbrella";
    if (x.bodyPct <= 0.1) return x.upperPct >= 0.25 && x.lowerPct >= 0.25 ? "long-legged-doji" : "doji";
    if (x.bodyPct >= 0.9 && x.longBody) return x.up ? "white-marubozu" : "black-marubozu";
    if (x.longBody) {
      if (x.up && x.lowerPct <= 0.02 && bottom) return "bullish-belt-hold";
      if (!x.up && x.upperPct <= 0.02 && top) return "bearish-belt-hold";
    }
    if (x.bodyPct < 0.3) {
      var longRange = !!x.avgRange && x.rng > 1.5 * x.avgRange;
      return x.upperPct + x.lowerPct >= 3.0 * x.bodyPct && longRange ? "high-wave" : "spinning-top";
    }
    return cdPlain(x);
  }
  function cdMean(arr, from, to) { var s = 0; for (var i = from; i < to; i++) s += arr[i]; return to > from ? s / (to - from) : 0.0; }
  // (2026-12-16) pattern: a reversal or a continuation completes here (every bar has a type: a plain or an indecision
  // candle is not a pattern to mark; "label every pattern" drew "Black Candle" on every bar)
  var CDL_NONE = { type: null, label: null, bias: null, kind: null, bars: null, trend: null, pattern: false, matches: [] };
  function candles() {
    var r = walk("__candles", __i, function () { return { bs: [], ema: [], tr: [], body: [], range: [] }; }, function (st, t) {
      var o = __at("open", t), h = __at("high", t), l = __at("low", t), c = __at("close", t);
      if (o === null || h === null || l === null || c === null) return null;
      var b = { o: o, h: h, l: l, c: c }, n = st.bs.length + 1, prev = n > 1 ? st.bs[n - 2] : null;
      st.bs.push(b);
      st.ema.push(prev === null ? c : c * (2.0 / 11) + st.ema[n - 2] * (1 - 2.0 / 11));
      if (prev !== null) st.tr.push(Math.max(h - l, Math.abs(h - prev.c), Math.abs(l - prev.c)));
      st.body.push(Math.abs(c - o)); st.range.push(h - l);
      var rng = h - l;
      if (Math.min(o, c) < l || Math.max(o, c) > h || !(rng > 0)) return null;   // a bar that is not a candle still counts as history
      var nt = st.tr.length, atr = nt ? cdMean(st.tr, Math.max(0, nt - 14), nt) : 0.0, hist = n - 1;
      var body = Math.abs(c - o), tick = c >= 1 ? 0.01 : 0.0001;
      var q = { bs: st.bs, n: n, atr: atr, tick: tick, trend: cdTrend(st, n, 1, atr),
        avgBody: cdMean(st.body, Math.max(0, hist - 15), hist), avgRange5: cdMean(st.range, Math.max(0, hist - 5), hist) };
      var x = { rng: rng, up: c >= o, bodyPct: body / rng, upperPct: (h - Math.max(o, c)) / rng, lowerPct: (Math.min(o, c) - l) / rng,
        avgRange: cdMean(st.range, Math.max(0, hist - 20), hist), noise: rng < Math.max(4 * tick, 0.005 * c) };
      x.longBody = !!q.avgBody && body > 1.5 * q.avgBody; x.shortBody = !!q.avgBody && body < 0.5 * q.avgBody;
      var matched = [CDL_BY[cdShape(q, x)]], trends = { 1: q.trend };
      for (var k = 0; k < CDL.length; k++) {
        var p = CDL[k], span = p[2], detect = CDL_DETECT[p[0]];
        if (!detect || n < span + 1) continue;
        var flat = false;
        for (var j = n - span; j < n; j++) if (st.range[j] <= 0) { flat = true; break; }
        if (flat) continue;
        if (trends[span] === undefined) trends[span] = cdTrend(st, n, span, atr);
        q.trend = trends[span];
        if (!detect(q)) continue;
        // the pattern's own setting: the move before it (2 ATR over 10 bars), and a reversal at the 10-bar extreme
        if (p[6] !== null) { if (!cdMoveOk(q, span, p[6])) continue; }
        else if (p[0] === "harami-cross" || p[0] === "tri-star" || p[0] === "separating-lines") { if (!cdMoveOk(q, span, q.trend)) continue; }
        if (p[4] === "reversal" && p[3] !== "neutral" && p[6] !== null && !cdAtExtreme(q, span, p[3] === "bullish")) continue;
        matched.push(p);
      }
      matched.sort(function (a, b2) { return a[5] - b2[5] || (a[0] < b2[0] ? -1 : a[0] > b2[0] ? 1 : 0); });
      var first = matched[0], label = first[1], keys = [];
      if (matched.length > 1) label += " (" + matched[1][1] + ")" + (matched.length > 2 ? " +" + (matched.length - 2) : "");
      for (var m = 0; m < matched.length; m++) keys.push(matched[m][0]);
      if ((keys.indexOf("white-marubozu") >= 0 || keys.indexOf("black-marubozu") >= 0) && keys.indexOf("marubozu") < 0) keys.push("marubozu");
      return { type: first[0], label: label, bias: first[3], kind: first[4], bars: first[2], trend: trends[first[2]],
               pattern: first[4] === "reversal" || first[4] === "continuation", matches: keys };
    });
    if (!r) return copy(CDL_NONE);
    var out = copy(r); out.matches = r.matches.slice();
    return out;
  }
  var TA = {
    candles: candles, eventStats: eventStats, zscore: zscore, volumeProfile: volumeProfile, seasonality: seasonality,
    ichimoku: ichimoku, sar: sar, fvg: fvg, swings: swings, bases: bases, divergence: divergence, structure: structure, adr: adr, rvol: rvol, orderBlocks: orderBlocks, chartPatterns: chartPatterns,
    vwap: vwap, vwapBands: vwapBands, avwap: avwap,
    cum: function (src) { return since("sum", null, src, __i); },
    sumSince: function (cond, src) { return since("sum", needName(cond, "sumSince"), src, __i); },
    highestSince: function (cond, src) { return since("max", needName(cond, "highestSince"), src === undefined ? "high" : src, __i); },
    lowestSince: function (cond, src) { return since("min", needName(cond, "lowestSince"), src === undefined ? "low" : src, __i); },
    valuewhen: valuewhen,
    // one pair read once (__crossPair): two calls would each take a scalar slot, the second only on some bars
    cross: function (a, b, id) { var p = __crossPair(a, b, id); return p !== null && ((p[0] > p[1] && p[2] <= p[3]) || (p[0] < p[1] && p[2] >= p[3])); },
    supertrend: supertrend, marketCycle: marketCycle, dmi: dmi, percentrank: percentrank, percentile: percentile, median: median, linreg: linreg,
    correlation: correlation, roc: roc, vwma: vwma, hma: hma, mfi: mfi, pivotPoints: pivotPoints, zigzag: zigzag,
    alma: alma, mom: mom, dev: dev, variance: variance, cmo: cmo, tsi: tsi, rising: rising, falling: falling, swma: swma,
    cog: cog, range: range, kc: kc, kcw: kcw, bbw: bbw,
    highestbars: function (src, len) { return extremeBars(src === undefined ? "high" : src, len, true, "highestbars"); },
    lowestbars: function (src, len) { return extremeBars(src === undefined ? "low" : src, len, false, "lowestbars"); }
  };
  /** The library's names on this run's 'bar.ta' (not enumerable; a name the script already gave 'bar.ta' is its own). */
  function add(bar) {
    tfRead = bar.tf;
    for (var k in TA) if (!(k in bar.ta)) Object.defineProperty(bar.ta, k, { value: TA[k], writable: true, configurable: true, enumerable: false });
  }
  return { add: add, names: function () { return Object.keys(TA); } };
})();
// ⭐⭐⭐ (2026-12-15, JS capability: backtests) bar.trade, ONE position tracked correctly by construction. A member's "how often
// does this work" was hand-written bookkeeping, and the stop was tested on the close (set d strategy-D001). Here an entry fills at
// this bar's close; on every LATER bar the stop and target are tested against that bar's own prices before compute runs: a gap
// through either fills at the open, else a touch of the low (long stop) or high (long target) fills at the level; when one bar
// touches both, the STOP is taken (no intrabar order is known: the conservative reading, said in the contract).
var __trades = (function () {
  var st = null;
  function reset() { st = { open: null, closed: [], last: null, eq: 1, grossEq: 1, skipped: 0, cost: 0, peak: 100, dd: 0, grossPeak: 100, grossDd: 0 }; }
  function pctOf(t, px) { return 100 * (t.side === "long" ? px - t.entry : t.entry - px) / t.entry; }
  // (2026-12-16, strategies) what is still held closes at px: the trade's return is every part's, weighted, less the costs of
  // both sides. ⭐ (2026-12-22, set x X034: "show net and gross results next to each other") grossPct is the same trade before
  // those costs. A script had only the net one and kept a second book of its own for the gross column: the two measured the
  // drawdown and the average differently, so the columns could not be compared
  function close(px, reason) {
    var t = st.open; t.exit = px; t.exitBar = __i; t.reason = reason; t.grossPct = t.banked + t.left * pctOf(t, px); t.pct = t.grossPct - st.cost * t.size;
    t.left = 0; t.bars = __i - t.bar;
    st.closed.push(t); st.last = t; st.open = null; st.eq *= 1 + t.pct / 100; st.grossEq *= 1 + t.grossPct / 100;
  }
  // the trailing stop after this bar: the best price since the entry, less the distance; it never loosens
  function trailTo(t, best) {
    var d = t.trail !== null ? t.trail : best * t.trailPct / 100, next = t.side === "long" ? best - d : best + d;
    if (t.stop === null || (t.side === "long" ? next > t.stop : next < t.stop)) t.stop = next;
  }
  // ⭐⭐ (2027-01-01, strategy-014: "Max drawdown 8.5%" over an equity curve that fell 11%) THE DRAWDOWN IS THE CURVE'S: the
  // equity marked at every bar's close, an open trade's loss in it, as buy and hold's is measured. Read off closed trades alone
  // it missed every fall a trade came back from. The bar before is marked here, once nothing more can change it
  function mark(j) {
    if (st.open && __at("close", j) === null) return;             // no price there: nothing to mark
    var n = marked(st.eq, j), g = marked(st.grossEq, j);
    st.peak = Math.max(st.peak, n); st.dd = Math.max(st.dd, 100 * (1 - n / st.peak));
    st.grossPeak = Math.max(st.grossPeak, g); st.grossDd = Math.max(st.grossDd, 100 * (1 - g / st.grossPeak));
  }
  function step() {
    if (__i > 0 && (st.open || st.closed.length)) mark(__i - 1);
    st.last = null;
    var t = st.open; if (!t || t.bar >= __i) return;
    var long = t.side === "long";
    // (2026-12-16, K006 / K015: "a stop touched on the entry bar is ignored, which flatters the win rate") AN ENTRY FILLED AT ITS
    // BAR'S OPEN HAS THE REST OF THAT BAR AHEAD OF IT: a stop or target that bar traded THROUGH took the trade out there (a level
    // the bar only touched is the bar's own low or high, which was not known at the open, and does not). Told on this bar, the
    // first one that can know it, as a trade that left on its entry bar.
    if (t.first) {
      var f = t.first, h0 = __at("high", t.bar), l0 = __at("low", t.bar); t.first = null;
      if (h0 !== null && l0 !== null) {
        var hit0 = f.stop !== null && (long ? l0 < f.stop : h0 > f.stop) ? "stop" : f.target !== null && (long ? h0 > f.target : l0 < f.target) ? "target" : null;
        if (hit0) { close(hit0 === "stop" ? f.stop : f.target, hit0); st.last.exitBar = st.last.bar; st.last.bars = 0; return; }
      }
    }
    // ⭐ (2026-12-20, set N N535 x3: "intraday trades are held overnight and stops fill on after-hours bars") flat: 'session'
    // closes the trade at the close of its regular session's last bar on an intraday chart, never at a gap or an after-hours
    // print. That bar is known by the clock and the trade is closed ON it (below, after the stop and the target), a half
    // day's 12:55 included (2026-12-22: its 13:00 close is the calendar's). (2026-12-21, rig P5712) THIS IS THE FALLBACK, for
    // a last bar the clock could not name (a session whose last bars are missing): told on the first bar after it, recorded
    // on that last bar (exitBar), so it is bar.trade.last HERE while its exitBar is the bar before
    if (t.flat && __sessionAt && __i > 0 && __dvResolution().isintraday) {
      var sp = __sessionAt(__i - 1), sn = __sessionAt(__i);
      if (__tradeRegular(sp) && (!__tradeRegular(sn) || sn.day !== sp.day) && t.bar <= __i - 1) {
        var cp = __at("close", __i - 1);
        if (cp !== null) { close(cp, "session"); st.last.exitBar = __i - 1; st.last.bars = __i - 1 - st.last.bar; return; }
      }
    }
    var o = __at("open", __i), h = __at("high", __i), l = __at("low", __i); if (o === null || h === null || l === null) return;
    var stopGap = t.stop !== null && (long ? o <= t.stop : o >= t.stop), tgtGap = t.target !== null && (long ? o >= t.target : o <= t.target);
    if (stopGap) return close(o, "stop");
    if (tgtGap) return close(o, "target");
    // (2026-12-17, K001: "the engine tests an intrabar stop before a sell planned at the same bar's open, so some exits fill
    // worse than the open") a level reached INSIDE this bar came after its open, and compute has not run yet: what the trade
    // was is kept beside the close, so an exit the script makes at this bar's open is taken first (exit, below)
    var was = { left: t.left, eq: st.eq, grossEq: st.grossEq };
    if (t.stop !== null && (long ? l <= t.stop : h >= t.stop)) { was.px = t.stop; was.reason = "stop"; close(t.stop, "stop"); st.last.inside = was; return; }
    if (t.target !== null && (long ? h >= t.target : l <= t.target)) { was.px = t.target; was.reason = "target"; close(t.target, "target"); st.last.inside = was; return; }
    // ⭐⭐ (2026-12-21, rig P5712: a backtest looked for its exit with exitBar === bar.index, never saw a session close, and
    // kept a stale stop and took no entry for the rest of the month) flat: 'session' closes ON the regular session's last bar,
    // at its close: told on that bar (bar.trade.last, exitBar === bar.index, reason 'session'). After the stop and the target,
    // which the bar reached first; an exit the script makes at this bar's open is taken ahead of it (exit, below). Never on the
    // newest bar, which may still be forming: a live chart closes nothing early (the next run, with the bar complete, does)
    if (t.flat && __i < __n - 1 && __sessionEnds(__i)) {
      var cs = __at("close", __i);
      if (cs !== null) { was.px = cs; was.reason = "session"; close(cs, "session"); st.last.inside = was; return; }
    }
    if (t.maxBars !== null && __i - t.bar >= t.maxBars) { var c = __at("close", __i); if (c !== null) return close(c, "time"); }
    if (t.trail !== null || t.trailPct !== null) { t.best = long ? Math.max(t.best, h) : Math.min(t.best, l); trailTo(t, t.best); }
  }
  function amount(v, who) {
    if (v === undefined || v === null) return null;
    if (typeof v !== "number" || !isFinite(v) || v <= 0) __refuse("script:object", who + " is a number above 0");
    return v;
  }
  function level(v, who) {
    if (v === undefined || v === null) return null;
    if (typeof v !== "number" || !isFinite(v) || v <= 0) __refuse("script:object", who + " is a price above 0, or null");
    return v;
  }
  function view(t) { if (!t) return null; var o = {}; for (var k in t) if (k !== "first") o[k] = t[k]; return o; }
  // a share of a full position, as a percent: 100 when not given
  var MAX_SIZE = 10;
  function share(v, who) {
    if (v === undefined || v === null) return 1;
    if (typeof v !== "number" || !isFinite(v) || v <= 0 || v > 100 * MAX_SIZE) __refuse("script:object", who + " is a percent of a full position, above 0 and up to " + 100 * MAX_SIZE);
    return v / 100;
  }
  var api = {
    enter: function (side, opts) {
      var who = "bar.trade.enter(" + JSON.stringify(side) + ")";
      if (side !== "long" && side !== "short") __refuse("script:object", who + ": side is 'long' or 'short'");
      if (st.open) return false;
      var c = __at("close", __i); if (c === null) return false;
      var o = opts && typeof opts === "object" ? opts : {};
      var stop = level(o.stop, who + "'s stop"), target = level(o.target, who + "'s target"), px = c, atOpen = false;
      // (2026-12-16) the fill: this bar's close, or the price the script names when this bar traded there (the open of a gap day)
      if (o.price !== undefined && o.price !== null) {
        px = level(o.price, who + "'s price");
        var hi = __at("high", __i), lo = __at("low", __i);
        if (hi === null || lo === null || px > hi || px < lo) { st.skipped += 1; return false; }
        atOpen = px === __at("open", __i);
      }
      // (2026-12-16, K006) an entry with no room is not taken, and is counted: a stop at the day's low on a day that closed there
      // used to refuse the whole script, and the chart drew nothing of ten years of other trades
      // (2026-12-16, K006 again: 73 of 177 gap days opened at their low and were left out of "buy every gap, stop at the day's low")
      // a stop AT the fill is a stop with nothing to lose, not a wrong one: the trade is taken and the stop is tested from the next bar
      if ((stop !== null && (side === "long" ? stop > px : stop < px)) || (target !== null && (side === "long" ? target <= px : target >= px))) { st.skipped += 1; return false; }
      // (2026-12-20, N535) flat: 'session' trades the regular session only: no entry on a pre-market or after-hours bar
      if (o.flat !== undefined && o.flat !== null && o.flat !== "session") __refuse("script:object", who + "'s flat is 'session' (close at the regular session's last bar), got " + JSON.stringify(o.flat));
      var flat = o.flat === "session" && __dvResolution().isintraday;
      // (2026-12-21, rig P5712) nor one filled at the close of the session's last bar, where it would be closed at once
      if (flat) { var sc = __sessionAt ? __sessionAt(__i) : null; if (!__tradeRegular(sc) || (px === c && __sessionEnds(__i))) { st.skipped += 1; return false; } }
      var trail = amount(o.trail, who + "'s trail"), trailPct = amount(o.trailPct, who + "'s trailPct"), maxBars = amount(o.bars, who + "'s bars");
      if (maxBars !== null && Math.floor(maxBars) !== maxBars) __refuse("script:object", who + "'s bars is a whole number of bars");
      // (2026-12-16, scaling in) size: the share of a full position this entry takes (a third now, the rest with add)
      var size = share(o.size, who + "'s size");
      st.open = { side: side, entry: px, bar: __i, stop: stop, target: target, trail: trail, trailPct: trail === null ? trailPct : null,
                  maxBars: maxBars, best: px, left: size, banked: 0, size: size, adds: 0, flat: flat };
      if (trail !== null || trailPct !== null) trailTo(st.open, px);
      if (atOpen && (st.open.stop !== null || target !== null)) st.open.first = { stop: st.open.stop, target: target };
      return true;
    },
    // ⭐⭐ (2026-12-16, scaling in / pyramiding) add({ pct: 50 }): that share of a FULL position more, at this bar's close (or at
    // 'price' when this bar traded there). The trade's entry becomes the average price of what is held, weighted by the money in
    // each part, so its return is every part's; stop and target, when given, replace the trade's. Nothing is added past
    // MAX_SIZE full positions, or with no room to the stop or target: such an add is not taken and is counted (skipped).
    add: function (opts) {
      var who = "bar.trade.add", t = st.open; if (!t) return false;
      var c = __at("close", __i); if (c === null) return false;
      var o = opts && typeof opts === "object" ? opts : {}, px = c;
      var f = share(o.pct, who + "'s pct");
      if (o.price !== undefined && o.price !== null) {
        px = level(o.price, who + "'s price");
        var hi = __at("high", __i), lo = __at("low", __i);
        if (hi === null || lo === null || px > hi || px < lo) { st.skipped += 1; return false; }
      }
      var stop = o.stop !== undefined ? level(o.stop, who + "'s stop") : t.stop, target = o.target !== undefined ? level(o.target, who + "'s target") : t.target;
      var long = t.side === "long";
      if (t.left + f > MAX_SIZE + 1e-9 || (stop !== null && (long ? stop > px : stop < px)) || (target !== null && (long ? target <= px : target >= px))) { st.skipped += 1; return false; }
      t.entry = (t.left + f) / (t.left / t.entry + f / px);
      t.left += f; t.size += f; t.adds += 1; t.stop = stop; t.target = target;
      return true;
    },
    // exit(): all that is held, at this bar's close. ⚰️ (2026-12-25) It closed ONE full position: after an add, or an entry of more
    // than 100, the rest stayed open under a call that says it is out. exit({ pct: 50 }): that share of a FULL position, the rest stays open
    exit: function (opts) {
      var late = null;
      if (!st.open) {
        // an exit AT THIS BAR'S OPEN is ahead of a stop or target the bar reached later: that close is taken back and the
        // exit made at the open; of a part exit, the rest still leaves at the level the bar reached
        var z = st.last, zo = __at("open", __i);
        if (!z || !z.inside || z.exitBar !== __i || zo === null || !opts || typeof opts !== "object" || opts.price === undefined
          || opts.price === null || level(opts.price, "bar.trade.exit's price") !== zo) return false;
        late = z.inside; z.inside = null; st.closed.pop(); st.eq = late.eq; st.grossEq = late.grossEq; z.left = late.left; st.open = z; st.last = null;
      }
      var c = __at("close", __i); if (c === null) return false;
      var part = opts && typeof opts === "object" && opts.pct !== undefined && opts.pct !== null ? amount(opts.pct, "bar.trade.exit's pct") / 100 : Infinity;
      var t = st.open;
      // (2026-12-16, K009 / K015: "entries fill at the next open while exits fill at the same close") an exit fills where its
      // entry may: this bar's close, or the price the script names when this bar traded there (price: bar.open, the bar after
      // the signal). Never at a price the bar did not trade: such an exit is not made.
      if (opts && typeof opts === "object" && opts.price !== undefined && opts.price !== null) {
        var xp = level(opts.price, "bar.trade.exit's price"), xh = __at("high", __i), xl = __at("low", __i);
        if (xh === null || xl === null || xp > xh || xp < xl) return false;
        c = xp;
      }
      if (part < t.left - 1e-9) { t.banked += part * pctOf(t, c); t.left -= part; if (late) close(late.px, late.reason); return true; }
      close(c, "exit"); return true;
    },
    // a commission and a slippage, each a percent of the trade PER SIDE: both sides come off every trade closed from here on
    costs: function (opts) {
      var o = opts && typeof opts === "object" ? opts : {}, sum = 0, ks = ["commissionPct", "slippagePct"];
      for (var q = 0; q < ks.length; q++) {
        var x = o[ks[q]]; if (x === undefined || x === null) continue;
        if (typeof x !== "number" || !isFinite(x) || x < 0) __refuse("script:object", "bar.trade.costs' " + ks[q] + " is a percent from 0");
        sum += x;
      }
      st.cost = 2 * sum; return true;
    },
    // the closed trades, newest first: [{ side, entry, exit, bar, exitBar, bars, pct, reason }]
    trades: function (n) {
      n = n === undefined ? 20 : n;
      if (typeof n !== "number" || !(n >= 1) || Math.floor(n) !== n) __refuse("script:object", "bar.trade.trades(n): n is a whole number from 1");
      return st.closed.slice(-Math.min(n, 500)).reverse().map(view);
    },
    move: function (opts) {
      if (!st.open) return false;
      var o = opts && typeof opts === "object" ? opts : {};
      if (o.stop !== undefined) st.open.stop = level(o.stop, "bar.trade.move's stop");
      if (o.target !== undefined) st.open.target = level(o.target, "bar.trade.move's target");
      return true;
    },
    // (2026-12-22, X034) 'gross': the same measures of the same trades before the costs, as they stood at this call. Worked
    // out only when it is read: a script that asks for stats() on every bar walks its trades once, as before
    stats: function () {
      var n = st.closed.length, now = marked(st.eq), ge = marked(st.grossEq), o = measured("pct", n);
      o.maxDrawdownPct = drawn(o.maxDrawdownPct, st.dd, st.peak, now);
      var gdd = st.grossDd, gpk = st.grossPeak;
      o.equity = api.equity;   // (2026-12-16, capability K031: stats().equity plotted an empty pane) the curve is read here too
      Object.defineProperty(o, "gross", { enumerable: true, configurable: true, get: function () { var g = measured("grossPct", n); g.equity = ge; g.maxDrawdownPct = drawn(g.maxDrawdownPct, gdd, gpk, ge); return g; } });
      return o;
    }
  };
  function measured(key, n) {
    var wins = 0, gain = 0, loss = 0, sum = 0, eq = 1, peak = 1, dd = 0, held = 0, best = null, worst = null;
    for (var q = 0; q < n; q++) {
      var x = st.closed[q][key]; sum += x; held += st.closed[q].bars;
      if (best === null || x > best) best = x; if (worst === null || x < worst) worst = x;
      if (x > 0) { wins += 1; gain += x; } else loss += -x;
      eq *= 1 + x / 100; if (eq > peak) peak = eq; dd = Math.max(dd, 100 * (peak - eq) / peak);
    }
    return { trades: n, skipped: st.skipped, wins: wins, losses: n - wins, winRate: n ? 100 * wins / n : null, avgPct: n ? sum / n : null,
             totalPct: n ? 100 * (eq - 1) : null, profitFactor: loss > 0 ? gain / loss : null, maxDrawdownPct: n ? dd : null,
             avgWinPct: wins ? gain / wins : null, avgLossPct: n - wins ? -loss / (n - wins) : null, bestPct: best, worstPct: worst,
             avgBars: n ? held / n : null };
  }
  // the largest fall from a peak: of the closed trades, of every bar before this one, and of this bar. null before the first closed trade
  function drawn(closed, held, peak, now) { return closed === null ? null : Math.max(closed, held, 100 * (1 - now / Math.max(peak, now))); }
  // the open trade marked at this bar's close (or bar j's), on an equity of its own (net: 'eq', gross: 'grossEq')
  function marked(eq, j) {
    var c = st.open ? __at("close", j === undefined ? __i : j) : null;
    if (c !== null) eq *= 1 + (st.open.banked + st.open.left * pctOf(st.open, c)) / 100;
    return 100 * eq;
  }
  // (2026-12-30, the standard set's strategy-008: "Trades 2, -26.98%" beside an equity curve up 61%) the open trade says where it
  // stands, marked at this bar's close as the equity is: stats() counts closed trades only, and a table can now say the rest
  Object.defineProperty(api, "open", { get: function () {
    var o = view(st.open), c = o ? __at("close", __i) : null;
    if (o) o.pct = c === null ? null : st.open.banked + st.open.left * pctOf(st.open, c);
    return o;
  }, enumerable: true });
  Object.defineProperty(api, "last", { get: function () { return view(st.last); }, enumerable: true });
  // ⭐⭐ (2026-12-21, capability N535: "the stop runs straight from one trade's stop into the next, tall vertical connectors")
  // THE STOP TO DRAW: the open trade's stop, and null while no trade is held AND on a bar a trade closed on. A trade that
  // opens on the bar another closed on (a stop-and-reverse, a re-entry) left no empty bar between the two stops, so a line
  // or step drawn from a hand-kept level joined them; here the new trade's stop starts on the bar after. A value the script
  // gives 'bar.trade.stop' itself is kept as its own for the run.
  Object.defineProperty(api, "stop", { enumerable: true,
    get: function () { return st.ownStop ? st.ownStop.v : st.open && !st.last && st.open.stop !== null ? st.open.stop : null; },
    set: function (v) { st.ownStop = { v: v }; } });
  // (2026-12-16) THE EQUITY CURVE: 100 at the start, every closed trade compounded, the open one marked at this bar's close
  Object.defineProperty(api, "equity", { get: function () { return marked(st.eq); }, enumerable: true });
  return { reset: reset, step: step, api: api };
})();
// (2026-12-27) A LOOK INSIDE A RUN, for the program's author (the Code tab's "Look inside a bar"). A run that asks for
// it (IN.inspect) keeps what bar.log wrote on each bar and returns the series the program named with bar.set; every
// other run (a chart, an alert, a scan) keeps nothing, so bar.log costs it one comparison.
// The bounds are the look's own: __LOG_CHARS a line, __LOG_PER_BAR lines a bar, __LOG_LINES a run; what is over is counted.
var __LOG = null, __LOG_CHARS = 300, __LOG_PER_BAR = 20, __LOG_LINES = 2000;
function __logText(v) {
  if (typeof v === "string") return v;
  if (typeof v === "number") return isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : String(v);
  if (v === undefined) return "undefined";
  if (v === null || typeof v === "boolean") return String(v);
  if (typeof v === "function") return "[function]";
  try { var j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch (e) { return String(v); }
}
// ⭐⭐ (2026-12-29) WHERE THE CHART ENDS. 'bar.isLast' and 'bar.count' are the two things a script reads that change when a newer
// bar arrives. A run says whether it read either ('meta.live'). A host that needs the value history will keep runs it once more
// SETTLED ('IN.settled'): no bar is the last and the count is far ahead, which is how every bar of this run reads once newer bars
// have arrived. An output that is the same in both runs does not depend on where the chart ends (alert_user_series.py).
var __liveRead = false, __settledRun = false, __SETTLED_AHEAD = 1000003;
function __run(IN) {
  if (!__def) throw new Error("the script never called indicator({...})");
  __liveRead = false; __settledRun = IN.settled === true;
  __LOG = IN.inspect === true ? { lines: Object.create(null), kept: 0, dropped: 0 } : null;
  // ⛔ a host that hands no caps gets none of the drawings: every drawing call is refused by name
  __caps = IN.caps && typeof IN.caps === "object" ? IN.caps : { maxDrawings: 0, maxTableCells: 0, maxTextChars: 0 };
  // ⛔ the declaration in the source is what the host supplied (the stored document's), or the run stops by name
  __syms = __declList(__syms.concat(__inputSymbols(__def.inputs, IN.inputs)), "symbols");
  __readsSupplied = IN.reads && __hostRead ? IN.reads : null;
  if (__readsSupplied) {
    var miss = __syms.filter(function (x) { return (__readsSupplied.symbols || []).indexOf(x) < 0; })
      .concat(__tfs.filter(function (x) { return (__readsSupplied.timeframes || []).indexOf(x) < 0; }));
    if (miss.length) throw new Error("UCT-READS-UNDECLARED: the script declares " + miss.join(", ") + ", which this indicator was not saved with");
  }
  var bars = IN.bars, n = bars.length; __n = n;
  var o = [], h = [], l = [], c = [], v = [], t = [], hl2 = [], hlc3 = [], ohlc4 = [];
  for (var j = 0; j < n; j++) { var b = bars[j]; o[j] = b[0]; h[j] = b[1]; l[j] = b[2]; c[j] = b[3]; v[j] = b[4]; t[j] = b[5]; var gap = b[1] === null || b[2] === null; hl2[j] = gap ? null : (b[1] + b[2]) / 2; gap = gap || b[3] === null; hlc3[j] = gap ? null : (b[1] + b[2] + b[3]) / 3; ohlc4[j] = gap || b[0] === null ? null : (b[0] + b[1] + b[2] + b[3]) / 4; }  // (2026-12-22) a missing price was added as 0
  __S.open = o; __S.high = h; __S.low = l; __S.close = c; __S.volume = v; __S.time = t; __S.hl2 = hl2; __S.hlc3 = hlc3; __S.ohlc4 = ohlc4;
  var keys = Object.keys(__def.outputs);
  // ⭐⭐ (gap #2) the columns each output fills: its own (none for an hline), and the colour / edge / OHLC columns beside it
  var out = {};
  var typeOf = {};
  var atOf = {};                 // (M3) the value markers, decided once
  var whoOf = {}, plain = [], PLAIN = ["line", "step", "histogram", "area", "value", "marker"], putEarly = [], putLate = [];   // (2026-12-21) each output's name in a refusal, and which pass fills it
  for (var k = 0; k < keys.length; k++) {
    var kk = keys[k], odk = __def.outputs[kk] || {}, tk = String(odk.type || "line");
    typeOf[kk] = tk;
    whoOf[kk] = "outputs." + kk;
    if (tk !== "hline") (tk === "fill" ? putLate : putEarly).push(kk);
    if (tk === "hline") continue;
    out[kk] = new Array(n);
    if (odk.barColor === true || tk === "candles" || tk === "fill") out[kk + "__color"] = new Array(n);
    if (tk === "candles") { out[kk + "__open"] = new Array(n); out[kk + "__high"] = new Array(n); out[kk + "__low"] = new Array(n); if (odk.hollow === true) out[kk + "__body"] = new Array(n); }
    if (tk === "fill" && __BUILTIN.indexOf(odk.between[1]) >= 0) out[kk + "__with"] = new Array(n);
    // (2026-12-09, visual step 14) Pine's plotarrow: the up and the down arrows' magnitudes, derived from the one value
    if (tk === "arrow") { out[kk + "__up"] = new Array(n); out[kk + "__down"] = new Array(n); }
    // (2026-12-13, M3) a marker AT A VALUE (Pine's plotshape at location.absolute): where it is drawn (1) and the price (__at)
    if (tk === "marker" && odk.position === "value") { out[kk + "__at"] = new Array(n); atOf[kk] = true; }
    if (tk !== "fill") plain.push(PLAIN.indexOf(tk) >= 0 && !atOf[kk] ? { col: out[kk], inks: odk.barColor === true ? out[kk + "__color"] : null, ink: null, ready: false } : null);
  }
  var inputs = Object.create(null);
  var decl = __def.inputs || {};
  for (var name in decl) inputs[name] = __inputValue(decl[name], Object.prototype.hasOwnProperty.call(IN.inputs || {}, name), (IN.inputs || {})[name]);
  var data = IN.data || {};
  var declaredData = Array.isArray(__def.data) ? __def.data : [];
  for (var dk in decl) {
    var dr = decl[dk] && decl[dk].type === "symbol" ? __dvReadOf(inputs[dk]) : null;   // a port's setting names breadth
    if (dr && declaredData.indexOf(dr) < 0) declaredData = declaredData.concat([dr]);
  }
  __declaredData = declaredData.map(String);
  __dvData = data; __dvRead = [];
  var userSet = Object.create(null);
  __pending = Object.create(null); __running = false;
  __dataSeries = Object.create(null);
  var __tails = Object.create(null);
  for (var dq = 0; dq < declaredData.length; dq++) {
    var did = String(declaredData[dq]), dcol = data[did];
    if (!Array.isArray(dcol)) continue;
    __dataSeries[did] = dcol.map(function (x) { return __num(x); });
    var tail = did.split(":").pop().toLowerCase();
    __tails[tail] = __tails[tail] === undefined ? did : null;
  }
  for (var tl in __tails) if (__tails[tl] && !__dataSeries[tl]) __dataSeries[tl] = __dataSeries[__tails[tl]];
  var __gap = Infinity; for (var g = 1; g < Math.min(n, 6); g++) if (t[g] - t[g - 1] > 0) __gap = Math.min(__gap, t[g] - t[g - 1]);
  var __daily = n > 1 ? __gap >= 72000000 : (typeof t[0] === "number" && t[0] % 86400000 === 0);
  var __sess = [];
  function __session(i) {   // filled oldest to newest, never by recursion (a script may first ask on the last bar)
    if (i < 0) return null;
    for (var q = __sess.length; q <= i; q++) {
      var s0 = __sessionOf(t[q], __daily, __gap / 60000), prev = q > 0 ? __sess[q - 1] : null;
      if (s0) {
        s0.isNew = !prev || prev.day !== s0.day;
        // (2026-12-30) the exchange's calendar, worked out once a day; a bar of a week or longer is no one day's
        var kind = __gap > 345600000 ? null : s0.isNew ? __parts.dayKind(s0.day) : prev;
        s0.halfDay = kind && kind.halfDay; s0.beforeHoliday = kind && kind.beforeHoliday; s0.afterHoliday = kind && kind.afterHoliday;
      }
      __sess[q] = s0;
    }
    return __sess[i];
  }
  __sessionAt = __session;
  var __alerts = Object.create(null);
  var bar = {
    trade: __trades.api,
    get index() { return __i; }, get count() { __liveRead = true; return __settledRun ? n + __SETTLED_AHEAD : n; },
    get open() { return o[__i]; }, get high() { return h[__i]; }, get low() { return l[__i]; }, get close() { return c[__i]; },
    get volume() { return v[__i]; }, get time() { return t[__i]; },
    // (2026-12-29) the averages the helpers know by name, on this bar: they were undefined, silently
    get hl2() { return hl2[__i]; }, get hlc3() { return hlc3[__i]; }, get ohlc4() { return ohlc4[__i]; },
    get isFirst() { return __i === 0; }, get isLast() { __liveRead = true; return !__settledRun && __i === n - 1; },
    get session() { return __session(__i); },
    input: inputs, state: __state, ta: __ta,
    label: __draw.label, shape: __draw.shape, box: __draw.box, line: __draw.line, table: __draw.table, linefill: __draw.linefill, polyline: __draw.polyline, remove: __draw.remove,
    // ⭐⭐ (coverage item 2, 2026-12-06) bar.alert(message): an alert event on THIS bar with a message built from this
    // bar's values (Pine's alert()). The alert lane fires once per closed bar that calls it, carrying the text.
    alert: function (message) {
      var m = message === undefined || message === null ? "" : String(message);
      if (!__alerts[__i]) __alerts[__i] = [];
      __alerts[__i].push(m.slice(0, 512));
      return true;
    },
    // (2026-12-27) bar.log(...values): a line beside THIS bar for the author looking inside the run. Never drawn, never
    // an alert, and nothing at all on a run that was not asked to be looked at.
    log: function () {
      if (!__LOG) return true;
      var here = __LOG.lines[__i];
      if (__LOG.kept >= __LOG_LINES || (here && here.length >= __LOG_PER_BAR)) { __LOG.dropped += 1; return true; }
      var parts = [];
      for (var a = 0; a < arguments.length; a++) parts.push(__logText(arguments[a]).slice(0, __LOG_CHARS));
      if (!here) here = __LOG.lines[__i] = [];
      here.push(parts.join(" ").slice(0, __LOG_CHARS));
      __LOG.kept += 1;
      return true;
    },
    // ⭐⭐ (2026-12-02 variety set, class 4) A COUNT BACK IS NEVER BELOW ZERO: bar.past(close, -3) read the bar three
    // AHEAD (the columns hold every bar), a look-ahead under a reply saying "3 bars ago". Refused by name.
    past: function (src, k) {
      var n = k === undefined ? 1 : k;
      if (typeof n === "number" && n < 0) __refuse("script:past-ahead", "bar.past(" + JSON.stringify(src) + ", " + n + ") counts " + (-n) + " bars AHEAD: a count is bars BACK, 0 for this bar and 1 for the bar before, never negative (no look-ahead); " + (-n) + " bars ago is bar.past(" + JSON.stringify(src) + ", " + (-n) + ")");
      if (typeof n === "number" && isFinite(n)) n = Math.floor(n);      // (2026-12-29) as a helper's length: 1.5 back was no bar at all
      __longer(n + 1);
      return __at(src, __i - n);
    },
    set: function (name, value) {
      if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error("bar.set needs a plain name");
      if (__S[name] && !userSet[name]) throw new Error("'" + name + "' is a built-in series and cannot be set");
      userSet[name] = true; if (!__S[name]) __S[name] = []; __S[name][__i] = typeof value === "boolean" ? (value ? 1 : 0) : __num(value);
      return __S[name][__i];
    },
    data: function (id) {
      if (declaredData.indexOf(id) < 0) throw new Error("bar.data('" + id + "') is not declared in the indicator's data list");
      var col = data[id]; return col ? __num(col[__i]) : null;
    },
    // (2026-12-29) one of the saved indicators this program declares in uses, on this bar (null where it has no value)
    use: function (name) {
      var a = String(name).trim(), known = false;
      for (var q = 0; q < __uses.length; q++) if (__uses[q].alias === a) known = true;
      if (!known) throw new Error("bar.use('" + a + "') is not declared in the indicator's uses list");
      var col = data[__USE_KEY + a]; return col ? __num(col[__i]) : null;
    },
    symbol: function (key, src, tf, back) {
      var k = String(key).trim().toUpperCase();
      if (__syms.indexOf(k) < 0) throw new Error("bar.symbol('" + k + "') is not declared in the indicator's symbols list");
      var f = __tfOf(tf, "bar.symbol('" + k + "')"), ago = back === undefined || back === null ? 0 : back;
      if (ago === 0) return __readAt(k, f, src);
      // ⭐⭐ (2026-12-31, multi_timeframe-029: a performance table on a 5 minute chart showed the chart's own year and 'n/a' for
      // every row of the symbol beside it) bar.symbol(sym, src, tf, k): k closed periods back, as bar.tf reads the chart's own.
      // With no tf, k of this chart's bars back.
      if (typeof ago !== "number" || Math.floor(ago) !== ago || ago < 0 || (f && ago > __READ_BACK_MAX)) {
        __refuse("script:tf-back", "bar.symbol(" + JSON.stringify(k) + ", " + JSON.stringify(src === undefined ? "close" : src) + ", " + JSON.stringify(f) + ", " + JSON.stringify(ago) + "): the count back is a whole number from 0 (the last closed period)" + (f ? " to " + __READ_BACK_MAX : ""));
      }
      if (f) return __readAt(k, f, src, ago);
      var at = __i;
      if (at - ago < 0) { __readAt(k, f, src); return null; }
      try { __i = at - ago; return __readAt(k, f, src); } finally { __i = at; }
    },
    // ⭐⭐ (2026-12-13, path 69-99 M3) bar.tf(code, src, k): k closed periods BEFORE the last one (the formula lane's
    // tf(src[k], code)), so a daily ATR on a 5 minute chart reads its 15 days at once, never 15 sessions of the chart's bars
    // ⭐⭐ (2026-12-13) bar.tfTa(code, name, src, len): a helper computed ON the higher timeframe's closed periods, Pine's
    // request.security(syminfo.tickerid, code, ta.atr(14)): bar.tfTa('D', 'atr', 14), bar.tfTa('W', 'ema', 'close', 10)
    // (2027-01-02) ...and k closed periods before the last one, after the length: bar.tfTa('W', 'ema', 'close', 20, 1), bar.tfTa('D', 'atr', 14, 1)
    tfTa: function (code, name, a, b, c) { return __READ_HELPERS[name] === "len" ? __tfTa(code, name, a, undefined, false, b) : __tfTa(code, name, a, b, false, c); },
    // ⭐⭐ (2026-12-13, set d multi_timeframe-D007 "count each week's up days") bar.intrabars(code, src): the values of the
    // LOWER timeframe's bars INSIDE this bar, oldest first: the days of this week on a weekly chart (of this month on a
    // monthly one), the day itself on a daily chart. Pine's request.security_lower_tf. The bar still forming holds the days
    // so far. [] where they are not held (and on a check run, which reads nothing).
    intrabars: function (code, src, opts) { return __intrabars(code, src, opts); },
    tf: function (code, src, k) {
      var f = __tfOf(code, "bar.tf");
      if (!f) throw new Error("bar.tf needs a timeframe from the indicator's timeframes list");
      var back = k === undefined || k === null ? 0 : k;
      if (typeof back !== "number" || Math.floor(back) !== back || back < 0 || back > __READ_BACK_MAX) {
        __refuse("script:tf-back", "bar.tf(" + JSON.stringify(f) + ", " + JSON.stringify(src === undefined ? "close" : src) + ", " + JSON.stringify(k) + "): k counts closed periods back, a whole number from 0 (the last closed one) to " + __READ_BACK_MAX);
      }
      if (src === "day" || src === "time") {
        if (f === "W" || f === "M") return __periodAt(f, src, back);
        if (f !== "D") throw new Error("bar.tf(" + JSON.stringify(f) + ", " + JSON.stringify(src) + "): a period's date is read on 'D', 'W' and 'M' only; on '" + f + "' read open, high, low, close, volume, hl2, hlc3 or ohlc4");
        return __dayAt(src, back, __daily && (n < 2 || __gap < 345600000) ? t : null);   // a daily chart: its own bars
      }
      return __readAt("", f, src, back);
    }
  };
  __parts.add(bar, __session, __daily, t);
  __lib.add(bar);
  __handSeries(bar);
  // ⭐⭐ (2026-12-21, set n N044: a planner for trades the member types in asked "is this trade on this chart" by comparing
  // another symbol's close to this bar's close, 6 of 8 builds, because a program could not read where it runs) bar.ticker:
  // the symbol of the chart, scan row or alert this run is for, upper case, as the host handed it ('IN.ticker'). '' where
  // the host names none (never null: a program may call a string's methods on it), so no typed ticker ever equals it.
  Object.defineProperty(bar, "ticker", { value: typeof IN.ticker === "string" ? IN.ticker.trim().toUpperCase() : "", enumerable: false });
  __running = true;
  __trades.reset();
  __xs = {};
  for (__i = 0; __i < n; __i++) {
    __siteStack.length = 0;
    __xn = 0;                     // (2026-12-19) each bar counts its scalar cross calls from the first (__crossPair)
    __chanceOf(__S.time[__i], __i);
    __trades.step();              // (2026-12-15) the open trade's stop and target, on this bar's own prices, before compute
    var r = __def.compute(bar);
    if (__readsPending) throw new Error("UCT-READS-PENDING: the host is computing this run's reads");
    if (r !== undefined && (r === null || typeof r !== "object")) throw new Error("compute(bar) must return an object of outputs (or nothing)");
    // (2026-12-30) an async compute drew nothing at all, and nothing said why: its answer is a promise, which no bar waits for
    if (r && !__portedAnswers() && (__i < 3 || n - __i <= 300)) __heard(r, typeOf);
    if (r && typeof r.then === "function") throw new Error("compute(bar) is async (it answered with a promise), and a bar does not wait: take out async and await. Every read here (bar.symbol, bar.tf, bar.data) already answers at once");
    // (2026-12-21) each pass walks only the outputs it fills (lines and the rest, then fills): every output went through both
    for (var k2 = 0; k2 < putEarly.length; k2++) {
      // (2026-12-22) a number, or nothing, into a column that holds just that, in its declared colour: most of what a run
      // returns. The declared colour is read by '__put' on the first such bar, which refuses one that is no colour.
      var pv = r ? r[putEarly[k2]] : undefined, pc = plain[k2];
      if (pc !== null && pc.ready && (typeof pv === "number" || pv === undefined || pv === null)) {
        pc.col[__i] = typeof pv === "number" && isFinite(pv) ? pv : null;
        if (pc.inks) pc.inks[__i] = pc.ink;
        continue;
      }
      __put(putEarly[k2], pv, false);
      if (pc !== null && !pc.ready && (pv === null || pv === undefined || typeof pv === "number")) { pc.ready = true; pc.ink = pc.inks ? pc.inks[__i] : null; }
    }
    for (var k4 = 0; k4 < putLate.length; k4++) __put(putLate[k4], r ? r[putLate[k4]] : undefined, true);
  }
  __handedEnd();
  __parts.flush();               // 'bar.rows': each table drawn once, from its newest call
  __running = false;
  // ⭐⭐ (2026-12-16, capability K027 / K028: "a cloud shifted ahead is cut off at the last bar") THE PART OF A LINE DRAWN AHEAD
  // THAT FALLS PAST THE NEWEST BAR. An output shifted N bars later puts its newest N values where the chart has no bar yet,
  // and a series holds no point there. They are drawn by the drawing layer, which places a bar index past the last bar
  // (drawingBounds.json maxFutureBars): each line as a path, and a fill between two lines as closed shapes in its own
  // colours. The columns are untouched (read here before a literal offset moves them). Where the host hands no bound, no
  // drawing may sit ahead and none is made. Ids start 'ahead:'; one the script already uses is left to the script.
  var __aheadMax = __caps && __caps.maxFutureBars > 0 ? __caps.maxFutureBars : 0;
  function __aheadOf(key) {
    var odA = __def.outputs[key]; if (!odA) return 0;
    var offA = odA.offset, dA = 0;
    if (typeof offA === "number") dA = offA;
    else if (typeof offA === "string") { var negA = offA.charAt(0) === "-", ivA = inputs[negA ? offA.slice(1) : offA]; dA = typeof ivA === "number" ? (negA ? -ivA : ivA) : 0; }
    return dA > 0 && Math.floor(dA) === dA ? Math.min(dA, __aheadMax, n - 1) : 0;
  }
  function __aheadPane(odP) { return odP.pane === undefined || odP.pane === "own" ? 1 : odP.pane === "price" ? 2 : 0; }
  function __hex2(x) { var h = x.toString(16).toUpperCase(); return h.length < 2 ? "0" + h : h; }
  function __hex8(pk) { var tb = Math.floor(pk / 16777216) % 256; return "#" + __hex2(pk % 256) + __hex2(Math.floor(pk / 256) % 256) + __hex2(Math.floor(pk / 65536) % 256) + __hex2(255 - tb); }
  function __fin(y) { return typeof y === "number" && isFinite(y); }
  if (__aheadMax > 0 && n > 1) {
    for (var ka = 0; ka < keys.length; ka++) {
      var keyA = keys[ka], tA = typeOf[keyA], odL = __def.outputs[keyA] || {}, dL = __aheadOf(keyA), paneL = __aheadPane(odL);
      if (tA !== "fill" && (dL < 1 || !paneL)) continue;
      if (tA === "line" || tA === "step" || tA === "area") {
        if (String(odL.style !== undefined ? odL.style : odL.lineStyle) === "circles") continue;
        if (tA === "step" && dL > 249) dL = 249;
        var colL = out[keyA], ptsL = [], srcL = [];
        // (2026-12-16, capability K028) a line coloured bar by bar keeps those colours past the newest bar
        var ccL = odL.barColor === true ? out[keyA + "__color"] : null;
        // from the value drawn ON the newest bar (computed dL bars ago) to the newest value, dL bars ahead
        for (var jL = n - 1 - dL; jL <= n - 1; jL++) {
          var yL = jL < 0 ? null : colL[jL];
          if (!__fin(yL)) { ptsL = []; srcL = []; continue; }
          if (tA === "step" && ptsL.length) { ptsL.push({ x: jL + dL, y: ptsL[ptsL.length - 1].y }); srcL.push(jL); }
          ptsL.push({ x: jL + dL, y: yL }); srcL.push(jL);
        }
        if (ptsL.length >= 2) {
          var lsL = String(odL.style !== undefined ? odL.style : odL.lineStyle);
          var baseL = odL.color !== undefined ? __colour(odL.color, "outputs." + keyA + ".color") || undefined : undefined;
          // one path per run of one colour: a stretch into a bar is that bar's colour, as the line's own is on the chart
          var runL = 0, fromL = 0;
          for (var sL = 1; sL < ptsL.length && runL < 60; sL++) {
            var cL = ccL ? ccL[srcL[sL]] : null;
            if (sL + 1 < ptsL.length && (!ccL || ccL[srcL[sL + 1]] === cL)) continue;
            var idL = "ahead:" + keyA + (runL ? ":c" + runL : "");
            if (__caps.maxDrawings > 0 && !__objs.has(idL)) {
              __oadd(idL, { kind: "polyline", born: n - 1, at: -1, props: __drop({ points: ptsL.slice(fromL, sL + 1),
                line_color: typeof cL === "number" ? __hex8(cL) : baseL,
                line_width: typeof odL.width === "number" ? odL.width : 2, line_style: __LINE_STYLES.indexOf(lsL) > 0 ? lsL : undefined,
                force_overlay: paneL === 2 ? true : undefined, own_pane: __ownPane(odL.pane) }) });
            }
            runL++; fromL = sL;
          }
        }
      } else if (tA === "fill") {
        // the band rides its FIRST edge's shift (both edges and the colour: scriptDrawings.js, the chart's hosted fill)
        var btw = odL.between || [], dF = __aheadOf(btw[0]);
        var eA = out[keyA], eB = out[keyA + "__with"] || out[btw[1]], eC = out[keyA + "__color"];
        if (dF < 1 || !eA || !eB || !eC) continue;
        var runs = 0, sF = -1;
        // one closed shape per run of bars painted alike; a bar's colour paints from it to the next bar, as the band's does
        for (var jF = Math.max(0, n - 1 - dF); jF <= n - 1 && runs < 60; jF++) {
          var okF = __fin(eA[jF]) && __fin(eB[jF]) && eC[jF] !== null && eC[jF] !== undefined;
          if (okF && sF < 0) sF = jF;
          var endsF = sF >= 0 && (!okF || jF === n - 1 || eC[jF + 1] !== eC[sF] || !__fin(eA[jF + 1]) || !__fin(eB[jF + 1]));
          if (!endsF) continue;
          // the run sF..jF, reaching the next bar's edges where that bar has them (so runs of two colours meet)
          var toF = okF && jF < n - 1 && __fin(eA[jF + 1]) && __fin(eB[jF + 1]) ? jF + 1 : okF ? jF : jF - 1;
          if (toF > sF && __caps.maxDrawings > 0 && !__objs.has("ahead:" + keyA + ":" + runs)) {
            var ptsF = [];
            for (var uF = sF; uF <= toF; uF++) ptsF.push({ x: uF + dF, y: eA[uF] });
            for (var vF = toF; vF >= sF; vF--) ptsF.push({ x: vF + dF, y: eB[vF] });
            __oadd("ahead:" + keyA + ":" + runs, { kind: "polyline", born: n - 1, at: -1, props: __drop({ points: ptsF,
              closed: true, fill_color: __hex8(eC[sF]), line_color: "#00000000", line_width: 1,
              force_overlay: __aheadPane(__def.outputs[btw[0]] || {}) === 2 ? true : undefined,
                own_pane: __ownPane((__def.outputs[btw[0]] || {}).pane) }) });
            runs++;
          }
          sF = -1;
        }
      }
    }
  }
  // (2026-12-13, M3) a POSITIVE literal offset is the tree's x[N]: each of the output's columns moves N bars later
  for (var ko = 0; ko < keys.length; ko++) {
    var off = (__def.outputs[keys[ko]] || {}).offset;
    if (typeof off !== "number" || off <= 0 || typeOf[keys[ko]] === "hline") continue;
    for (var cname in out) {
      if (cname !== keys[ko] && cname.indexOf(keys[ko] + "__") !== 0) continue;
      var src0 = out[cname], moved = new Array(n);
      for (var q0 = 0; q0 < n; q0++) moved[q0] = q0 - off >= 0 ? src0[q0 - off] : null;
      out[cname] = moved;
    }
  }
  // (2026-12-16, K027) A FILL RIDES ITS FIRST EDGE: where that line's column moved N bars later, the band's own edge and the
  // colour computed with it move too (an Ichimoku cloud's green and red ran 25 bars out of step with its spans)
  for (var kf = 0; kf < keys.length; kf++) {
    if (typeOf[keys[kf]] !== "fill") continue;
    var offF = (__def.outputs[(__def.outputs[keys[kf]].between || [])[0]] || {}).offset;
    if (typeof offF !== "number" || offF <= 0) continue;
    var parts = [keys[kf], keys[kf] + "__color"];
    for (var pf = 0; pf < parts.length; pf++) {
      var srcF = out[parts[pf]]; if (!srcF) continue;
      var movedF = new Array(n);
      for (var qf = 0; qf < n; qf++) movedF[qf] = qf - offF >= 0 ? srcF[qf - offF] : null;
      out[parts[pf]] = movedF;
    }
  }
  for (var pn in __pending) if (!__S[pn] && !(__dataSeries && __dataSeries[pn])) throw new Error("unknown series '" + pn + "': use open, high, low, close, volume, hl2, hlc3, ohlc4, or a name set with bar.set");
  // one output's value on this bar into its columns; fills second ('late'), as their edges are this bar's outputs
  function __put(key, val, late) {
    var od = __def.outputs[key] || {}, t = typeOf[key], who = whoOf[key];
    if (t === "hline" || (t === "fill") !== late) return;
    if (t === "candles") {
      var cs = val && typeof val === "object" ? val : null;
      var co = cs ? __num(cs.open) : null, ch = cs ? __num(cs.high) : null, cl = cs ? __num(cs.low) : null, cc = cs ? __num(cs.close) : null;
      if (val !== null && val !== undefined && !cs) __refuse("script:output", who + " is candles: return { open, high, low, close } (and color, if you like), or null");
      out[key][__i] = cc; out[key + "__open"][__i] = co; out[key + "__high"][__i] = ch; out[key + "__low"][__i] = cl;
      var given = cs ? __colour(cs.color, who + ".color") : null;
      out[key + "__color"][__i] = co === null || cc === null ? null
        : __pack(given || (cc >= co ? (__colour(od.colorUp, who) || "#26A69A") : (__colour(od.colorDown, who) || "#EF5350")));
      // ⭐⭐ (2027-01-01, a chart asked for in ink, its up days hollow: "the chart can't draw an outline-only body") the body of a
      // hollow candle is left open, its outline and wick in the candle's colour: an up one, or the ones the program says
      if (out[key + "__body"]) out[key + "__body"][__i] = (cs && typeof cs.hollow === "boolean" ? cs.hollow : cc >= co) ? null : out[key + "__color"][__i];
      else if (cs && cs.hollow === true) __refuse("script:output", who + ": declare hollow: true on the output to draw hollow candles");
      return;
    }
    if (t === "background" || t === "fill" || t === "barcolor") {
      // a colour, null / false (nothing on this bar), or undefined / true (the declared colour)
      // ⭐ (2026-12-12) EXCEPT A BACKGROUND: one the script leaves unset on a bar (the key absent, or undefined) shades nothing
      // there. A session shade returned only on the bars it covers ('{ lunch: inLunch || undefined }', '{}' outside) painted
      // every other bar with its colour too. 'true' or a colour still shades
      var unset = val === undefined && t === "background";
      // ⭐ (2026-12-19, gap census OUT-27) { color } is that colour (Deepvue's per-bar fill result, and an easy slip here)
      if (val !== null && typeof val === "object" && !Array.isArray(val) && Object.prototype.hasOwnProperty.call(val, "color")) val = val.color === undefined ? null : val.color;
      var paint = unset ? null : val === undefined || val === true ? __colour(od.color, who + ".color") : val === null || val === false ? null : __colour(val, who);
      // ⭐ (2026-12-13, set d style_heavy-D006 "hide the chart's candles") a CLEAR bar colour ('#RRGGBB00') hides the candle: here
      // null is "no colour", so a clear one is never the chart's 'na' (transparent black, which keeps the candle's own)
      if (t === "barcolor" && paint !== null && paint.length === 9 && paint.slice(7) === "00") paint = "#FFFFFF00";
      if (t === "background" || t === "barcolor") { out[key][__i] = __pack(paint); return; }
      var a = od.between[0], b = od.between[1];
      out[key][__i] = __BUILTIN.indexOf(a) >= 0 ? __num(__S[a][__i]) : out[a][__i];
      if (out[key + "__with"]) out[key + "__with"][__i] = __num(__S[b][__i]);
      out[key + "__color"][__i] = __pack(paint);
      return;
    }
    if (atOf[key] === true) {
      // a marker at a value: the price it sits at on the bars it marks (a number), else no marker on this bar
      if (val === true) __refuse("script:output", who + " is a marker at a value (position: 'value'): return the price it sits at (a number) on the bars it marks, null elsewhere");
      // ⭐⭐ (2026-12-14, set d picture-D005) { value, color } was read as no number and DROPPED: the dots never drew and
      // nothing refused, so no check or repair could see it. Refused by name: a marker's colour is its declared one.
      if (val !== null && typeof val === "object" && od.barColor !== true) __refuse("script:output", who + " is a marker at a value: return the price it sits at (a number), or declare barColor: true and return { value: price, color }");
      var colour = null;
      if (val !== null && typeof val === "object") { colour = __colour(val.color, who + ".color"); val = val.value; }
      var at = typeof val === "boolean" ? null : __num(val);
      if (od.barColor === true) out[key + "__color"][__i] = at === null ? null : __pack(colour || __colour(od.color, who + ".color"));
      out[key][__i] = at === null ? null : 1;
      out[key + "__at"][__i] = at;
      return;
    }
    if (val !== null && typeof val === "object") {
      if (od.barColor !== true) __refuse("script:output", who + " returned an object; return a number (true / false for a marker), or declare barColor: true on a line, step, histogram or marker and return { value, color }");
      out[key][__i] = typeof val.value === "boolean" ? (val.value ? 1 : 0) : __num(val.value);
      out[key + "__color"][__i] = __pack(__colour(val.color, who + ".color") || __colour(od.color, who + ".color"));
      return;
    }
    // ⭐⭐ (2026-12-14, set d stats_table-D005) a marker returning a colour string ('#26a69a') was read as no mark: it never
    // fired and nothing refused, so the repair did not know why. Refused by name, as a value marker's object is.
    if (t === "marker" && typeof val === "string") __refuse("script:output", who + " is a marker: return true on the bars it marks (false or null elsewhere), not a string; for a colour on each bar declare barColor: true and return { value: true, color }");
    out[key][__i] = typeof val === "boolean" ? (val ? 1 : 0) : __num(val);
    if (t === "arrow") {
      // an up arrow where the value is above 0, a down arrow where below; 0 and na draw none (Pine's plotarrow)
      var av = out[key][__i];
      out[key + "__up"][__i] = av !== null && av > 0 ? av : null;
      out[key + "__down"][__i] = av !== null && av < 0 ? -av : null;
    }
    if (od.barColor === true) out[key + "__color"][__i] = __pack(__colour(od.color, who + ".color"));
  }
  if (__refused) throw new Error("UCT-REFUSED[" + __refused.guard + "] " + __refused.message);
  var meta = { name: String(__def.name || "Indicator"), pane: __def.pane === "price" ? "price" : "own", outputs: {}, inputs: decl, data: declaredData,
    symbols: __syms, timeframes: __tfs };
  if (__uses.length) meta.uses = __uses;   // the saved indicators it declares, for the host to copy and supply
  if (__parts.gapBlank()) meta.gapBlank = true;   // bar.earnings().gap was read where it has no value
  if (__reach > 0) meta.reach = Math.floor(__reach);   // a window longer than the chart: how many bars it takes
  if (__dvRead.length) meta.breadth = __dvRead;   // the breadth this run read, for the note on the indicator
  if (__liveRead) meta.live = true;   // it read bar.isLast or bar.count: where the chart ends
  if (!__portedAnswers()) {
    var wrong = __misnamed();
    if (__said.stray.length || __said.text.length || wrong.length) meta.said = { stray: __said.stray, text: __said.text, misnamed: wrong };
  }
  // ⭐⭐ (2026-12-20, headline HL1220 relative_strength-D005, long_conversation-D001, lane_specific-D004: a 0-100 reading
  // auto-scaled to 40-60, or ran to 120) 'scale: { min, max }' frames the indicator's own pane to that range, as the chart's
  // own RSI is ('placement.scale'): it widens for a value outside it, never clips. Refused by name on the price pane.
  if (__def.scale !== undefined && __def.scale !== null) {
    var sc = __def.scale, smin = sc && Number(sc.min), smax = sc && Number(sc.max);
    if (typeof sc !== "object" || !isFinite(smin) || !isFinite(smax) || !(smax > smin)) __refuse("script:output", "scale is { min, max } with two numbers, max above min (scale: { min: 0, max: 100 })");
    else if (meta.pane === "price") __refuse("script:output", "scale frames the indicator's own pane; an indicator on the price pane uses the candles' scale");
    else meta.scale = { min: smin, max: smax };
  }
  for (var k3 = 0; k3 < keys.length; k3++) {
    var od = __def.outputs[keys[k3]] || {}, t3 = typeOf[keys[k3]];
    var m3 = { type: t3, label: od.label === undefined ? keys[k3] : String(od.label), color: od.color === undefined ? null : (__cssHex(String(od.color).trim()) || String(od.color)), position: od.position === undefined ? null : String(od.position), text: od.text === undefined ? null : String(od.text) };
    // ⭐⭐ (gap #2) what the stored definition needs to draw it ('jsLane/scriptPlots.js'), present only where it applies
    if (od.barColor === true) m3.barColor = true;
    // (2026-12-12, plan V1) the pane this output draws in, where it names one (else the indicator's)
    if (__PANES.indexOf(od.pane) >= 0) m3.pane = od.pane;
    // (2026-12-04, capability matrix B0060) a marker's own shape: one of the four the chart draws
    if (t3 === "marker" && __SHAPES.indexOf(String(od.shape)) >= 0) m3.shape = String(od.shape);
    // (2026-12-09, visual step 13) Pine's plotchar: a marker that draws a character (24 at most)
    if (t3 === "marker" && typeof od.char === "string" && od.char) m3.char = od.char.slice(0, 24);
    // (2026-12-13, M3) a marker's size, and an output drawn shifted (a negative or setting offset; a positive one moved the column)
    if (t3 === "marker" && od.size !== undefined) m3.size = __markerSize(od.size);
    // ⭐ (2026-12-22) a ported Deepvue program's size in pixels, set only by the deepvue facade above
    if (t3 === "marker" && __def === __dvMade && typeof od.__dvPx === "number" && isFinite(od.__dvPx) && od.__dvPx > 0) m3.px = od.__dvPx;
    var off3 = od.offset === undefined || od.offset === 0 ? null : __offsetOf(od.offset, decl);
    if (off3 !== null && (typeof off3 === "string" || off3 < 0)) m3.offset = off3;
    // (2026-12-07, visual plan step 3) a line's own dash style and a line or histogram's own width, as the chart draws them
    var ls3 = od.style !== undefined ? od.style : od.lineStyle;
    // ⭐ (2026-12-19, gap census OUT-02) a dash PATTERN [on, off] (Deepvue's, the canvas's) is the nearest style the chart
    // draws: dots for a short dash (2 px or less), else dashes. It was ignored and the line drawn solid
    if (ls3 === undefined && Array.isArray(od.dash) && od.dash.length >= 2 && typeof od.dash[0] === "number" && od.dash[0] > 0) ls3 = od.dash[0] <= 2 ? "dotted" : "dashed";
    // (a level with no style keeps the chart's own dashed guide; a line with none stays solid)
    if (__LINE_STYLES.indexOf(String(ls3)) > (t3 === "hline" ? -1 : 0) && (t3 === "line" || t3 === "step" || t3 === "hline")) m3.lineStyle = String(ls3);
    // (2026-12-13) Pine's plot.style_circles: a line drawn as a dot on each bar (a SAR, a trailing stop), never joined
    if (t3 === "line" && String(ls3) === "circles") m3.lineStyle = "circles";
    if ((t3 === "line" || t3 === "histogram" || t3 === "step" || t3 === "area") && typeof od.width === "number" && od.width >= 1 && od.width <= 10) m3.width = Math.round(od.width);
    // (2026-12-31, style_heavy-009) a width or a dash style that names a setting follows it ('$key', the definition's own reference)
    if (t3 === "line" || t3 === "histogram" || t3 === "step" || t3 === "area") {
      if (__lookInput(od.width, decl, "width")) m3.width = "$" + od.width;
      if ((t3 === "line" || t3 === "step") && __lookInput(ls3, decl, "style")) m3.lineStyle = "$" + ls3;
    }
    // (2026-12-14, set d picture-D005) a histogram's own base: its bars grow from this value (50 for one centred on 50)
    if (t3 === "histogram" && typeof od.base === "number" && isFinite(od.base)) m3.base = od.base;
    // ⭐⭐ (2026-12-19, plan T3: Deepvue's per-line price tag) the output's current value as a tag on the price axis, on
    // (true) or off (false); unsaid, the chart's own rule. Deepvue's name for it, showPriceAxisLabel, is read the same
    var ax3 = typeof od.axisLabel === "boolean" ? od.axisLabel : (typeof od.showPriceAxisLabel === "boolean" ? od.showPriceAxisLabel : null);
    if (ax3 !== null && (t3 === "line" || t3 === "histogram" || t3 === "step" || t3 === "area")) m3.axisLabel = ax3;
    if (typeof od.showWhen === "string") m3.showWhen = od.showWhen;
    // (2026-12-16) how its number is shown in the legend: decimals (a count is 0), or as a volume (1.2M) or a percent
    if (typeof od.decimals === "number" && Math.floor(od.decimals) === od.decimals && od.decimals >= 0 && od.decimals <= 8) m3.decimals = od.decimals;
    if (od.format === "volume" || od.format === "percent") m3.format = od.format;
    // (2026-12-21, N535) a percent that is a RESULT (a trade's return, a change): a marker's text from it carries its sign
    else if (od.format === "signedPercent") { m3.format = "percent"; m3.signed = true; }
    // ⭐ (2026-12-20, headline HL1220 breadth-D003: a count axis printed "20000.00") a line, step or histogram in a pane of
    // its own whose every value is a whole number (a count, a streak, a stage) is shown without decimals, unless it says
    else if (od.decimals === undefined && (t3 === "line" || t3 === "histogram" || t3 === "step")
        && (od.pane === undefined ? meta.pane === "own" : String(od.pane).indexOf("own") === 0) && __wholeColumn(out[keys[k3]])) m3.decimals = 0;
    // (2026-12-17) a value the member READS in the legend and the chart does not draw: a rate, a count, a state's number
    if (t3 === "value" && (od.legend === true || od.header === true)) m3.legend = true;
    // (2027-01-01) a drawn output whose number is not one to read (a stacked column's running top) keeps out of the legend
    if (od.logScale === true) m3.logScale = true;
    if (od.ownScale) m3.ownScale = od.ownScale;
    if (od.hollow === true) m3.hollow = true;
    if (od.legend === false && (t3 === "line" || t3 === "step" || t3 === "histogram" || t3 === "area")) m3.legend = false;
    // ⭐⭐ (2026-12-30, "as a number in the chart header": the reply said it was there, and it was in the legend) the output's
    // latest value goes in the chart's header bar when the indicator is saved (conversationSave.headerPlots)
    if (od.header === true && (t3 === "value" || t3 === "line" || t3 === "histogram" || t3 === "step" || t3 === "area")) m3.header = true;
    // ⭐⭐ (2026-12-19, dev asks M035, M037: "the legend shows the stage as a number instead of its name") the NAMES of its
    // values (names: { 1: "Accumulation", 2: "Advance" }): the legend prints the name for that value, the column keeps the
    // number. At most 300 (a slot for every 5 minutes of a day), whole-number keys, a name of 1 to 24 characters; one that is not all of that is ignored whole
    // (never a refusal). Equal to "scriptDrawings.js::outputNames" (held equal by jsLaneValueNames.test.js).
    if ((t3 === "line" || t3 === "step" || (t3 === "value" && od.legend === true)) && od.names !== null && typeof od.names === "object" && !Array.isArray(od.names)) {
      var nk3 = Object.keys(od.names), nm3 = {}, nok3 = nk3.length >= 1 && nk3.length <= 300;
      for (var n3 = 0; nok3 && n3 < nk3.length; n3++) {
        var nv3 = od.names[nk3[n3]], nt3 = typeof nv3 === "string" ? nv3.trim() : "";
        if (!/^-?\d{1,9}$/.test(nk3[n3]) || nt3.length < 1 || nt3.length > 24) nok3 = false;
        else nm3[String(parseInt(nk3[n3], 10))] = nt3;
      }
      if (nok3) m3.names = nm3;
    }
    if (t3 === "fill") m3.between = [String(od.between[0]), String(od.between[1])];
    if (t3 === "hline") m3.price = od.price;
    if (t3 === "arrow") {
      // (visual step 14) Pine's plotarrow: colorup / colordown, and each arrow's length in px between minheight and maxheight
      var mn = typeof od.minHeight === "number" && od.minHeight >= 1 && od.minHeight <= 400 ? Math.round(od.minHeight) : 5;
      var mx = typeof od.maxHeight === "number" && od.maxHeight >= 1 && od.maxHeight <= 400 ? Math.round(od.maxHeight) : 100;
      m3.minHeight = Math.min(mn, mx); m3.maxHeight = Math.max(mn, mx);
      if (od.colorUp !== undefined) m3.colorUp = __colour(od.colorUp, "outputs." + keys[k3] + ".colorUp");
      if (od.colorDown !== undefined) m3.colorDown = __colour(od.colorDown, "outputs." + keys[k3] + ".colorDown");
    }
    if (od.color !== undefined && (od.barColor === true || t3 === "fill" || t3 === "background" || t3 === "barcolor")) m3.color = __colour(od.color, "outputs." + keys[k3] + ".color");
    meta.outputs[keys[k3]] = m3;
  }
  // ⭐⭐ (gap #2) the drawings alive after the last bar, in creation order, each with the bar it was born on and the bar
  // that last wrote it ('at': the host marks one written on a bar still forming)
  var drawings = [];
  __objs.forEach(function (o, id) {
    var d = { id: id, kind: o.kind, born: o.born, at: o.at, props: o.props };
    if (o.cells) d.cells = o.cells;
    drawings.push(d);
  });
  // (2026-12-22) how many of each kind the chart does not hold because newer ones took their place: {} when none
  var dropped = {};
  for (var kd in __dropped) if (__dropped[kd] > 0) dropped[kd] = __dropped[kd];
  // (2026-12-27) the look inside: the lines bar.log wrote, by bar, and the series the program named with bar.set
  if (__LOG) {
    var named = {};
    for (var un in userSet) { var us = []; for (var ui = 0; ui < n; ui++) us.push(__num(__S[un][ui])); named[un] = us; }
    return JSON.stringify({ meta: meta, columns: out, inspect: { logs: __LOG.lines, logsDropped: __LOG.dropped, named: named }, drawings: drawings, dropped: dropped, alerts: __alerts });
  }
  return JSON.stringify({ meta: meta, columns: out, drawings: drawings, dropped: dropped, alerts: __alerts });
}
`
