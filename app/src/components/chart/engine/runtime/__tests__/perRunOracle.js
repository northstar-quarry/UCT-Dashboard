// app/src/components/chart/engine/runtime/__tests__/perRunOracle.js
//
// TRADINGVIEW'S RULE FOR CODE THAT SKIPS BARS, WRITTEN A SECOND TIME, for tests only: whole arrays, no state, nothing
// shared with the engine. `historyPerRun.test.js` holds both to TradingView's own readings (`hist-check-1` … `-8`); the
// tests that used to assert a refusal hold the engine to this.
//
//   perRun('ta.wma(close, 5)', ran, bars) -> one value a bar, NaN where `ran[i]` is false
//
// The text is a Pine expression over the chart's own names, numbers, `+ - * /`, comparisons, `? :`, `x[k]` of a chart
// name, and the calls below. RUNS: the last n values given. BARS: k bars back, a skipped bar holding the last run's value.

const isNum = (v) => typeof v === 'number' && !Number.isNaN(v)
export function perRun(text, ran, bars) {
  const N = bars.length
  const at = bars.map((_, i) => i).filter((i) => ran[i])
  const chart = {
    open: bars.map((b) => b.o), high: bars.map((b) => b.h), low: bars.map((b) => b.l), close: bars.map((b) => b.c), volume: bars.map((b) => b.v),
    hl2: bars.map((b) => (b.h + b.l) / 2), hlc3: bars.map((b) => (b.h + b.l + b.c) / 3), bar_index: bars.map((_, i) => i), na: bars.map(() => NaN),
  }
  const tr = (first) => bars.map((b, i) => (i === 0 ? (first ? b.h - b.l : NaN)
    : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c))))
  const map = (f) => { const o = new Array(N).fill(NaN); at.forEach((i, k) => { o[i] = f(i, k) }); return o }
  const back = (x, i, k) => { let j = i - k; while (j >= 0 && !ran[j]) j -= 1; return j < 0 ? NaN : x[j] }
  const bw = (x, i, n) => { const w = []; for (let k = 0; k < n; k += 1) w.push(back(x, i, k)); return w }          // newest first
  const finite = (x) => at.filter((i) => isNum(x[i]))
  /** the last n finite values given, newest first; null until there are n */
  const rw = (x, n) => { const idx = finite(x); const pos = new Map(idx.map((i, k) => [i, k])); return (i) => (pos.has(i) && pos.get(i) >= n - 1 ? idx.slice(pos.get(i) - n + 1, pos.get(i) + 1).reverse().map((j) => x[j]) : null) }
  const over = (x, n, f) => { const w = rw(x, n); return map((i) => { const v = w(i); return v === null ? NaN : f(v, i) }) }
  const sum = (w) => w.reduce((a, b) => a + b, 0)
  const mean = (w) => sum(w) / w.length
  const sd = (w) => Math.sqrt(mean(w.map((v) => (v - mean(w)) ** 2)))
  const line = (w, off = 0) => { const n = w.length; const ys = [...w].reverse(); const mx = (n - 1) / 2; const my = mean(ys); let a = 0; let b = 0; ys.forEach((y, k) => { a += (k - mx) * (y - my); b += (k - mx) ** 2 }); return my + (b === 0 ? 0 : a / b) * (n - 1 - off - mx) }
  const smooth = (x, n, a) => { const o = new Array(N).fill(NaN); let e = NaN; const seed = []; for (const i of finite(x)) { if (Number.isNaN(e)) { seed.push(x[i]); if (seed.length === n) e = mean(seed) } else e = a * x[i] + (1 - a) * e; o[i] = e } return o }
  const wmaOf = (w) => sum(w.map((v, k) => (w.length - k) * v)) / (w.length * (w.length + 1) / 2)
  const far = (x, n, better) => { const pos = new Map(at.map((i, k) => [i, k])); return map((i) => { if (i < n - 1) return NaN; const k = pos.get(i); return at.slice(Math.max(0, k - n + 1), k + 1).reverse().reduce((m, j) => (m === -1 || better(x[j], x[m]) ? j : m), -1) }) }
  const pick = (x, idx) => map((i) => (isNum(idx[i]) ? x[idx[i]] : NaN))
  const up = (a, b) => a > b
  const dn = (a, b) => a < b
  const pivot = (x, l, r, beats) => { const pos = new Map(at.map((i, k) => [i, k])); return map((i) => { const c = i - r; if (i < l + r || !ran[c]) return NaN; const k = pos.get(i); const w = at.slice(Math.max(0, k - l - r), k + 1); return w.every((j) => j === c || beats(x[c], x[j]) || (j < c && x[c] === x[j])) && w.includes(c) ? x[c] : NaN }) }
  const F = {
    sma: (x, n) => over(x, n, mean), stdev: (x, n) => over(x, n, sd), sum: (x, n) => over(x, n, sum), variance: (x, n) => over(x, n, (w) => sd(w) ** 2),
    median: (x, n) => over(x, n, (w) => { const s = [...w].sort((a, b) => a - b); return n % 2 ? s[(n - 1) / 2] : (s[n / 2] + s[n / 2 - 1]) / 2 }),
    vwma: (x, n) => { const a = F.sma(x.map((v, i) => v * chart.volume[i]), n); const b = F.sma(chart.volume, n); return map((i) => a[i] / b[i]) },
    ema: (x, n) => smooth(x, n, 2 / (n + 1)), rma: (x, n) => smooth(x, n, 1 / n), atr: (n) => smooth(tr(true), n, 1 / n),
    cum: (x) => { let t = 0; return map((i) => { if (isNum(x[i])) t += x[i]; return t }) },
    highestbars: (x, n) => map(((idx) => (i) => idx[i] - i)(far(x, n, up))), lowestbars: (x, n) => map(((idx) => (i) => idx[i] - i)(far(x, n, dn))),
    highest: (x, n) => (n === undefined ? pick(chart.high, far(chart.high, x, up)) : pick(x, far(x, n, up))),
    lowest: (x, n) => (n === undefined ? pick(chart.low, far(chart.low, x, dn)) : pick(x, far(x, n, dn))),
    change: (x, n = 1) => map((i) => x[i] - back(x, i, n)), mom: (x, n) => map((i) => x[i] - back(x, i, n)),
    roc: (x, n) => map((i) => 100 * (x[i] - back(x, i, n)) / back(x, i, n)),
    wma: (x, n) => over(x, n, (_w, i) => wmaOf(bw(x, i, n))), swma: (x) => map((i) => { const w = bw(x, i, 4); return (w[0] + 2 * w[1] + 2 * w[2] + w[3]) / 6 }),
    hma: (x, n) => { const [a, b] = [F.wma(x, Math.floor(n / 2)), F.wma(x, n)]; return F.wma(map((i) => 2 * a[i] - b[i]), Math.floor(Math.sqrt(n))) },
    percentrank: (x, n) => map((i) => { const w = bw(x, i, n + 1); return w.some(Number.isNaN) ? NaN : 100 * w.slice(1).filter((v) => v <= x[i]).length / n }),
    cci: (x, n) => over(x, n, (w, i) => (x[i] - mean(w)) / (0.015 * mean(bw(x, i, n).map((v) => Math.abs(v - mean(w)))))),
    dev: (x, n) => over(x, n, (w, i) => mean(bw(x, i, n).map((v) => Math.abs(v - mean(w))))),
    cog: (x, n) => over(x, n, (w, i) => -sum(bw(x, i, n).map((v, k) => (k + 1) * v)) / sum(w)),
    linreg: (x, n, off) => map((i) => { if (i < n - 1) return NaN; const w = []; for (let k = 0; k < n; k += 1) { let j = i - k; while (j >= 0 && !(ran[j])) j -= n + 1; w.push(j < 0 ? 0 : x[j]) } return line(w, off) }),
    rsi: (x, n) => { const d = F.change(x); const g = F.rma(d.map((v) => (isNum(v) ? Math.max(v, 0) : NaN)), n); const l = F.rma(d.map((v) => (isNum(v) ? Math.max(-v, 0) : NaN)), n); return map((i) => (l[i] === 0 ? 100 : g[i] === 0 ? 0 : 100 - 100 / (1 + g[i] / l[i]))) },
    cmo: (x, n) => { const d = F.change(x); const g = F.sum(d.map((v) => (isNum(v) ? Math.max(v, 0) : NaN)), n); const l = F.sum(d.map((v) => (isNum(v) ? Math.max(-v, 0) : NaN)), n); return map((i) => 100 * (g[i] - l[i]) / (g[i] + l[i])) },
    mfi: (x, n) => { const d = F.change(x); const v = chart.volume; const g = F.sum(map((i) => v[i] * (d[i] <= 0 ? 0 : x[i])), n); const l = F.sum(map((i) => v[i] * (d[i] >= 0 ? 0 : x[i])), n); return map((i) => 100 - 100 / (1 + g[i] / l[i])) },
    correlation: (a, b, n) => { const [ab, ma, mb, sa, sb] = [F.sma(a.map((v, i) => v * b[i]), n), F.sma(a, n), F.sma(b, n), F.stdev(a, n), F.stdev(b, n)]; return map((i) => (ab[i] - ma[i] * mb[i]) / (sa[i] * sb[i])) },
    stoch: (x, h, l, n) => { const [a, b] = [F.highest(h, n), F.lowest(l, n)]; return map((i) => 100 * (x[i] - b[i]) / (a[i] - b[i])) },
    bbw: (x, n, m) => { const [s, d] = [F.sma(x, n), F.stdev(x, n)]; return map((i) => 200 * m * d[i] / s[i]) },
    pivothigh: (x, l, r) => (r === undefined ? pivot(chart.high, x, l, up) : pivot(x, l, r, up)), pivotlow: (x, l, r) => (r === undefined ? pivot(chart.low, x, l, dn) : pivot(x, l, r, dn)),
    barssince: (c) => { let last = -1; return map((i) => { if (c[i]) last = i; return last < 0 ? NaN : null }).map((v, i) => { if (!ran[i]) return NaN; let k = 0; for (let j = i; j >= 0; j -= 1) { if (!ran[j]) continue; if (c[j]) return k; k += 1 } return NaN }) },
    valuewhen: (c, x, k) => map((i) => { let n = k; for (let j = i; j >= 0; j -= 1) if (ran[j] && c[j]) { if (n === 0) return x[j]; n -= 1 } return NaN }),
    crossover: (a, b) => map((i, k) => (k > 0 && a[i] > b[i] && a[at[k - 1]] <= b[at[k - 1]] ? 1 : 0)), crossunder: (a, b) => map((i, k) => (k > 0 && a[i] < b[i] && a[at[k - 1]] >= b[at[k - 1]] ? 1 : 0)),
    cross: (a, b) => { let side = 0; return map((i) => { const s = Math.sign(a[i] - b[i]); const hit = s * side < 0; side = s || side; return hit ? 1 : 0 }) },
    rising: (x, n) => map((i, k) => (k >= n && bwr(x, k, n).every((v, q, w) => q === 0 || v < w[q - 1]) ? 1 : 0)),
    falling: (x, n) => map((i, k) => (k >= n && bwr(x, k, n).every((v, q, w) => q === 0 || v > w[q - 1]) ? 1 : 0)),
    nz: (x, y) => map((i) => (isNum(x[i]) ? x[i] : (y === undefined ? 0 : Array.isArray(y) ? y[i] : y))), abs: (x) => map((i) => Math.abs(x[i])),
  }
  const bwr = (x, k, n) => at.slice(k - n, k + 1).reverse().map((j) => x[j])
  // ── the reader ──
  const toks = text.match(/\d+\.?\d*(?:e[+-]?\d+)?|[A-Za-z_][\w.]*|[<>=!]=|[-+*/()<>,?:[\]]/g)
  let p = 0
  const arr = (v) => (Array.isArray(v) ? v : new Array(N).fill(v))
  const two = (a, b, f) => (Array.isArray(a) || Array.isArray(b) ? map((i) => f(arr(a)[i], arr(b)[i])) : f(a, b))
  const LEVELS = [['>', '<', '>=', '<=', '==', '!='], ['+', '-'], ['*', '/']]
  const OP = { '>': (a, b) => (a > b ? 1 : 0), '<': (a, b) => (a < b ? 1 : 0), '>=': (a, b) => (a >= b ? 1 : 0), '<=': (a, b) => (a <= b ? 1 : 0), '==': (a, b) => (a === b ? 1 : 0), '!=': (a, b) => (a !== b ? 1 : 0), '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b }
  const ternary = () => { const c = level(0); if (toks[p] !== '?') return c; p += 1; const y = ternary(); p += 1; const n = ternary(); return map((i) => (arr(c)[i] ? arr(y)[i] : arr(n)[i])) }
  const level = (k) => { if (k === LEVELS.length) return atom(); let a = level(k + 1); while (LEVELS[k].includes(toks[p])) { const op = OP[toks[p]]; p += 1; a = two(a, level(k + 1), op) } return a }
  const atom = () => {
    const t = toks[p]; p += 1
    if (t === '(') { const v = ternary(); p += 1; return v }
    if (t === '-') { const v = atom(); return two(0, v, (a, b) => a - b) }
    if (/^\d/.test(t)) return Number(t)
    const name = t.replace(/^(ta|math)\./, '')
    if (toks[p] === '(') { p += 1; const a = []; while (toks[p] !== ')') { a.push(ternary()); if (toks[p] === ',') p += 1 } p += 1; if (!F[name]) throw new Error(`the oracle has no ${name}`); return F[name](...a) }
    if (!chart[name]) throw new Error(`the oracle has no name ${name}`)
    let v = chart[name]
    if (toks[p] === '[') { const k = Number(toks[p + 1]); p += 3; const s = v; v = s.map((_, i) => (i >= k ? s[i - k] : NaN)) }
    return v
  }
  const out = arr(ternary())
  if (p !== toks.length) throw new Error(`the oracle could not read ${text}`)
  return map((i) => out[i])
}
/** The bars where two columns differ: [bar, wanted, got]. `null`, NaN and infinities are all "no value". */
export const offBars = (want, got, ran = want.map(() => true), tol = 1e-9) => want.map((w, i) => [i, w, got[i]])
  .filter(([i, w, g]) => ran[i] && (Number.isFinite(w) !== (g != null && Number.isFinite(g)) || (Number.isFinite(w) && Math.abs(g - w) > tol * Math.max(1, Math.abs(w)))))
