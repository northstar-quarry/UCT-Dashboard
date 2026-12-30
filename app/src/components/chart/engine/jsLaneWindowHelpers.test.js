// ⭐ (2026-12-22) bar.ta.linreg, correlation, percentile and median read a long window without building or sorting it on
// every bar (prelude.js __noGap, __sortedWindow). The answers are the ones the plain helpers gave, bit for bit: REFERENCE
// is those four as they stood on 2026-12-21, run in the same sandbox on the same bar, and every answer is compared there
// with Object.is (a column read back through JSON would lose -0, NaN and Infinity).
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

const REFERENCE = `
  function whole(n, who, min) {
    if (typeof n !== "number" || !(n >= min) || Math.floor(n) !== n) throw new Error("bar.ta." + who + " needs a whole number of at least " + min + ", got " + JSON.stringify(n));
    return n;
  }
  function sorted(src, len) { var w = __window(src, len, __i); return w ? w.sort(function (a, b) { return a - b; }) : null; }
  var REF = {
    percentile: function (src, len, p) {
      len = whole(len, "percentile", 1);
      if (typeof p !== "number" || !(p >= 0 && p <= 100)) throw new Error("bar.ta.percentile(src, len, p): p is a percent from 0 to 100");
      var w = sorted(src, len); if (!w) return null;
      var pos = Math.min(Math.max(w.length * p / 100 - 0.5, 0), w.length - 1), lo = Math.floor(pos), f = pos - lo;
      return f === 0 ? w[lo] : w[lo] * (1 - f) + w[lo + 1] * f;
    },
    median: function (src, len) {
      len = whole(len, "median", 1);
      var w = sorted(src, len); if (!w) return null;
      var m = Math.floor(w.length / 2);
      return w.length % 2 ? w[m] : (w[m - 1] + w[m]) / 2;
    },
    linreg: function (src, len, offset) {
      len = whole(len, "linreg", 1); offset = offset === undefined ? 0 : offset;
      var w = __window(src, len, __i); if (!w) return null;
      var sx = 0, sy = 0, sxy = 0, sxx = 0;
      for (var k = 0; k < len; k++) { sx += k; sy += w[k]; sxy += k * w[k]; sxx += k * k; }
      var den = len * sxx - sx * sx, slope = den === 0 ? 0 : (len * sxy - sx * sy) / den, icpt = (sy - slope * sx) / len;
      return icpt + slope * (len - 1 - offset);
    },
    correlation: function (a, b, len) {
      len = whole(len, "correlation", 1);
      var x = __window(a, len, __i), y = __window(b, len, __i); if (!x || !y) return null;
      // the one answer changed since (2026-12-22): a window that never moves correlates with nothing; its rounded mean gave 414
      if (x.every(function (v) { return v === x[0]; }) || y.every(function (v) { return v === y[0]; })) return null;
      var mx = 0, my = 0, mxy = 0; for (var k = 0; k < len; k++) { mx += x[k]; my += y[k]; mxy += x[k] * y[k]; }
      mx /= len; my /= len; mxy /= len;
      var vx = 0, vy = 0; for (var q = 0; q < len; q++) { vx += (x[q] - mx) * (x[q] - mx); vy += (y[q] - my) * (y[q] - my); }
      var d = Math.sqrt(vx / len) * Math.sqrt(vy / len);
      return d === 0 ? null : (mxy - mx * my) / d;
    },
  };
  var bad = 0, first = null, valued = 0, kinds = {};
  // one ask of both: the same value by Object.is, or the same error
  function ask(bar, name) {
    var args = Array.prototype.slice.call(arguments, 2), a, b;
    try { b = REF[name].apply(null, args); } catch (e) { b = "threw " + e.message; }
    try { a = bar.ta[name].apply(null, args); } catch (e) { a = "threw " + e.message; }
    if (!Object.is(a, b)) { bad++; if (first === null) first = name + JSON.stringify(args) + " at bar " + __i + ": " + (Object.is(a, -0) ? "-0" : a) + ", was " + (Object.is(b, -0) ? "-0" : b); }
    if (typeof b === "number") { valued++; kinds[Object.is(b, -0) ? "-0" : b !== b ? "NaN" : isFinite(b) ? "finite" : "Infinity"] = 1; }
    if (typeof b === "string") kinds.threw = 1;
  }
  function all(bar, src, len) {
    ask(bar, "median", src, len);
    ask(bar, "percentile", src, len, 0); ask(bar, "percentile", src, len, 33.3); ask(bar, "percentile", src, len, 90); ask(bar, "percentile", src, len, 100);
    ask(bar, "linreg", src, len); ask(bar, "linreg", src, len, -5); ask(bar, "linreg", src, len, 2.75); ask(bar, "linreg", src, len, 3);
    ask(bar, "correlation", src, "close", len); ask(bar, "correlation", "volume", src, len); ask(bar, "correlation", src, src, len);
  }`

