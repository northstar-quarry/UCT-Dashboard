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
function __declList(v, what) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every(function (x) { return typeof x === "string" && x.trim(); })) throw new Error("indicator()'s " + what + " must be a list of names");
  var out = [];
  for (var q = 0; q < v.length; q++) { var u = v[q].trim().toUpperCase(); if (out.indexOf(u) < 0) out.push(u); }
  return out;
}
var __syms = [], __tfs = [];
function indicator(def) {
  if (__def) throw new Error("indicator() was called twice");
  if (!def || typeof def !== "object") throw new Error("indicator() takes one object");
  if (typeof def.compute !== "function") throw new Error("indicator() needs a compute(bar) function");
  if (!def.outputs || typeof def.outputs !== "object") throw new Error("indicator() needs outputs");
  __syms = __declList(def.symbols, "symbols"); __tfs = __declList(def.timeframes, "timeframes");
  __def = def;
}
var __S = Object.create(null);      // series name -> array of values (the chart's own, and the member's from bar.set)
var __memo = Object.create(null);   // recursive helper memo: key -> {i, v, ...}
var __i = 0;
var __n = 0;
function __num(v) { return typeof v === "number" && isFinite(v) ? v : null; }
function __src(src) {
  if (typeof src === "number") return null;
  var a = __S[src];
  if (!a) throw new Error("unknown series '" + src + "': use open, high, low, close, volume, hl2, hlc3, ohlc4, or a name set with bar.set before this line");
  return a;
}
function __at(src, j) {
  if (typeof src === "number") return __num(src);
  var a = __src(src);
  return j >= 0 && j < a.length ? __num(a[j]) : null;
}
function __window(src, len, j) {
  len = Math.floor(len);
  if (!(len >= 1)) throw new Error("a length must be a whole number of at least 1");
  if (j - len + 1 < 0) return null;
  var out = new Array(len);
  for (var k = 0; k < len; k++) { var v = __at(src, j - len + 1 + k); if (v === null) return null; out[k] = v; }
  return out;
}
function __sma(src, len, j) { var w = __window(src, len, j); if (!w) return null; var s = 0; for (var k = 0; k < w.length; k++) s += w[k]; return s / w.length; }
// a recursive average, caught up over every bar to j: alpha * x + (1 - alpha) * prev, seeded by the first full sma
function __recursive(kind, src, len, alpha, j) {
  var key = kind + "|" + src + "|" + len;
  var m = __memo[key];
  if (!m) { m = __memo[key] = { i: -1, v: null, vals: [] }; }
  while (m.i < j) {
    var t = m.i + 1;
    var x = __at(src, t);
    var v;
    if (m.v === null) v = __sma(src, len, t);
    else v = x === null ? null : alpha * x + (1 - alpha) * m.v;
    m.v = v; m.vals[t] = v; m.i = t;
  }
  return __num(m.vals[j]);
}
var __ta = {
  sma: function (src, len) { return __sma(src, len, __i); },
  ema: function (src, len) { return __recursive("ema", src, len, 2 / (len + 1), __i); },
  rma: function (src, len) { return __recursive("rma", src, len, 1 / len, __i); },
  wma: function (src, len) { var w = __window(src, len, __i); if (!w) return null; var s = 0, d = 0; for (var k = 0; k < w.length; k++) { s += w[k] * (k + 1); d += k + 1; } return s / d; },
  sum: function (src, len) { var w = __window(src, len, __i); if (!w) return null; var s = 0; for (var k = 0; k < w.length; k++) s += w[k]; return s; },
  highest: function (src, len) { var w = __window(src, len, __i); return w ? Math.max.apply(null, w) : null; },
  lowest: function (src, len) { var w = __window(src, len, __i); return w ? Math.min.apply(null, w) : null; },
  stdev: function (src, len) { var w = __window(src, len, __i); if (!w) return null; var m = 0; for (var k = 0; k < w.length; k++) m += w[k]; m /= w.length; var s = 0; for (var k2 = 0; k2 < w.length; k2++) s += (w[k2] - m) * (w[k2] - m); return Math.sqrt(s / w.length); },
  change: function (src, k) { k = k === undefined ? 1 : k; var a = __at(src, __i), b = __at(src, __i - k); return a === null || b === null ? null : a - b; },
  rsi: function (src, len) {
    __series("__up|" + src, function (j) { var a = __at(src, j), b = __at(src, j - 1); return a === null || b === null ? null : Math.max(a - b, 0); });
    __series("__dn|" + src, function (j) { var a = __at(src, j), b = __at(src, j - 1); return a === null || b === null ? null : Math.max(b - a, 0); });
    var u = __recursive("rma", "__up|" + src, len, 1 / len, __i), d = __recursive("rma", "__dn|" + src, len, 1 / len, __i);
    if (u === null || d === null) return null;
    return d === 0 ? (u === 0 ? 50 : 100) : 100 - 100 / (1 + u / d);
  },
  tr: function () { var h = __at("high", __i), l = __at("low", __i), pc = __at("close", __i - 1); if (h === null || l === null) return null; return pc === null ? h - l : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); },
  atr: function (len) { __series("__tr", function (j) { var h = __at("high", j), l = __at("low", j), pc = __at("close", j - 1); if (h === null || l === null) return null; return pc === null ? h - l : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); }); return __recursive("rma", "__tr", len, 1 / len, __i); },
  crossover: function (a, b) { var a0 = __at(a, __i), b0 = __at(b, __i), a1 = __at(a, __i - 1), b1 = __at(b, __i - 1); return a0 !== null && b0 !== null && a1 !== null && b1 !== null && a0 > b0 && a1 <= b1; },
  crossunder: function (a, b) { var a0 = __at(a, __i), b0 = __at(b, __i), a1 = __at(a, __i - 1), b1 = __at(b, __i - 1); return a0 !== null && b0 !== null && a1 !== null && b1 !== null && a0 < b0 && a1 >= b1; },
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
    var hh = __window("high", len, __i), ll = __window("low", len, __i), c0 = __at("close", __i);
    if (!hh || !ll || c0 === null) return null; var hi = Math.max.apply(null, hh), lo = Math.min.apply(null, ll);
    return hi === lo ? null : 100 * (c0 - lo) / (hi - lo);
  },
  wpr: function (len) {
    var hh = __window("high", len, __i), ll = __window("low", len, __i), c0 = __at("close", __i);
    if (!hh || !ll || c0 === null) return null; var hi = Math.max.apply(null, hh), lo = Math.min.apply(null, ll);
    return hi === lo ? null : -100 * (hi - c0) / (hi - lo);
  },
  cci: function (len) {
    __series("__hlc3", function (j) { return __at("hlc3", j); });
    var w = __window("hlc3", len, __i); if (!w) return null; var m = 0; for (var k = 0; k < w.length; k++) m += w[k]; m /= w.length;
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
  barssince: function (name) { var a = __src(name); for (var j = __i; j >= 0; j--) { if (a[j]) return __i - j; } return null; }
};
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
function __sessionOf(ms, daily) {
  if (typeof ms !== "number" || !isFinite(ms)) return null;
  var d = new Date(daily ? ms : ms + (__usDst(ms) ? -4 : -5) * 3600000);
  var minute = daily ? null : d.getUTCHours() * 60 + d.getUTCMinutes(), wd = d.getUTCDay();
  return { day: d.getUTCFullYear() + "-" + __pad2(d.getUTCMonth() + 1) + "-" + __pad2(d.getUTCDate()), minute: minute,
           weekday: wd, regular: daily ? true : (wd >= 1 && wd <= 5 && minute >= 570 && minute < 960) };
}
// ⭐⭐ (2026-11-30, gap #1) one read's column, asked of the host once and kept: "<SYMBOL>|<TF>|<field>"
var __readCols = Object.create(null);
var __readsSupplied = null;   // {symbols, timeframes} the host supplies this run, or null (a check run: every read is null)
function __readCol(sym, tf, field) {
  var key = sym + "|" + tf + "|" + field;
  if (key in __readCols) return __readCols[key];
  var r = JSON.parse(__hostRead(key));
  if (!r || !Array.isArray(r.v)) throw new Error("UCT-READ-REFUSED: " + (sym || "the chart") + (tf ? " at " + tf : "") + " was not computed");
  __readCols[key] = r.v;
  return r.v;
}
var __READ_FIELDS = ["open", "high", "low", "close", "volume"];
function __readAt(sym, tf, src) {
  if (__readsSupplied === null) return null;
  src = src === undefined ? "close" : src;
  if (__READ_FIELDS.indexOf(src) >= 0) return __num(__readCol(sym, tf, src)[__i]);
  if (src !== "hl2" && src !== "hlc3" && src !== "ohlc4") throw new Error("bar.symbol / bar.tf read open, high, low, close, volume, hl2, hlc3 or ohlc4, not '" + src + "'");
  var hi = __num(__readCol(sym, tf, "high")[__i]), lo = __num(__readCol(sym, tf, "low")[__i]), cl = __num(__readCol(sym, tf, "close")[__i]);
  if (hi === null || lo === null || cl === null) return null;
  if (src === "hl2") return (hi + lo) / 2;
  if (src === "hlc3") return (hi + lo + cl) / 3;
  var op = __num(__readCol(sym, tf, "open")[__i]);
  return op === null ? null : (op + hi + lo + cl) / 4;
}
function __tfOf(tf, who) {
  if (tf === undefined || tf === null || tf === "") return "";
  var f = String(tf).trim().toUpperCase();
  if (__tfs.indexOf(f) < 0) throw new Error(who + " reads the timeframe '" + f + "', which is not declared in the indicator's timeframes list");
  return f;
}
var __state = Object.create(null);
function __run(IN) {
  if (!__def) throw new Error("the script never called indicator({...})");
  // ⛔ the declaration in the source is what the host supplied (the stored document's), or the run stops by name
  __readsSupplied = IN.reads && __hostRead ? IN.reads : null;
  if (__readsSupplied) {
    var miss = __syms.filter(function (x) { return (__readsSupplied.symbols || []).indexOf(x) < 0; })
      .concat(__tfs.filter(function (x) { return (__readsSupplied.timeframes || []).indexOf(x) < 0; }));
    if (miss.length) throw new Error("UCT-READS-UNDECLARED: the script declares " + miss.join(", ") + ", which this indicator was not saved with");
  }
  var bars = IN.bars, n = bars.length; __n = n;
  var o = [], h = [], l = [], c = [], v = [], t = [], hl2 = [], hlc3 = [], ohlc4 = [];
  for (var j = 0; j < n; j++) { var b = bars[j]; o[j] = b[0]; h[j] = b[1]; l[j] = b[2]; c[j] = b[3]; v[j] = b[4]; t[j] = b[5]; hl2[j] = (b[1] + b[2]) / 2; hlc3[j] = (b[1] + b[2] + b[3]) / 3; ohlc4[j] = (b[0] + b[1] + b[2] + b[3]) / 4; }
  __S.open = o; __S.high = h; __S.low = l; __S.close = c; __S.volume = v; __S.time = t; __S.hl2 = hl2; __S.hlc3 = hlc3; __S.ohlc4 = ohlc4;
  var keys = Object.keys(__def.outputs);
  var out = {}; for (var k = 0; k < keys.length; k++) out[keys[k]] = new Array(n);
  var inputs = Object.create(null);
  var decl = __def.inputs || {};
  for (var name in decl) inputs[name] = Object.prototype.hasOwnProperty.call(IN.inputs || {}, name) ? IN.inputs[name] : decl[name].default;
  var data = IN.data || {};
  var declaredData = Array.isArray(__def.data) ? __def.data : [];
  var userSet = Object.create(null);
  var __gap = Infinity; for (var g = 1; g < Math.min(n, 6); g++) if (t[g] - t[g - 1] > 0) __gap = Math.min(__gap, t[g] - t[g - 1]);
  var __daily = n > 1 ? __gap >= 72000000 : (typeof t[0] === "number" && t[0] % 86400000 === 0);
  var __sess = [];
  function __session(i) {   // filled oldest to newest, never by recursion (a script may first ask on the last bar)
    if (i < 0) return null;
    for (var q = __sess.length; q <= i; q++) {
      var s0 = __sessionOf(t[q], __daily), prev = q > 0 ? __sess[q - 1] : null;
      if (s0) s0.isNew = !prev || prev.day !== s0.day;
      __sess[q] = s0;
    }
    return __sess[i];
  }
  var bar = {
    get index() { return __i; }, get count() { return n; },
    get open() { return o[__i]; }, get high() { return h[__i]; }, get low() { return l[__i]; }, get close() { return c[__i]; },
    get volume() { return v[__i]; }, get time() { return t[__i]; },
    get isFirst() { return __i === 0; }, get isLast() { return __i === n - 1; },
    get session() { return __session(__i); },
    input: inputs, state: __state, ta: __ta,
    past: function (src, k) { return __at(src, __i - (k === undefined ? 1 : k)); },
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
    symbol: function (key, src, tf) {
      var k = String(key).trim().toUpperCase();
      if (__syms.indexOf(k) < 0) throw new Error("bar.symbol('" + k + "') is not declared in the indicator's symbols list");
      return __readAt(k, __tfOf(tf, "bar.symbol('" + k + "')"), src);
    },
    tf: function (code, src) {
      var f = __tfOf(code, "bar.tf");
      if (!f) throw new Error("bar.tf needs a timeframe from the indicator's timeframes list");
      return __readAt("", f, src);
    }
  };
  for (__i = 0; __i < n; __i++) {
    var r = __def.compute(bar);
    if (r !== undefined && (r === null || typeof r !== "object")) throw new Error("compute(bar) must return an object of outputs (or nothing)");
    for (var k2 = 0; k2 < keys.length; k2++) {
      var val = r ? r[keys[k2]] : undefined;
      out[keys[k2]][__i] = typeof val === "boolean" ? (val ? 1 : 0) : __num(val);
    }
  }
  var meta = { name: String(__def.name || "Indicator"), pane: __def.pane === "price" ? "price" : "own", outputs: {}, inputs: decl, data: declaredData,
    symbols: __syms, timeframes: __tfs };
  for (var k3 = 0; k3 < keys.length; k3++) { var od = __def.outputs[keys[k3]] || {}; meta.outputs[keys[k3]] = { type: String(od.type || "line"), label: od.label === undefined ? keys[k3] : String(od.label), color: od.color === undefined ? null : String(od.color), position: od.position === undefined ? null : String(od.position), text: od.text === undefined ? null : String(od.text) }; }
  return JSON.stringify({ meta: meta, columns: out });
}
`