let Q
beforeAll(async () => { Q = await loadSandbox() })

function barsOf(n, seed) {
  let s = seed
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
  return Array.from({ length: n }, (_, i) => {
    const c = 100 + 20 * Math.sin(i / 17) + 10 * rnd()
    return { t: 1767225600 + i * 300, o: c - rnd(), h: c + 1 + rnd(), l: c - 1 - rnd(), c, v: Math.floor(1e6 * rnd()) }
  })
}
/** Run `body` on every bar with REFERENCE beside it: {bad, first, valued, kinds}. */
function compare(body, bars) {
  // (2026-12-29) the helpers themselves, handed what each ask says: a program's own calls keep the values they are handed
  // (`jsLaneHandedValues.test.js`), and these asks go through one dispatcher
  const src = `${REFERENCE}
    __handsValues = false;
    var seed = 77; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    indicator({ pane: 'own', outputs: { x: {} }, compute(bar) { ${body}
      if (bar.isLast) throw new Error("RESULT" + JSON.stringify({ bad: bad, first: first, valued: valued, kinds: Object.keys(kinds).sort() }) + "END");
      return { x: null } } })`
  let msg = ''
  try { runScript(Q, src, { bars }, { deadlineMs: 60000, ticks: 1e9 }) } catch (err) { msg = String(err.message) }
  const m = /RESULT(.*)END/.exec(msg)
  if (!m) throw new Error(`the program did not finish: ${msg}`)
  return JSON.parse(m[1])
}
const LENS = [1, 2, 9, 20, 47, 100]

describe('linreg, correlation, percentile and median over a window', () => {
  it.each([1, 2, 3])('random prices and a series of the script\'s own, with gaps, at every length (seed %i)', (seed) => {
    const r = compare(`bar.set('own', rnd() < 0.006 ? null : bar.close * rnd());
      ${LENS.map((L) => `all(bar, 'close', ${L}); all(bar, 'own', ${L});`).join('\n')}`, barsOf(500, seed))
    expect(r.first).toBe(null)
    expect(r.valued).toBeGreaterThan(20000)   // not vacuous
  })

  it('repeated values, 0 beside -0, very large and very small numbers', () => {
    const r = compare(`
      bar.set('ties', Math.round(4 * rnd())); bar.set('flat', 7.1);
      bar.set('zeros', rnd() < 0.4 ? 0 : rnd() < 0.7 ? -0 : rnd() - 0.5);
      bar.set('huge', (rnd() - 0.5) * 1.7e308 * 2 * rnd()); bar.set('top', 1.2e308 + 1e307 * rnd()); bar.set('tiny', (rnd() - 0.5) * 1e-320);
      bar.set('mixed', (rnd() - 0.5) * Math.pow(10, Math.floor(40 * rnd()) - 20));
      ${['ties', 'flat', 'zeros', 'huge', 'top', 'tiny', 'mixed'].map((n) => [1, 10, 31, 64].map((L) => `all(bar, '${n}', ${L});`).join('')).join('\n')}`, barsOf(400, 5))
    expect(r.first).toBe(null)
    expect(r.kinds).toEqual(['-0', 'Infinity', 'NaN', 'finite'])   // each of them was really met
  })

  it('a constant in place of a series', () => {
    const r = compare(['5', '0.1', '-0', '1e308', 'NaN', 'Infinity'].map((n) => `all(bar, ${n}, 1); all(bar, ${n}, 24);`).join('\n'), barsOf(60, 6))
    expect(r.first).toBe(null)
    expect(r.valued).toBeGreaterThan(1000)
  })

  it('asked on some bars only, again on the same bar, and back on an earlier bar', () => {
    const r = compare(`
      if (bar.index % 3 === 0) all(bar, 'close', 40);
      if (bar.index % 11 === 0) all(bar, 'high', 40);
      if (bar.index % 90 > 60) all(bar, 'low', 40);
      if (bar.isLast) all(bar, 'open', 40);
      all(bar, 'hl2', 40); all(bar, 'hl2', 40);
      if (bar.index > 200 && bar.index % 7 === 0) { var keep = __i; __i = keep - 1 - bar.index % 60; all(bar, 'hl2', 40); __i = keep; all(bar, 'hl2', 40); }`, barsOf(500, 7))
    expect(r.first).toBe(null)
    expect(r.valued).toBeGreaterThan(5000)
  })

  it('this bar\'s value set again after the ask', () => {
    const r = compare(`
      bar.set('late', rnd()); all(bar, 'late', 30);
      bar.set('late', null); all(bar, 'late', 30);
      bar.set('late', 5 * rnd()); all(bar, 'late', 30);
      if (bar.index % 70 === 0) bar.set('late', null); else bar.set('late', -rnd());`, barsOf(400, 8))
    expect(r.first).toBe(null)
    expect(r.valued).toBeGreaterThan(5000)
  })

  it('a series set on some bars, one the library fills late, and one not set yet', () => {
    const r = compare(`
      all(bar, 'soon', 12); bar.set('soon', bar.close);
      if (bar.index % 100 < 70) bar.set('some', bar.close); all(bar, 'some', 25);
      if (bar.index % 9 === 0) bar.ta.atr(5); all(bar, '__tr', 1); all(bar, '__tr', 6); all(bar, '__tr', 20);`, barsOf(400, 9))
    expect(r.first).toBe(null)
    expect(r.valued).toBeGreaterThan(2500)
  })

  it('a length that grows with the chart, restarts, or changes on every bar', () => {
    const r = compare(`
      bar.set('gappy', bar.index % 45 === 20 ? null : bar.close); all(bar, 'gappy', 1 + Math.floor(40 * rnd()));
      all(bar, 'close', bar.index + 1); all(bar, 'high', bar.index % 130 + 1); all(bar, 'low', 10 + Math.floor(90 * rnd()));`, barsOf(400, 10))
    expect(r.first).toBe(null)
    expect(r.valued).toBeGreaterThan(5000)
  })

  it('older bars put before the chart: the same bars, the same answers', () => {
    const bars = barsOf(500, 11)
    const run = (list) => runScript(Q, `indicator({ pane: 'own', outputs: { a: {}, b: {}, c: {}, d: {} }, compute(bar) {
      return { a: bar.ta.linreg('close', 50, 1), b: bar.ta.correlation('close', 'volume', 50), c: bar.ta.percentile('close', 50, 80), d: bar.ta.median('close', 50) } } })`, { bars: list }).columns
    const long = run(bars), short = run(bars.slice(200))
    for (const k of ['a', 'b', 'c', 'd']) {
      expect(Array.from(short[k].slice(49)), k).toEqual(Array.from(long[k].slice(249)))
      expect(short[k].slice(49).every(Number.isFinite), k).toBe(true)
    }
  })

  it('refuses what it refused, in the same words', () => {
    const r = compare(`['a', 0, -1, 2.5, null].forEach(function (L) { all(bar, 'close', L); });
      ask(bar, 'percentile', 'close', 20, 101); ask(bar, 'percentile', 'close', 20); all(bar, 'no such series', 5); all(bar, null, 5);
      ask(bar, 'linreg', 'close', 20, null); ask(bar, 'linreg', 'close', 20, 'x');`, barsOf(40, 12))
    expect(r.first).toBe(null)
    expect(r.kinds).toContain('threw')
  })

  it('the windows held stay few when the length changes on every bar, and a finished window is kept, not sorted again', () => {
    const count = (body) => {
      let msg = ''
      try {
        runScript(Q, `var sorts = 0, native = Array.prototype.sort; Array.prototype.sort = function (f) { sorts++; return native.call(this, f); };
          indicator({ pane: 'own', outputs: { x: {} }, compute(bar) { ${body}
            if (bar.isLast) throw new Error("RESULT" + JSON.stringify([sorts, Object.keys(__sortedMemo).length]) + "END"); return { x: null } } })`, { bars: barsOf(600, 13) })
      } catch (err) { msg = String(err.message) }
      return JSON.parse(/RESULT(.*)END/.exec(msg)[1])
    }
    expect(count("bar.ta.median('close', 20 + bar.index % 200)")[1]).toBeLessThanOrEqual(64)
    expect(count("bar.ta.median('close', 100)")[0]).toBeLessThan(5)
  })
})
