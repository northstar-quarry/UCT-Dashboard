// ⭐⭐ A REFERENCE FOR EVERY `bar.ta` HELPER: each written from its published definition in the plainest form (a window is
// sliced and summed again on every bar), never from the lane's own code paths. A helper is right when it agrees with these
// on every bar of every series of `helperReferenceKit.js`. Slow on purpose; nothing in the app imports this.
//
// WHERE OUR DOCUMENTED MEANING IS NOT THE COMMON ONE, the reference follows ours:
//   a window with a missing value has no value (Pine skips some)
//   mfi with no down flow is 100, no flow at all included
//   stoch / wpr / cci / correlation / zscore of a flat window have no value
//   supertrend has no line before its ATR has a value, nor where Pine's nz() of a missing upper band reads 0
//   vwap and avwap have no value from a missing bar to the next restart
// THREE RULES ARE NOT A PORTED DEEPVUE PROGRAM'S ('smoothed(true)' below): there an average starts again after a missing
//   value, a price that never moved has an rsi of 50, and hma's last average is round(sqrt(len)) long.

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const add = (xs) => xs.reduce((s, x) => s + x, 0)
const mean = (xs) => (xs.every((x) => x === xs[0]) ? xs[0] : add(xs) / xs.length)      // a flat window's mean is its value
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i))
/** The `len` values ending at bar i, or null when one is missing or before the first bar. */
const win = (a, len, i) => { if (i - len + 1 < 0) return null; const w = a.slice(i - len + 1, i + 1); return w.some((v) => v === null) ? null : w }
/** A column: `f(window, i)` where the window is whole. */
const over = (a, len, f) => a.map((_, i) => { const w = win(a, len, i); return w ? f(w, i) : null })
const both = (a, b, f) => a.map((x, i) => (x === null || b[i] === null ? null : f(x, b[i])))
const back = (a, i, k) => (i - k >= 0 ? a[i - k] : null)
const last = (xs) => xs[xs.length - 1]

// ── averages
const sma = (a, len) => over(a, len, (w) => add(w) / len)
const wma = (a, len) => over(a, len, (w) => add(w.map((v, k) => v * (k + 1))) / (len * (len + 1) / 2))
const vwma = (a, v, len) => a.map((_, i) => { const p = win(a, len, i), q = win(v, len, i); if (!p || !q || add(q) === 0) return null; return add(p.map((x, k) => x * q[k])) / add(q) })
const alma = (a, len, offset, sigma) => over(a, len, (w) => {
  const g = w.map((_, k) => Math.exp(-((k - offset * (len - 1)) ** 2) / (2 * (len / sigma) ** 2))); return add(w.map((x, k) => x * g[k])) / add(g) })

// ── spread and rank
const variance = (a, len) => over(a, len, (w) => { const m = mean(w); return add(w.map((x) => (x - m) ** 2)) / len })     // population
const stdev = (a, len) => variance(a, len).map((v) => (v === null ? null : Math.sqrt(v)))
const dev = (a, len) => over(a, len, (w) => { const m = mean(w); return add(w.map((x) => Math.abs(x - m))) / len })
const zscore = (a, len) => over(a, len, (w) => { const m = mean(w), sd = Math.sqrt(add(w.map((x) => (x - m) ** 2)) / len); return sd === 0 ? null : (last(w) - m) / sd })
const sorted = (w) => w.slice().sort((x, y) => x - y)
const percentile = (a, len, p) => over(a, len, (w) => { const s = sorted(w), at = Math.min(Math.max(len * p / 100 - 0.5, 0), len - 1), k = Math.floor(at); return at > k ? s[k] * (1 - at + k) + s[k + 1] * (at - k) : s[k] })
const median = (a, len) => over(a, len, (w) => { const s = sorted(w), k = len >> 1; return len % 2 ? s[k] : (s[k - 1] + s[k]) / 2 })
const percentrank = (a, len) => a.map((x, i) => (x === null || i < len ? null : 100 * a.slice(i - len, i).filter((v) => v !== null && v <= x).length / len))
const correlation = (a, b, len) => a.map((_, i) => {
  const x = win(a, len, i), y = win(b, len, i); if (!x || !y) return null
  const mx = mean(x), my = mean(y), sx = add(x.map((v) => (v - mx) ** 2)), sy = add(y.map((v) => (v - my) ** 2))
  return sx === 0 || sy === 0 ? null : add(x.map((v, k) => (v - mx) * (y[k] - my))) / Math.sqrt(sx * sy) })
const linreg = (a, len, offset) => over(a, len, (w) => {                                 // least squares, about the means
  const mx = (len - 1) / 2, my = mean(w), sxx = add(w.map((_, k) => (k - mx) ** 2)); const slope = sxx === 0 ? 0 : add(w.map((y, k) => (k - mx) * (y - my))) / sxx
  return my + slope * (len - 1 - offset - mx) })
const highest = (a, len) => over(a, len, (w) => sorted(w)[len - 1])
const lowest = (a, len) => over(a, len, (w) => sorted(w)[0])
const barsTo = (a, len, best) => over(a, len, (w) => { const m = best(w); return 0 - w.slice().reverse().indexOf(m) })   // the newest of equals

// ── change and momentum
const level0 = (a) => a.level === true                                                   // a number as a source is that number on every bar, before the first too
const change = (a, k) => a.map((x, i) => (level0(a) ? 0 : x === null || back(a, i, k) === null ? null : x - a[i - k]))
const roc = (a, k) => a.map((x, i) => (level0(a) ? 0 : x === null || !back(a, i, k) ? null : 100 * (x - a[i - k]) / a[i - k]))
const cmo = (a, len) => over(change(a, 1), len, (w) => { const u = add(w.filter((v) => v > 0)), d = -add(w.filter((v) => v < 0)); return u + d === 0 ? null : 100 * (u - d) / (u + d) })
function streak(a, len, sign) {                                                           // a missing bar holds the count
  let n = 0
  return a.map((x, i) => { const p = back(a, i, 1); if (x !== null && p !== null) n = sign * (x - p) > 1e-10 ? n + 1 : 0; return n >= len })
}

// ── range
const trueRange = (S, first) => S.high.map((h, i) => {
  const l = S.low[i], pc = back(S.close, i, 1); if (h === null || l === null || (pc === null && !first)) return null
  return pc === null ? h - l : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)) })
const hlWindow = (S, len, f) => S.close.map((_, i) => { const h = win(S.high, len, i), l = win(S.low, len, i); return h && l ? f(sorted(h)[len - 1], sorted(l)[0], i) : null })
const stoch = (S, len) => hlWindow(S, len, (h, l, i) => (h === l || S.close[i] === null ? null : 100 * (S.close[i] - l) / (h - l)))
const wpr = (S, len) => hlWindow(S, len, (h, l, i) => (h === l || S.close[i] === null ? null : -100 * (h - S.close[i]) / (h - l)))
const cci = (S, len) => over(S.hlc3, len, (w) => { const m = mean(w), d = add(w.map((x) => Math.abs(x - m))) / len; return d === 0 ? null : (last(w) - m) / (0.015 * d) })
const adr = (S, len) => S.close.map((_, i) => { const h = win(S.high, len, i), l = win(S.low, len, i); return h && l ? 100 * (add(h.map((x, k) => x / l[k])) / len - 1) : null })
function mfi(S, len) {                                                                    // the first bar's flow is on both sides
  const flow = (side) => S.hlc3.map((p, i) => { const v = S.volume[i], p1 = back(S.hlc3, i, 1); if (p === null || v === null) return null; return p1 === null || side * (p - p1) > 0 ? p * v : 0 })
  const up = flow(1), dn = flow(-1)
  return up.map((_, i) => { const u = win(up, len, i), d = win(dn, len, i); return u && d ? (add(d) === 0 ? 100 : 100 - 100 / (1 + add(u) / add(d))) : null })
}
const bb = (a, len, mult) => { const b = sma(a, len), d = stdev(a, len); return { basis: b, upper: both(b, d, (x, s) => x + mult * s), lower: both(b, d, (x, s) => x - mult * s) } }
const width = (band, by) => band.basis.map((b, i) => (b === null || b === 0 || band.upper[i] === null ? null : by * (band.upper[i] - band.lower[i]) / b))
const ichimoku = (S, conv, base, long) => { const mid = (n) => hlWindow(S, n, (h, l) => (h + l) / 2), c = mid(conv), b = mid(base)
  return { conversion: c, base: b, spanA: both(c, b, (x, y) => (x + y) / 2), spanB: mid(long), lagging: S.close } }
// ── the recursive averages, and every helper that has one inside: TradingView's rules, or a ported Deepvue program's
function smoothed(ported) {
  /** alpha * x + (1 - alpha) * the average before, started from the mean of the first `len` values there are. A missing value
   *  has no average and is not an observation: the next value goes on from the average before it. */
  function recursive(a, len, alpha) {
    const seen = []; let v = null
    return a.map((x) => {
      if (x === null) return null
      seen.push(x); if (seen.length === len) v = add(seen) / len; else if (seen.length > len) v = alpha * x + (1 - alpha) * v
      return v })
  }
  const ema = (a, len) => recursive(a, len, 2 / (len + 1))
  const rma = (a, len) => recursive(a, len, 1 / len)                                      // Wilder's smoothing
  const hma = (a, len) => wma(both(wma(a, Math.floor(len / 2)), wma(a, len), (half, full) => 2 * half - full), (ported ? Math.round : Math.floor)(Math.sqrt(len)))
  function rsi(a, len) {
    const d = change(a, 1), u = rma(d.map((v) => (v === null ? null : Math.max(v, 0))), len), n = rma(d.map((v) => (v === null ? null : Math.max(-v, 0))), len)
    return both(u, n, (up, dn) => (dn === 0 ? (ported ? null : 100) : 100 - 100 / (1 + up / dn)))
  }
  function tsi(a, short, long) {
    const d = change(a, 1), top = ema(ema(d, long), short), under = ema(ema(d.map((v) => (v === null ? null : Math.abs(v))), long), short)
    return both(top, under, (t, u) => (u === 0 ? null : t / u))
  }
  function macd(a, fast, slow, sig) { const m = both(ema(a, fast), ema(a, slow), (f, s) => f - s), s = ema(m, sig); return { macd: m, signal: s, hist: both(m, s, (x, y) => x - y) } }
  const atr = (S, len) => rma(trueRange(S, true), len)
  function dmi(S, len, smooth) {
    const up = S.high.map((h, i) => (h === null || back(S.high, i, 1) === null ? null : h - S.high[i - 1])), dn = S.low.map((l, i) => (l === null || back(S.low, i, 1) === null ? null : S.low[i - 1] - l))
    const move = (a, b) => a.map((x, i) => (x === null ? null : b[i] !== null && x > b[i] && x > 0 ? x : 0))
    const range = rma(trueRange(S, false), len)
    const di = (m) => { let held = null; return both(rma(m, len), range, (x, r) => (r === 0 ? null : 100 * x / r)).map((v) => (held = v === null ? held : v)) }
    const plus = di(move(up, dn)), minus = di(move(dn, up))
    return { plus, minus, adx: rma(both(plus, minus, (p, m) => 100 * Math.abs(p - m) / (p + m || 1)), smooth) }
  }
  function kc(S, a, len, mult, useTR) {
    const b = ema(a, len), r = ema(useTR ? trueRange(S, false) : both(S.high, S.low, (h, l) => h - l), len)
    return { basis: b, upper: both(b, r, (x, y) => x + mult * y), lower: both(b, r, (x, y) => x - mult * y) }
  }
  const kcw = (S, len, mult, useTR) => width(kc(S, S.close, len, mult, useTR), 1)
  /** Pine's published ta.supertrend, `nz` and all, a comparison with a missing value being false; dir turned over (1 is up). */
  function supertrend(S, factor, len) {
    const a = atr(S, len), nz = (v) => (v === null ? 0 : v), under = (x, y) => x !== null && y !== null && x < y, none = { value: null, dir: null }
    let up = null, dn = null, st = null, known = false
    return S.close.map((c, i) => {
      const c1 = back(S.close, i, 1), gap = [a[i], S.high[i], S.low[i]].includes(null)
      if (gap && !known) { up = dn = st = null; return none }
      known = true
      const mid = (S.high[i] + S.low[i]) / 2, own = (sign) => (gap ? null : mid + sign * factor * a[i]), pu = nz(up), pd = nz(dn)
      const lo = under(pd, own(-1)) || under(c1, pd) ? own(-1) : pd
      const hi = under(own(1), pu) || under(pu, c1) ? own(1) : pu
      const rises = back(a, i, 1) === null ? false : st === pu ? under(hi, c) : !under(c, lo)
      dn = lo; up = hi; st = rises ? lo : hi
      return st === null || (!rises && hi === 0) ? none : { value: st, dir: rises ? 1 : -1 } })
  }
  return { ema, rma, hma, rsi, tsi, macd, atr, dmi, kc, kcw, supertrend }
}
const { ema, rma, hma, rsi, tsi, macd, atr, dmi, kc, kcw, supertrend } = smoothed(false)
const DV = smoothed(true)

/** Wilder's Parabolic SAR; a missing bar has no value and the stop waits. */
function sar(S, step, most) {
  let s = null
  return S.close.map((c, i) => {
    const h = S.high[i], l = S.low[i], prior = (a, best) => (s2) => best(s2, ...[1, 2].map((k) => back(a, i, k)).filter((v) => v !== null))
    if (i === 0 || h === null || l === null) return { value: null, dir: null }
    if (!s) {
      const h0 = S.high[i - 1], l0 = S.low[i - 1], c0 = S.close[i - 1]; if ([c, h0, l0, c0].includes(null)) return { value: null, dir: null }
      s = c > c0 ? { up: true, at: l0, ep: h0, af: step } : { up: false, at: h0, ep: l0, af: step }
    }
    s.at = s.up ? prior(S.low, Math.min)(s.at + s.af * (s.ep - s.at)) : prior(S.high, Math.max)(s.at + s.af * (s.ep - s.at))
    if (s.up ? l < s.at : h > s.at) s = { up: !s.up, at: s.ep, ep: s.up ? l : h, af: step }
    else if (s.up ? h > s.ep : l < s.ep) { s.ep = s.up ? h : l; s.af = Math.min(s.af + step, most) }
    return { value: s.at, dir: s.up ? 1 : -1 } })
}
const obv = (S) => { let v = 0; return S.close.map((c, i) => { const p = back(S.close, i, 1); if (i > 0 && c !== null && p !== null && S.volume[i] !== null) v += Math.sign(c - p) * S.volume[i]; return v }) }

// ── the New York session of each bar, from the zone's own clock (never the lane's daylight-saving rule)
const NY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function sessionOf(ms, daily) {
  if (daily) return { day: new Date(ms).toISOString().slice(0, 10), minute: null, regular: true }
  const p = Object.fromEntries(NY.formatToParts(new Date(ms)).map((x) => [x.type, x.value])), minute = +p.hour * 60 + +p.minute, day = `${p.year}-${p.month}-${p.day}`
  const wd = new Date(day).getUTCDay()
  return { day, minute, regular: wd > 0 && wd < 6 && minute >= 570 && minute < 960 }
}
const monday = (day) => { const d = new Date(day); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10) }
const KEY = { D: (d) => d, W: monday, M: (d) => d.slice(0, 7), Q: (d) => `${d.slice(0, 4)}Q${Math.ceil(+d.slice(5, 7) / 3)}`, Y: (d) => d.slice(0, 4) }
const periods = (S, unit) => S.session.map((s) => KEY[unit](s.day))
const newPeriod = (S, unit) => { const k = periods(S, unit); return k.map((x, i) => i === 0 || x !== k[i - 1]) }
// (2027-01-01) a VWAP from a month's, quarter's or year's start, on bars inside a day: the first bar starts one only when the
// weekday before it is in another period (no program here declares the daily bars, so what came before the chart is not known)
const sumPeriod = (S, unit) => newPeriod(S, unit).map((on, i) => {
  if (i > 0 || unit === 'W' || S.session.length < 2 || S.session[0].day !== S.session[1].day) return on
  let d = Date.parse(S.session[0].day) - 86400000
  while ([0, 6].includes(new Date(d).getUTCDay())) d -= 86400000
  return KEY[unit](new Date(d).toISOString().slice(0, 10)) !== KEY[unit](S.session[0].day)
})

// ── volume-weighted averages, since an event, levels
function anchored(S, a, on) {                                                             // summed again from the restart on every bar
  return a.map((_, i) => { let r = i; while (r >= 0 && !on[r]) r -= 1; if (r < 0) return null
    const p = a.slice(r, i + 1), v = S.volume.slice(r, i + 1); if (p.includes(null) || v.includes(null) || !(add(v) > 0)) return null
    const w = add(p.map((x, k) => x * v[k])) / add(v); return { vwap: w, dev: Math.sqrt(add(p.map((x, k) => v[k] * (x - w) ** 2)) / add(v)) } })
}
const vwap = (S, a, on) => anchored(S, a, on).map((r) => (r ? r.vwap : null))
const vwapBand = (S, a, on, mult) => anchored(S, a, on).map((r) => (r ? r.vwap + mult * r.dev : null))
const fired = (e) => e.map((v) => v !== null && v !== 0)
const since = (e, a, f) => a.map((x, i) => { let r = i; while (r >= 0 && !e[r]) r -= 1; return r < 0 || x === null ? null : f(a.slice(r, i + 1).filter((v) => v !== null)) })
const barssince = (e) => e.map((_, i) => { const k = e.slice(0, i + 1).reverse().indexOf(true); return k < 0 ? null : k })
const valuewhen = (e, a, n) => e.map((_, i) => { const at = times(i + 1, (j) => i - j).filter((j) => e[j])[n]; return at === undefined ? null : a[at] })
const level = (S, x) => (typeof x === 'number' ? times(S.n, () => x) : x)
const crossed = (a, b, up) => a.map((x, i) => { const v = [x, b[i], back(a, i, 1), back(b, i, 1)]; return !v.includes(null) && (up ? v[0] > v[1] && v[2] <= v[3] : v[0] < v[1] && v[2] >= v[3]) })
/** Is bar j the high (low) of `left` bars before (a tie allowed, a missing one skipped) and `right` after (none may tie or be missing)? */
function isPivot(a, j, left, right, up) {
  if (j - left < 0 || j + right >= a.length || a[j] === null) return false
  const s = up ? 1 : -1
  return a.slice(j - left, j).every((v) => v === null || s * (a[j] - v) >= 0) && a.slice(j + 1, j + right + 1).every((v) => v !== null && s * (a[j] - v) > 0)
}
const pivot = (a, left, right, up) => a.map((_, i) => (i - right >= 0 && isPivot(a, i - right, left, right, up) ? a[i - right] : null))
function nearest(S, n, up) {                                                             // no close beyond it since; here a missing bar on the left is no pivot
  const a = up ? S.high : S.low, s = up ? 1 : -1, piv = times(S.n, (j) => isPivot(a, j, n, n, up) && !a.slice(j - n, j).includes(null))
  return times(S.n, (i) => { const held = times(Math.max(0, i - n + 1), (j) => j).filter((j) => piv[j] && S.close.slice(j + n, i + 1).every((c) => c === null || s * (a[j] - c) >= 0)).map((j) => a[j])
    return held.length ? s * Math.min(...held.map((v) => s * v)) : null })
}
/** Every confirmed swing known by bar i, oldest first; a bar's high before its low. */
const swingsBy = (S, left, right) => { const known = []; return times(S.n, (i) => { for (const up of [true, false]) { const a = up ? S.high : S.low; if (i - right >= 0 && isPivot(a, i - right, left, right, up)) known.push({ index: i - right, price: a[i - right], isHigh: up }) } return known.slice() }) }
/** The same, each against the swing before it on its own side, and numbered from 1. */
const namedSwings = (list) => list.map((s, k) => { const before = last(list.slice(0, k).filter((o) => o.isHigh === s.isHigh)), side = s.isHigh ? 'H' : 'L'
  return { ...s, kind: before ? ['L', 'E', 'H'][Math.sign(s.price - before.price) + 1] + side : null, n: k + 1 } })
function zigzag(S, pct) {
  const f = pct / 100; let dir = 0, hi = null, lo = null; const done = []
  return times(S.n, (i) => {
    const h = S.high[i], l = S.low[i]
    if (h !== null && l !== null) {
      const top = { index: i, price: h, isHigh: true }, low = { index: i, price: l, isHigh: false }
      if (dir === 0) {
        if (!hi || h > hi.price) hi = top
        if (!lo || l < lo.price) lo = low
        if (hi.index > lo.index && hi.price >= lo.price * (1 + f)) { done.push(lo); dir = 1 } else if (lo.index > hi.index && lo.price <= hi.price * (1 - f)) { done.push(hi); dir = -1 }
      } else if (dir === 1) { if (h > hi.price) hi = top; else if (l <= hi.price * (1 - f)) { done.push(hi); dir = -1; lo = low } }
      else if (l < lo.price) lo = low
      else if (h >= lo.price * (1 + f)) { done.push(lo); dir = 1; hi = top }
    }
    const z = last(done), y = done[done.length - 2]
    return z ? { ...z, prevIndex: y ? y.index : null, prevPrice: y ? y.price : null } : null })
}
const POINTS = {
  traditional: (h, l, c, p) => [2 * p - l, 2 * p - h, p + (h - l), p - (h - l), h + 2 * (p - l), l - 2 * (h - p)],
  classic: (h, l, c, p) => [2 * p - l, 2 * p - h, p + (h - l), p - (h - l), p + 2 * (h - l), p - 2 * (h - l)],
  fibonacci: (h, l, c, p) => [0.382, -0.382, 0.618, -0.618, 1, -1].map((k) => p + k * (h - l)),
  camarilla: (h, l, c) => [1 / 12, -1 / 12, 1 / 6, -1 / 6, 1 / 4, -1 / 4].map((k) => c + 1.1 * k * (h - l)),
}
function pivotPoints(S, kind, unit) {
  const key = periods(S, unit), whole = times(S.n, (j) => S.session[j].regular && S.high[j] !== null && S.low[j] !== null && S.close[j] !== null)
  return times(S.n, (i) => {
    let e = i; while (e >= 0 && (key[e] === key[i] || !whole[e])) e -= 1
    if (e < 0) return { p: null, r1: null, s1: null, r2: null, s2: null, r3: null, s3: null }
    const js = times(e + 1, (j) => j).filter((j) => key[j] === key[e] && whole[j]), h = Math.max(...js.map((j) => S.high[j])), l = Math.min(...js.map((j) => S.low[j])), c = S.close[e], p = (h + l + c) / 3
    const [r1, s1, r2, s2, r3, s3] = POINTS[kind](h, l, c, p); return { p, r1, s1, r2, s2, r3, s3 } })
}
const closeBefore = (S, i) => { let e = i - 1; while (e >= 0 && S.close[e] === null) e -= 1; return e < 0 ? null : S.close[e] }
function periodReturn(S, unit) {
  const key = periods(S, unit)
  return S.close.map((c, i) => { const p = closeBefore(S, key.indexOf(key[i])); return c === null || p === null ? null : (c / p - 1) * 100 })
}
const LABELS = { month: ['M', 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec', (k) => +k.slice(5) - 1], quarter: ['Q', 'Q1 Q2 Q3 Q4', (k) => +k.slice(5) - 1], weekday: ['D', 'Mon Tue Wed Thu Fri Sat Sun', (k) => (new Date(k).getUTCDay() + 6) % 7] }
function seasonality(S, by) {
  const [unit, words, groupOf] = LABELS[by], labels = words.split(' '), key = periods(S, unit), finished = []
  return times(S.n, (i) => {
    if (i > 0 && key[i] !== key[i - 1]) {                                                // the period before is finished: its own last close over the one before it
      const from = key.indexOf(key[i - 1]), own = S.close.slice(from, i).filter((c) => c !== null), p = closeBefore(S, from)
      if (own.length && p !== null) finished.push({ g: groupOf(key[i - 1]), ret: 100 * (last(own) - p) / p })
    }
    return { current: labels[groupOf(key[i])], rows: labels.map((label, g) => { const r = finished.filter((x) => x.g === g).map((x) => x.ret)
      return { label, count: r.length, avgPct: r.length ? add(r) / r.length : null, winRate: r.length ? 100 * r.filter((x) => x > 0).length / r.length : null } }) } })
}
function eventStats(S, e, horizon, from = (j) => j) {                                     // `from`: the bar whose close the return starts at
  const base = (j) => (from(j) >= 0 ? S.close[from(j)] : null)
  return times(S.n, (i) => {
    const r = times(Math.max(0, i - horizon + 1), (j) => j).filter((j) => e[j] && base(j) !== null && S.close[j + horizon] !== null).map((j) => 100 * (S.close[j + horizon] - base(j)) / base(j))
    if (!r.length) return { count: 0, avgPct: null, medianPct: null, winRate: null, bestPct: null, worstPct: null }
    return { count: r.length, avgPct: add(r) / r.length, medianPct: last(median(r, r.length)), winRate: 100 * r.filter((x) => x > 0).length / r.length, bestPct: Math.max(...r), worstPct: Math.min(...r) } })
}
function volumeProfile(S, len, rows, area) {
  return times(S.n, (i) => {
    const js = times(Math.min(len, i + 1), (k) => i - k).filter((j) => S.high[j] !== null && S.low[j] !== null)
    const top = Math.max(...js.map((j) => S.high[j])), bottom = Math.min(...js.map((j) => S.low[j])); if (!(top > bottom)) return null
    const step = (top - bottom) / rows, vol = times(rows, () => 0), edge = 1e-9 * rows
    for (const j of js) {
      if (!(S.volume[j] > 0)) continue
      const lo = (S.low[j] - bottom) / step, hi = (S.high[j] - bottom) / step               // the rows it reaches into, in rows
      let hit = times(rows, (k) => k).filter((k) => lo < k + 1 - edge && hi > k + edge)
      if (!hit.length) hit = [Math.min(rows - 1, Math.floor(lo + edge))]                     // a bar with no range is in one row
      for (const k of hit) vol[k] += S.volume[j] / hit.length
    }
    const total = add(vol); if (!(total > 0)) return null
    const poc = vol.indexOf(Math.max(...vol)); let lo = poc, hi = poc
    while (add(vol.slice(lo, hi + 1)) < total * area / 100 * (1 - 1e-12) && (lo > 0 || hi < rows - 1)) { if ((vol[hi + 1] ?? -1) >= (vol[lo - 1] ?? -1)) hi += 1; else lo -= 1 }
    return { poc: bottom + (poc + 0.5) * step, vah: bottom + (hi + 1) * step, val: bottom + lo * step, top, bottom, start: Math.max(0, i - len + 1),
      rows: vol.map((v, k) => ({ low: bottom + k * step, high: bottom + (k + 1) * step, volume: v, pct: 100 * v / total })) } })
}
function rvol(S, len) {
  const mean0 = (xs) => (xs === null || !(add(xs) > 0) ? null : add(xs) / xs.length)
  if (S.daily) return S.volume.map((v, i) => { const m = i >= len ? mean0(win(S.volume, len, i - 1)) : null; return v === null || m === null ? null : v / m })
  const on = times(S.n, (j) => S.session[j].regular && S.volume[j] !== null)
  const soFar = times(S.n, (i) => add(times(i + 1, (j) => j).filter((j) => on[j] && S.session[j].day === S.session[i].day).map((j) => S.volume[j])))
  return times(S.n, (i) => { if (!on[i]) return null
    const before = times(i, (j) => j).filter((j) => on[j] && S.session[j].minute === S.session[i].minute).slice(-len).map((j) => soFar[j])
    const m = before.length >= Math.min(len, 5) ? mean0(before) : null; return m === null ? null : soFar[i] / m })
}

// ── structure
function fvg(S, minPct, keep) {
  let open = []
  return times(S.n, (i) => {
    const h = S.high[i], l = S.low[i], h2 = back(S.high, i, 2), l2 = back(S.low, i, 2); let created = null
    if (h !== null && l !== null) {
      open = open.filter((g) => (g.side === 'bull' ? l > g.bottom : h < g.top))
      if (h2 !== null && l2 !== null) {
        const up = 100 * (l - h2) / h2, dn = 100 * (l2 - h) / l2
        if (up > 0 && up >= minPct) created = { side: 'bull', top: l, bottom: h2, bar: i - 1, sizePct: up }
        else if (dn > 0 && dn >= minPct) created = { side: 'bear', top: l2, bottom: h, bar: i - 1, sizePct: dn }
      }
      if (created) open = [created, ...open].slice(0, keep)
    }
    return { created, open: open.slice() } })
}
/** The bar's break of the newest confirmed swing (each swing is broken once): {up, swing} or null. A high is looked at first. */
function breaks(S, left, right) {
  const known = swingsBy(S, left, right), used = new Set(), of = (i, up) => last(known[i].filter((s) => s.isHigh === up))
  return times(S.n, (i) => { const c = S.close[i], hi = of(i, true), lo = of(i, false); let b = null
    if (c !== null) for (const [s, hit] of [[hi, hi && c > hi.price], [lo, lo && c < lo.price]]) if (!b && hit && !used.has(`${s.isHigh}${s.index}`)) { used.add(`${s.isHigh}${s.index}`); b = { up: s.isHigh, swing: s } }
    return { broke: b, hi, lo } })
}
function structure(S, left, right) {
  let trend = 0
  return breaks(S, left, right).map(({ broke, hi, lo }) => { const was = trend; if (broke) trend = broke.up ? 1 : -1
    return { trend, bos: !!broke && was === trend, choch: !!broke && was === -trend, broke: broke ? broke.swing.price : null, swingHigh: hi ? hi.price : null, swingLow: lo ? lo.price : null } })
}
function orderBlocks(S, left, right, keep, minMove = 0) {
  // the mean true range of the 14 bars ending on bar j, those with a high and a low
  const range = (j) => { const tr = times(14, (k) => j - k).filter((q) => q >= 0 && S.high[q] !== null && S.low[q] !== null)
    .map((q) => { const p = q > 0 ? S.close[q - 1] : null; return Math.max(S.high[q], p ?? -Infinity) - Math.min(S.low[q], p ?? Infinity) }); return tr.reduce((a, b) => a + b, 0) / tr.length }
  const far = (up, j, c) => !minMove || (up ? c - S.high[j] : S.low[j] - c) >= minMove * range(j)
  let open = []; const at = breaksWhole(S, left, right)
  return times(S.n, (i) => {
    const c = S.close[i], h = S.high[i], l = S.low[i]; let created = null
    if (c === null || h === null || l === null) return { created, open: open.map((b) => ({ ...b })) }
    open = open.filter((b) => (b.side === 'bull' ? c >= b.bottom : c <= b.top)).map((b) => ({ ...b, touched: b.touched || (b.side === 'bull' ? l <= b.top : h >= b.bottom) }))
    if (at[i]) {
      const a = at[i].up ? S.low : S.high, js = times(i - at[i].swing.index, (k) => i - 1 - k).filter((j) => a[j] !== null), ext = (at[i].up ? Math.min : Math.max)(...js.map((j) => a[j])), j = js.find((q) => a[q] === ext)
      if (j !== undefined && S.high[j] !== null && S.low[j] !== null && far(at[i].up, j, c)) { created = { side: at[i].up ? 'bull' : 'bear', top: S.high[j], bottom: S.low[j], bar: j, touched: false }; open = [{ ...created }, ...open].slice(0, keep) }
    }
    return { created, open: open.map((b) => ({ ...b })) } })
}
// order blocks read only whole bars: a bar missing its high or low breaks nothing
const breaksWhole = (S, left, right) => breaks({ ...S, close: S.close.map((c, i) => (S.high[i] === null || S.low[i] === null ? null : c)) }, left, right).map((b) => b.broke)
function divergence(S, osc, o) {
  const prev = { true: null, false: null }
  return times(S.n, (i) => {
    const r = { bull: false, bear: false, hiddenBull: false, hiddenBear: false, low: null, high: null }, j = i - o.right
    for (const up of [false, true]) {
      const px = up ? S.high : S.low; if (j < 0 || !isPivot(o.on === 'osc' ? osc : px, j, o.left, o.right, up) || px[j] === null || osc[j] === null) continue
      const from = prev[up], to = { index: j, price: px[j], osc: osc[j] }; prev[up] = to
      if (!from || j - from.index < o.minBars || j - from.index > o.maxBars) continue
      const p = Math.sign(to.price - from.price), q = Math.sign(to.osc - from.osc); r[up ? 'high' : 'low'] = { from, to }
      if (up) { r.bear = p > 0 && q < 0; r.hiddenBear = p < 0 && q > 0 } else { r.bull = p < 0 && q > 0; r.hiddenBull = p > 0 && q < 0 }
    }
    return r })
}

/** The same on the finished periods of a higher timeframe (`rows`, oldest first). `known[i]` is the newest one bar i can read,
 *  `osc` a column of the chart that holds the timeframe's oscillator. A period's oscillator is what the column holds on the
 *  first bar the period is known on, and its swing is drawn on the chart bar inside it that made the extreme. */
export function divergenceOn(S, rows, known, inside, osc, o) {
  const held = rows.map((r, j) => ({ ...r, j })).filter((r) => r.c !== null), out = times(S.n, () => ({ bull: false, bear: false, hiddenBull: false, hiddenBear: false, low: null, high: null }))
  const seen = held.map((r) => known.indexOf(r.j)), first = held.findIndex((_, q) => seen[q] >= 0), from = first < 0 ? 0 : Math.max(0, first - o.left), P = held.slice(from), at = seen.slice(from)
  // a period no bar reads as its newest is known with the next one that is
  const since = at.map((s, q) => (s >= 0 ? s : Math.min(...at.slice(q).filter((x) => x >= 0), Infinity)))
  const val = P.map((_, q) => (at[q] >= 0 ? osc[at[q]] : null)), px = { true: P.map((r) => r.h), false: P.map((r) => r.l) }, prev = { true: null, false: null }
  P.forEach((r, newest) => {
    const j = newest - o.right, i = since[newest]; if (j < 0 || i === Infinity) return
    for (const up of [false, true]) {
      if (!isPivot(o.on === 'osc' ? val : px[up], j, o.left, o.right, up)) continue
      const index = inside(P[j].day, up); if (index === null || px[up][j] === null || val[j] === null) continue
      const to = { index, price: px[up][j], osc: val[j], time: P[j].t * 1000, confirmed: S.time[i], confirmedIndex: i }, was = prev[up]; prev[up] = { to, j }
      if (!was || j - was.j < o.minBars || j - was.j > o.maxBars) continue
      const p = Math.sign(to.price - was.to.price), q = Math.sign(to.osc - was.to.osc), a = out[i]; a[up ? 'high' : 'low'] = { from: was.to, to }
      if (up) { a.bear ||= p > 0 && q < 0; a.hiddenBear ||= p < 0 && q > 0 } else { a.bull ||= p < 0 && q > 0; a.hiddenBull ||= p > 0 && q < 0 }
    } })
  return out
}

// ── the market cycle, one state machine as its rules are written in `prelude.js` and the helper table
function marketCycle(S, o) {
  const O = { pct: 8, highLen: 252, minDay: 4, maxDay: null, gain: 1.25, volume: true, distPct: 0.2, distLen: 25, distGain: 5, distMax: 6, ...o }
  const m = { state: 'uptrend', low: null, lowBar: null, floor: 0, high: null, day: null, day1: null, ftd: null, wait: false, dist: [], changed: null }
  let before = null
  const highOf = (a, b) => { const w = S.high.slice(Math.max(0, a), b + 1).filter((v) => v !== null); return w.length ? Math.max(...w) : null }
  return times(S.n, (i) => {
    const h = S.high[i], l = S.low[i], c = S.close[i], v = S.volume[i], e = { correction: false, day1: false, ftd: false, ftdWaived: false, failed: false, lapsed: false, recovered: false, pressure: false, distDay: false }
    if (h !== null && l !== null && c !== null) {
      const was = m.state, chg = before ? (c / before.c - 1) * 100 : null, more = !!before && v !== null && before.v !== null && v > before.v
      const decline = () => Object.assign(m, { state: 'correction', low: l, lowBar: i, floor: i, day: null, day1: null, wait: false })
      const newHigh = () => { const top = highOf(i - O.highLen, i - 1); return top !== null && c > top }
      const confirmed = () => Object.assign(m, { state: 'uptrend', dist: [] })
      if (was === 'uptrend' || was === 'pressure') {
        m.high = highOf(Math.max(i - O.highLen + 1, m.floor), i); const under = m.low !== null && l < m.low
        if (under || l <= m.high * (1 - O.pct / 100)) { decline(); m.ftd = null; e.correction = true; e.failed = under } else if (m.day !== null) m.day += 1
      } else if (was === 'rally' && l < m.low) { decline(); e.failed = true }
      else if (was === 'rally') {
        m.day += 1
        if (m.day >= O.minDay && (O.maxDay === null || m.day <= O.maxDay) && chg >= O.gain && (more || !O.volume)) { confirmed(); m.ftd = i; e.ftd = true }
        else if (newHigh()) { confirmed(); e.recovered = true }
        else if (O.maxDay !== null && m.day >= O.maxDay) { Object.assign(m, { state: 'correction', day: null, day1: null, wait: true }); e.lapsed = true }
      } else if (l < m.low) decline()
      else if (newHigh()) { confirmed(); e.recovered = true }
      if (m.state === 'correction' && !e.lapsed) {
        if (m.wait) m.wait = !(chg < 0)
        else if (chg > 0) { Object.assign(m, { state: 'rally', day: 1, day1: i }); e.day1 = true }
      }
      if (chg !== null && chg <= -O.distPct && more) { e.distDay = true; m.dist.push(i) }
      m.dist = m.dist.filter((d) => i - d < O.distLen && c < S.close[d] * (1 + O.distGain / 100))
      if (m.state === 'uptrend' && m.dist.length >= O.distMax) { m.state = 'pressure'; e.pressure = true } else if (m.state === 'pressure' && m.dist.length < O.distMax) m.state = 'uptrend'
      if (m.state !== was) m.changed = i
      before = { c, v }
    }
    const on = m.state !== 'correction', up = m.state === 'uptrend' || m.state === 'pressure'
    return { state: m.state, daysInRally: on ? m.day : null, day1Bar: on ? m.day1 : null, rallyLow: on ? m.low : null, rallyLowBar: on ? m.lowBar : null, ftdBar: up ? m.ftd : null,
      high: m.high, distributionCount: m.dist.length, distributionBars: m.dist.slice(), lastChange: m.changed, ...e,
      signalLow: up && m.ftd !== null ? m.low : null, signalLowBar: up && m.ftd !== null ? m.lowBar : null, newCount: null, bare: { low: m.low, bar: m.lowBar } } })
}
/** `on` and `off` by their definition: bar i is on when some follow-through day at or before it has had no low under its own rally
 *  low since, the latest such day being the one that counts; off on the bar that low came. */
function cycleSignal(S, M, i) {
  const at = M.slice(0, i + 1).map((m) => m.ftd).lastIndexOf(true)
  if (at < 0) return { on: false, off: false }
  const under = times(i - at, (k) => at + 1 + k).filter((k) => S.high[k] !== null && S.close[k] !== null && S.low[k] !== null && S.low[k] < M[at].rallyLow)
  return { on: under.length === 0, off: under[0] === i }
}
/** exit 'rallyLow', from its definition over the cycle's own answers: each follow-through day starts a signal, which ends on the
 *  first bar whose low is under its rally low, or where the next follow-through day takes over. */
function marketCycleHeld(S, o) {
  const O = { distPct: 0.2, distLen: 25, distGain: 5, distMax: 6, ...o }, M = marketCycle(S, o), whole = (i) => S.high[i] !== null && S.low[i] !== null && S.close[i] !== null, starts = times(S.n, (i) => i).filter((i) => M[i].ftd)
  let state = 'uptrend', changed = null
  return M.map((m, i) => {
    const { bare, ...bared } = m, said = { ...bared, ...cycleSignal(S, M, i) }, at = last(starts.filter((k) => k <= i)), low = at === undefined ? null : M[at].rallyLow
    const cut = at === undefined ? -1 : times(i - at, (k) => at + 1 + k).findIndex((k) => whole(k) && S.low[k] < low), on = at !== undefined && cut < 0, ends = cut >= 0 && at + 1 + cut === i
    const dist = on ? times(i - at, (k) => at + 1 + k).filter((d) => M[d].distDay && times(i - d + 1, (k) => d + k).every((k) => !whole(k) || (k - d < O.distLen && S.close[k] < S.close[d] * (1 + O.distGain / 100)))) : m.distributionBars
    const was = state; state = !on ? m.state : dist.length >= O.distMax ? 'pressure' : 'uptrend'; if (state !== was) changed = i
    if (!on) return { ...said, state, lastChange: changed, ...(ends ? { correction: true, failed: true } : {}) }
    const count = m.state === 'correction' || m.state === 'rally'
    return { ...said, state, lastChange: changed, daysInRally: M[at].daysInRally + times(i - at, (k) => at + 1 + k).filter(whole).length, day1Bar: M[at].day1Bar, rallyLow: low, rallyLowBar: M[at].rallyLowBar, ftdBar: at,
      distributionCount: dist.length, distributionBars: dist, correction: false, failed: false, lapsed: false, recovered: false, pressure: state === 'pressure' && was !== 'pressure', signalLow: low, signalLowBar: M[at].rallyLowBar,
      newCount: count ? { state: m.state, daysInRally: m.daysInRally, day1Bar: m.day1Bar, rallyLow: bare.low, rallyLowBar: bare.bar, correction: m.correction, day1: m.day1, failed: m.failed && !m.correction, lapsed: m.lapsed } : null } })
}
const cycleSaid = (S, o) => marketCycle(S, o).map(({ bare, ...said }, i, M) => ({ ...said, ...cycleSignal(S, M, i) }))

// ── bases: the shape rules, then the newest base's life
function baseFrom(S, P, e, wk, o) {                                                       // the base from the peak at P, read over the bars to e
  const weeks = (w) => Math.round(w * wk), len = e - P + 1, H = S.high[P]
  const lowOf = (a, b) => { let at = -1; for (let q = a; q <= b; q++) if (S.low[q] !== null && (at < 0 || S.low[q] < S.low[at])) at = q; return at }          // the first of equals
  const highOf = (a, b, lastOf) => { let at = -1; for (let q = a; q <= b; q++) if (S.high[q] !== null && (at < 0 || S.high[q] > S.high[at] || (lastOf && S.high[q] === S.high[at]))) at = q; return at }
  if (len < weeks(Math.min(o.flatWeeks, o.cupWeeks))) return null
  const li = lowOf(P + 1, e), pi = lowOf(Math.max(0, P - weeks(o.priorWeeks)), P - 1)
  if (li < 0 || pi < 0 || !(H / S.low[pi] - 1 >= o.priorGain / 100)) return null
  const L = S.low[li], depth = 100 * (H - L) / H, base = { start: P, low: L, lowIndex: li, depth }
  if (depth >= o.cupDepth[0] && depth <= o.cupDepth[1] && len >= weeks(o.cupWeeks)) {
    const ri = highOf(li + 1, e, true)
    if (ri >= 0 && e - ri + 1 >= weeks(o.handleWeeks)) {
      const R = S.high[ri], hi = lowOf(ri + 1, e)
      if (hi >= 0 && 100 * (R - S.low[hi]) / R <= o.handleDepth && S.low[hi] >= L + (H - L) / 2) return { ...base, kind: 'cup-handle', pivot: R, mid: ri, shape: [[P, H], [li, L], [ri, R], [hi, S.low[hi]]] }
    }
    if (li - P > weeks(1)) {
      const a = lowOf(P + 1, li - Math.max(1, weeks(1)))
      if (a >= 0 && L <= S.low[a] && L >= 0.95 * S.low[a]) {
        const mi = highOf(a + 1, li - 1)
        if (mi >= 0 && (S.high[mi] - S.low[a]) / (H - S.low[a]) >= 0.4 && highOf(mi + 1, e) >= 0 && !(S.high[highOf(mi + 1, e)] > S.high[mi])) return { ...base, kind: 'double-bottom', pivot: S.high[mi], mid: mi, shape: [[P, H], [a, S.low[a]], [mi, S.high[mi]], [li, L]] }
      }
    }
  }
  return depth <= o.flatDepth && len >= weeks(o.flatWeeks) ? { ...base, kind: 'flat', pivot: H, mid: null, shape: [] } : null
}
function bases(S, wk, opts) {
  const o = { flatWeeks: 5, flatDepth: 15, cupWeeks: 7, cupDepth: [12, 35], handleWeeks: 1, handleDepth: 12, priorGain: 20, priorWeeks: 26, maxWeeks: 40, ...opts }, most = Math.round(o.maxWeeks * wk)
  let cur = null, from = 0
  const ended = []                                                                        // the bases a newer one took the place of, oldest first
  return times(S.n, (i) => {
    const e = i - 1, c = S.close[i]; let breakout = false
    if (e >= 1) {
      // the tops no later bar has reached, newest first; the last of them is the window's highest high
      const seen = times(Math.min(most, e + 1), (k) => e - k).filter((q) => S.high[q] !== null && S.high.slice(q + 1, e + 1).every((v) => v === null || v < S.high[q]))
      const top = last(seen), tops = seen.filter((q) => q !== top && (back(S.high, q, 1) === null || S.high[q] >= S.high[q - 1]))
      let found = null
      if (top !== undefined) for (const P of [top, ...tops.reverse()].filter((q) => q >= from).slice(0, 7)) if (!found) found = baseFrom(S, P, e, wk, o)
      if (found && cur && cur.status === 'forming' && cur.kind !== 'flat' && found.kind === 'flat' && found.start === cur.start) found = null
      if (found && cur && found.start !== cur.start) ended.push({ kind: cur.kind, status: cur.status === 'forming' ? 'replaced' : cur.status, start: cur.start, end: cur.end, pivot: cur.pivot, depth: cur.depth,
        length: cur.end - cur.start + 1, weeks: (cur.end - cur.start + 1) / wk, low: cur.low, lowIndex: cur.lowIndex, mid: cur.mid, breakoutBar: cur.breakoutBar })
      if (found) cur = { ...found, status: 'forming', end: e, breakoutBar: null }
      else if (cur && cur.status === 'forming') { if (e - cur.start + 1 > most || (S.close[e] !== null && S.close[e] < cur.low)) cur.status = 'failed'; else cur.end = e }
      if (cur && cur.status === 'forming' && c !== null) {
        if (c > cur.pivot) { cur.status = 'breakout'; cur.breakoutBar = i; from = i; breakout = true } else if (!found && c < cur.low) cur.status = 'failed'
      }
    }
    if (!cur) return { kind: null, status: null, age: null, start: null, end: null, pivot: null, depth: null, length: null, weeks: null, low: null, lowIndex: null, mid: null, points: [], breakout: false, breakoutBar: null, past: [] }
    const length = cur.end - cur.start + 1, tail = S.close[cur.end]
    const points = cur.kind === 'flat' ? [[cur.start, cur.pivot], [cur.end, cur.pivot], [cur.end, cur.low], [cur.start, cur.low]] : [...cur.shape, ...(tail !== null && cur.end > last(cur.shape)[0] ? [[cur.end, tail]] : [])]
    return { kind: cur.kind, status: cur.status, age: cur.status === 'forming' ? 0 : i - cur.end, start: cur.start, end: cur.end, pivot: cur.pivot, depth: cur.depth, length, weeks: length / wk, low: cur.low, lowIndex: cur.lowIndex, mid: cur.mid, points, breakout, breakoutBar: cur.breakoutBar,
      past: ended.slice(-20).reverse().map((b) => ({ ...b, age: i - b.end })) } })
}

// ── chart patterns off alternating swings
const lineAt = (a, b, x) => a.price + (b.price - a.price) * (x - a.index) / (b.index - a.index)
const apart = (a, b, of) => 100 * Math.abs(a - b) / of
function reversalOf(sw, tol) {
  const n = sw.length, z = last(sw); if (n < 4) return null
  const top = z.isHigh, s = top ? 1 : -1, q = sw.slice(-6), P = (k) => q[q.length - k], v = (k) => P(k).price      // 1 is the newest swing
  const kind = (up, dn) => ({ kind: top ? up : dn, bias: top ? 'bearish' : 'bullish', top })
  if (n >= 5 && 100 * s * (v(3) - v(5)) / v(3) >= tol && 100 * s * (v(3) - v(1)) / v(3) >= tol && apart(v(5), v(1), v(3)) <= tol)
    return { ...kind('head-shoulders', 'inverse-head-shoulders'), pts: q.slice(-5), neck: [P(4), P(2)], beyond: v(3), height: Math.abs(v(3) - lineAt(P(4), P(2), P(3).index)) }
  const flat = (at, price) => [{ index: at, price }, { index: at + 1, price }], extreme = (xs, out) => s * (out ? Math.max : Math.min)(...xs.map((x) => s * x))
  if (n >= 6) {
    const t = [v(5), v(3), v(1)], d = [v(4), v(2)], far = extreme(t, true), near = extreme(t, false), neck = extreme(d, false), shallow = extreme(d, true)
    if (apart(far, near, far) <= tol && 100 * s * (near - shallow) / near >= tol && s * (neck - v(6)) > 0) return { ...kind('triple-top', 'triple-bottom'), pts: q.slice(-5), neck: flat(P(4).index, neck), beyond: far, height: Math.abs(far - neck) }
  }
  const near = extreme([v(3), v(1)], false), far = extreme([v(3), v(1)], true)
  if (apart(v(1), v(3), v(3)) <= tol && 100 * s * (near - v(2)) / near >= tol && s * (v(2) - v(4)) > 0) return { ...kind('double-top', 'double-bottom'), pts: q.slice(-3), neck: flat(P(2).index, v(2)), beyond: far, height: Math.abs(far - v(2)) }
  return null
}
function closingLines(sw, tol) {
  if (sw.length < 5) return null
  const q = sw.slice(-5), flat = tol / 2, [a, b] = [q[0].index, q[4].index]; if (apart(q[2].price, lineAt(q[0], q[4], q[2].index), q[2].price) > flat) return null
  const [up, lo] = q[0].isHigh ? [[q[0], q[4]], [q[1], q[3]]] : [[q[1], q[3]], [q[0], q[4]]], gap = (x) => lineAt(...up, x) - lineAt(...lo, x), mid = (lineAt(...up, b) + lineAt(...lo, b)) / 2
  if (!(b > a) || !(mid > 0) || !(gap(b) > 0) || !(gap(b) < gap(a))) return null
  const drift = (l) => { const d = 100 * (l[1].price - l[0].price) / (l[1].index - l[0].index) * (b - a) / mid; return Math.abs(d) < flat ? 0 : Math.sign(d) }, k = `${drift(up)},${drift(lo)}`
  const named = { '0,1': ['ascending-triangle', 'bullish'], '-1,0': ['descending-triangle', 'bearish'], '-1,1': ['symmetrical-triangle', 'neutral'], '1,1': ['rising-wedge', 'bearish'], '-1,-1': ['falling-wedge', 'bullish'] }[k]
  return named ? { kind: named[0], bias: named[1], pts: q, up, lo, height: gap(a) } : null
}
function chartPatterns(S, left, right, tol) {
  let sw = [], rev = null, con = null, newest = null; const done = { rev: '', con: '' }, id = (p) => `${p.kind}|${p.pts[0].index}`
  const draw = (p, i, x) => { const lines = (p.neck ? [p.neck] : [p.up, p.lo]).map((l) => ({ x1: l[0].index, y1: l[0].price, x2: i, y2: lineAt(...l, i) }))
    return { kind: p.kind, bias: p.bias, status: x ? 'confirmed' : 'forming', dir: x ? x.dir : null, start: p.pts[0].index, end: last(p.pts).index, bar: x ? i : null, target: x ? x.target : null,
      neckline: p.neck ? lines[0].y2 : null, upper: p.neck ? null : lines[0].y2, lower: p.neck ? null : lines[1].y2, points: p.pts.map((s) => ({ ...s })), lines } }
  return times(S.n, (i) => {
    const j = i - right, confirmed = [], c = S.close[i]; let moved = false
    const order = sw.length && last(sw).isHigh ? [false, true] : [true, false]
    for (const up of order) {
      const a = up ? S.high : S.low; if (j < 0 || !isPivot(a, j, left, right, up)) continue
      const s = { index: j, price: a[j], isHigh: up }, z = last(sw)
      if (!z || z.isHigh !== up) { sw = [...sw, s].slice(-8); moved = true } else if (up ? s.price > z.price : s.price < z.price) { sw = [...sw.slice(0, -1), s]; moved = true }
    }
    if (moved) { const r = reversalOf(sw, tol), k = closingLines(sw, tol); if (r && id(r) !== done.rev) rev = r; con = k && id(k) !== done.con ? k : null }
    if (c !== null && rev) {
      const n = lineAt(...rev.neck, i), s = rev.top ? 1 : -1, end = last(rev.pts).index
      if (s * (n - c) > 0) { newest = draw(rev, i, { dir: rev.top ? 'down' : 'up', target: n - s * rev.height }); confirmed.push(newest); done.rev = id(rev); rev = null }
      else if (s * (c - rev.beyond) > 0 || i - end > Math.max(20, 2 * (end - rev.pts[0].index))) rev = null
    }
    if (c !== null && con) {
      const u = lineAt(...con.up, i), l = lineAt(...con.lo, i)
      if (!(u > l)) con = null
      else if (c > u || c < l) { newest = draw(con, i, c > u ? { dir: 'up', target: u + con.height } : { dir: 'down', target: l - con.height }); confirmed.push(newest); done.con = id(con); con = null }
    }
    return { confirmed, forming: [rev, con].filter(Boolean).map((p) => draw(p, i)), last: newest } })
}

/** The bars as named columns, a missing price in any part leaving its average missing. */
export function columnsOf(bars) {
  const col = (k) => bars.map((b) => num(b[k])), [open, high, low, close, volume] = ['o', 'h', 'l', 'c', 'v'].map(col)
  const avg = (...cs) => open.map((_, i) => (cs.some((c) => c[i] === null) ? null : add(cs.map((c) => c[i])) / cs.length))
  const time = bars.map((b) => b.t * 1000), gaps = time.slice(1, 40).map((t, i) => t - time[i]), step = Math.min(...gaps), daily = !(step < 0.8 * 86400000)
  const S = { n: bars.length, open, high, low, close, volume, time, daily, weekly: daily && step >= 3 * 86400000 && Number.isFinite(step), hl2: avg(high, low), hlc3: avg(high, low, close), ohlc4: avg(open, high, low, close), session: time.map((t) => sessionOf(t, daily)) }
  // the four series every program sets (`helperReferenceKit.js` PRE)
  S.x = sma(close, 4); S.g = close.map((c, i) => (i % 41 === 37 ? null : c)); S.ev = close.map((c, i) => Number((c ?? 0) > (open[i] ?? 0) && i % 3 !== 0)); S.never = close.map(() => 0)
  S.big = Math.max(0, ...high.map((v) => v ?? 0), ...close.map((v) => v ?? 0))
  return S
}

// ── THE CASES: a helper, the expressions asked of it, and the reference's columns. `abs` is how far a value that is a small
//    difference of large ones may stand from the reference, given the largest price (rounding of a double, never a rule).
const js = (name, list) => Object.fromEntries(list.map((a) => [a, `bar.ta.${name}(${a})`]))
/** A one-source helper over lengths and sources: 'close', a helper's output, a series with holes, a built-in average, a level. */
function windowed(name, ref, lens, { abs = null, srcs = ['close', 'x', 'g', 'hl2'], tail = '' } = {}) {
  const asks = []
  for (const s of srcs) for (const n of lens) asks.push([`'${s}', ${n}${tail}`, s, n])
  asks.push([`5.5, ${lens[lens.length - 1]}${tail}`, 5.5, lens[lens.length - 1]])
  return { id: name, js: js(name, asks.map((a) => a[0])), abs, ref: (S) => Object.fromEntries(asks.map(([k, s, n]) => [k, ref(typeof s === 'number' ? Object.assign(times(S.n, () => s), { level: true }) : S[s], n, S)])) }
}
/** A helper whose asks are listed one by one: {arguments: S => column}. */
const asked = (name, refs, abs = null) => ({ id: name, js: js(name, Object.keys(refs)), abs, ref: (S) => Object.fromEntries(Object.entries(refs).map(([k, f]) => [k, f(S)])) })
const rows = (cols, keys) => (S) => { const o = cols(S); return times(S.n, (i) => Object.fromEntries(keys.map((k) => [k, o[k][i]]))) }
const LENS = [1, 2, 5, 14, 30]
const price = (S) => 1e-12 * S.big

export const WINDOWS = [
  windowed('sma', sma, LENS), windowed('wma', wma, LENS), windowed('sum', (a, n) => over(a, n, add), LENS), windowed('hma', hma, [2, 3, 9, 16, 14, 21]),
  windowed('vwma', (a, n, S) => vwma(a, S.volume, n), LENS), windowed('highest', highest, LENS), windowed('lowest', lowest, LENS),
  windowed('stdev', stdev, LENS, { abs: price }), windowed('variance', variance, LENS, { abs: (S) => 1e-14 * S.big ** 2 }), windowed('dev', dev, LENS, { abs: price }),
  windowed('median', median, LENS), windowed('percentile', (a, n) => percentile(a, n, 35), LENS, { tail: ', 35' }), windowed('percentrank', percentrank, [1, 2, 5, 14, 30]),
  windowed('linreg', (a, n) => linreg(a, n, 0), LENS), windowed('zscore', zscore, [2, 5, 14, 30], { abs: () => 1e-7 }),
  windowed('change', change, [0, 1, 3], { abs: price }), windowed('mom', change, [1, 3, 14], { abs: price }), windowed('roc', roc, [1, 3, 14], { abs: () => 1e-9 }),
  windowed('cmo', cmo, LENS, { abs: () => 1e-7 }), windowed('cog', (a, n) => over(a, n, (w) => (add(w) === 0 ? null : -add(w.slice().reverse().map((v, k) => v * (k + 1))) / add(w))), LENS),
  windowed('range', (a, n) => over(a, n, (w) => sorted(w)[n - 1] - sorted(w)[0]), LENS), windowed('highestbars', (a, n) => barsTo(a, n, (w) => Math.max(...w)), LENS), windowed('lowestbars', (a, n) => barsTo(a, n, (w) => Math.min(...w)), LENS),
  windowed('rising', (a, n) => streak(a, n, 1), [1, 2, 3]), windowed('falling', (a, n) => streak(a, n, -1), [1, 2, 3]), windowed('alma', (a, n) => alma(a, n, 0.85, 6), LENS),
  windowed('bbw', (a, n) => width(bb(a, n, 2), 100), LENS, { abs: () => 1e-9 }),
  asked('bb', Object.fromEntries([['close', 1, 2], ['close', 20, 2], ['x', 5, 1.5], ['g', 14, 3]].map(([s, n, m]) => [`'${s}', ${n}, ${m}`, rows((S) => bb(S[s], n, m), ['basis', 'upper', 'lower'])]))),
  asked('swma', Object.fromEntries(['close', 'x', 'g'].map((s) => [`'${s}'`, (S) => over(S[s], 4, (w) => (w[0] + 2 * w[1] + 2 * w[2] + w[3]) / 6)]))),
  asked('correlation', { "'close', 'volume', 14": (S) => correlation(S.close, S.volume, 14), "'close', 'x', 5": (S) => correlation(S.close, S.x, 5), "'high', 'low', 30": (S) => correlation(S.high, S.low, 30), "'g', 'open', 2": (S) => correlation(S.g, S.open, 2), "'close', 3, 5": (S) => S.close.map(() => null), "'close', 'open', 1": (S) => S.close.map(() => null) }, () => 1e-6),
  { ...asked('linreg', { "'close', 14, 1": (S) => linreg(S.close, 14, 1), "'x', 5, 4": (S) => linreg(S.x, 5, 4), "'close', 20, -3": (S) => linreg(S.close, 20, -3) }), id: 'linreg with an offset' },
  { ...asked('percentile', { "'close', 14, 0": (S) => lowest(S.close, 14), "'close', 14, 100": (S) => highest(S.close, 14), "'volume', 25, 50": (S) => percentile(S.volume, 25, 50) }), id: 'percentile at its ends' },
  asked('stoch', { 1: (S) => stoch(S, 1), 5: (S) => stoch(S, 5), 14: (S) => stoch(S, 14) }, () => 1e-7), asked('wpr', { 1: (S) => wpr(S, 1), 5: (S) => wpr(S, 5), 14: (S) => wpr(S, 14) }, () => 1e-7),
  asked('cci', { 2: (S) => cci(S, 2), 5: (S) => cci(S, 5), 20: (S) => cci(S, 20) }, () => 1e-6), asked('mfi', { '': (S) => mfi(S, 14), 1: (S) => mfi(S, 1), 5: (S) => mfi(S, 5) }, () => 1e-9),
  asked('adr', { '': (S) => adr(S, 20), 1: (S) => adr(S, 1), 5: (S) => adr(S, 5) }, () => 1e-9),
  asked('ichimoku', { '': rows((S) => ichimoku(S, 9, 26, 52), ['conversion', 'base', 'spanA', 'spanB', 'lagging']), '1, 2, 3': rows((S) => ichimoku(S, 1, 2, 3), ['conversion', 'base', 'spanA', 'spanB', 'lagging']) }),
]

export const RECURSIVE = [
  windowed('ema', ema, LENS), windowed('rma', rma, LENS), windowed('rsi', rsi, [1, 2, 5, 14, 30], { abs: () => 1e-7 }), windowed('tsi', (a) => tsi(a, 13, 25), [13], { tail: ', 25', abs: () => 1e-7 }),
  asked('tr', { '': (S) => trueRange(S, true) }, price), asked('atr', Object.fromEntries(LENS.map((n) => [n, (S) => atr(S, n)])), price), asked('obv', { '': obv }),
  asked('macd', { "'close'": rows((S) => macd(S.close, 12, 26, 9), ['macd', 'signal', 'hist']), "'x', 3, 7, 4": rows((S) => macd(S.x, 3, 7, 4), ['macd', 'signal', 'hist']), "'g', 2, 5, 1": rows((S) => macd(S.g, 2, 5, 1), ['macd', 'signal', 'hist']) }, price),
  asked('dmi', { '': rows((S) => dmi(S, 14, 14), ['plus', 'minus', 'adx']), '5': rows((S) => dmi(S, 5, 5), ['plus', 'minus', 'adx']), '7, 3': rows((S) => dmi(S, 7, 3), ['plus', 'minus', 'adx']), '1, 1': rows((S) => dmi(S, 1, 1), ['plus', 'minus', 'adx']) }, () => 1e-6),
  asked('kc', { "'close'": rows((S) => kc(S, S.close, 20, 2, true), ['basis', 'upper', 'lower']), "'hlc3', 5, 1.5, false": rows((S) => kc(S, S.hlc3, 5, 1.5, false), ['basis', 'upper', 'lower']), "'x', 1, 1": rows((S) => kc(S, S.x, 1, 1, true), ['basis', 'upper', 'lower']) }),
  asked('kcw', { "'close'": (S) => kcw(S, 20, 2, true), "'close', 5, 1, false": (S) => kcw(S, 5, 1, false) }, () => 1e-9),
  asked('supertrend', { '': (S) => supertrend(S, 3, 10), '1.5, 4': (S) => supertrend(S, 1.5, 4), '2, 1': (S) => supertrend(S, 2, 1) }),
  asked('sar', { '': (S) => sar(S, 0.02, 0.2), '0.05, 0.3': (S) => sar(S, 0.05, 0.3), '0.2, 0.2': (S) => sar(S, 0.2, 0.2) }),
]

const devAbs = (S) => 1e-7 * S.big                                                       // a deviation out of a difference of squares: half a double's digits
export const EVENTS = [
  asked('vwap', { '': (S) => vwap(S, S.hlc3, newPeriod(S, 'D')), ...Object.fromEntries(['W', 'M', 'Q', 'Y'].map((u) => [`'close', '${u}'`, (S) => vwap(S, S.close, sumPeriod(S, u))])), "'x', 'ev'": (S) => vwap(S, S.x, fired(S.ev)), "'hlc3', 'never'": (S) => S.close.map(() => null) }),
  asked('vwapBands', Object.fromEntries([["'hlc3', 'W', 2", 'hlc3', 'W', 2], ["'close', 'ev'", 'close', null, 1]].map(([k, s, u, m]) => [k, (S) => { const on = u ? newPeriod(S, u) : fired(S.ev), v = vwap(S, S[s], on), hi = vwapBand(S, S[s], on, m), lo = vwapBand(S, S[s], on, -m); return v.map((x, i) => ({ vwap: x, upper: hi[i], lower: lo[i] })) }])), devAbs),
  asked('avwap', { 0: (S) => vwap(S, S.hlc3, S.close.map((_, i) => i === 0)), "10, 'close'": (S) => vwap(S, S.close, S.close.map((_, i) => i === 10)) }),
  asked('cum', { "'volume'": (S) => since(S.close.map((_, i) => i === 0), S.volume, add), "'x'": (S) => since(S.close.map((_, i) => i === 0), S.x, add) }),
  asked('sumSince', { "'ev', 'close'": (S) => since(fired(S.ev), S.close, add), "'never', 'close'": (S) => S.close.map(() => null) }),
  asked('highestSince', { "'ev'": (S) => since(fired(S.ev), S.high, (v) => Math.max(...v)), "'ev', 'x'": (S) => since(fired(S.ev), S.x, (v) => Math.max(...v)) }),
  asked('lowestSince', { "'ev'": (S) => since(fired(S.ev), S.low, (v) => Math.min(...v)), "'ev', 'close'": (S) => since(fired(S.ev), S.close, (v) => Math.min(...v)) }),
  asked('barssince', { "'ev'": (S) => barssince(fired(S.ev)), "'never'": (S) => S.close.map(() => null) }),
  asked('valuewhen', Object.fromEntries([0, 1, 4].map((n) => [`'ev', 'close', ${n}`, (S) => valuewhen(fired(S.ev), S.close, n)]))),
  ...['crossover', 'crossunder', 'cross'].map((name) => asked(name, Object.fromEntries([["'close', 'x'", 'close', 'x'], ["'x', 'open'", 'x', 'open'], ["'close', 'g'", 'close', 'g'], ["'close', 21", 'close', 21], ["100, 'close'", 100, 'close']].map(([k, a, b]) => [k, (S) => {
    const A = level(S, S[a] ?? a), B = level(S, S[b] ?? b), up = crossed(A, B, true), dn = crossed(A, B, false); return up.map((u, i) => (name === 'crossover' ? u : name === 'crossunder' ? dn[i] : u || dn[i])) }])))),
  asked('pivothigh', { 3: (S) => pivot(S.high, 3, 3, true), '2, 5': (S) => pivot(S.high, 2, 5, true), "4, 1, 'x'": (S) => pivot(S.x, 4, 1, true), '0, 0': (S) => S.high, '0, 2': (S) => pivot(S.high, 0, 2, true) }),
  asked('pivotlow', { 3: (S) => pivot(S.low, 3, 3, false), '2, 5': (S) => pivot(S.low, 2, 5, false), "4, 1, 'g'": (S) => pivot(S.g, 4, 1, false) }),
  asked('support', { 1: (S) => nearest(S, 1, false), 5: (S) => nearest(S, 5, false) }), asked('resistance', { 1: (S) => nearest(S, 1, true), 5: (S) => nearest(S, 5, true) }),
  asked('zigzag', { '': (S) => zigzag(S, 5), 1.5: (S) => zigzag(S, 1.5) }),
  asked('pivotPoints', { '': (S) => pivotPoints(S, 'traditional', 'D'), "'classic', 'W'": (S) => pivotPoints(S, 'classic', 'W'), "'fibonacci', 'M'": (S) => pivotPoints(S, 'fibonacci', 'M'), "'camarilla', 'Q'": (S) => pivotPoints(S, 'camarilla', 'Q'), "'traditional', 'Y'": (S) => pivotPoints(S, 'traditional', 'Y') }),
  asked('periodReturn', Object.fromEntries(['W', 'M', 'Q', 'Y'].map((u) => [`'${u}'`, (S) => periodReturn(S, u)])), () => 1e-9),
  asked('rvol', { '': (S) => rvol(S, S.daily ? 50 : 20), 3: (S) => rvol(S, 3), 7: (S) => rvol(S, 7) }),
]

const DIV = { left: 5, right: 5, minBars: 5, maxBars: 60, on: 'price' }
export const STRUCTURES = [
  asked('eventStats', { "'ev'": (S) => eventStats(S, fired(S.ev), 5), "'ev', 1": (S) => eventStats(S, fired(S.ev), 1), "'never'": (S) => eventStats(S, fired(S.never), 5),
    "'ev', 5, { base: 'before' }": (S) => eventStats(S, fired(S.ev), 5, (j) => j - 1), "'ev', 0, { base: 'before' }": (S) => eventStats(S, fired(S.ev), 0, (j) => j - 1), "'ev', 5, { base: 'event' }": (S) => eventStats(S, fired(S.ev), 5) }, () => 1e-8),
  asked('seasonality', { '': (S) => seasonality(S, 'month'), "'quarter'": (S) => seasonality(S, 'quarter'), "'weekday'": (S) => seasonality(S, 'weekday') }, () => 1e-8),
  asked('volumeProfile', { '': (S) => volumeProfile(S, 100, 24, 70), '20, 7, 50': (S) => volumeProfile(S, 20, 7, 50) }, () => 1e-9),
  asked('swings', { '': (S) => swingsBy(S, 5, 5).map((l) => namedSwings(l).reverse().slice(0, 20)), '2, 1, 3': (S) => swingsBy(S, 2, 1).map((l) => namedSwings(l).reverse().slice(0, 3)) }),
  asked('structure', { '': (S) => structure(S, 5, 5), '2, 1': (S) => structure(S, 2, 1) }), asked('orderBlocks', { '3, 2, 6, 1.5': (S) => orderBlocks(S, 3, 2, 6, 1.5), '': (S) => orderBlocks(S, 5, 5, 10), '2, 1, 3': (S) => orderBlocks(S, 2, 1, 3) }),
  asked('fvg', { '': (S) => fvg(S, 0, 10), '0.5, 2': (S) => fvg(S, 0.5, 2) }, () => 1e-9),
  asked('divergence', { "'x'": (S) => divergence(S, S.x, DIV), "'x', { left: 2, right: 3, minBars: 1, maxBars: 30, on: 'osc' }": (S) => divergence(S, S.x, { left: 2, right: 3, minBars: 1, maxBars: 30, on: 'osc' }), "'g', { left: 2 }": (S) => divergence(S, S.g, { ...DIV, left: 2, right: 2 }) }),
  asked('chartPatterns', { '': (S) => chartPatterns(S, 5, 5, 3), '2, 2, 6': (S) => chartPatterns(S, 2, 2, 6) }, price),
  asked('marketCycle', (() => { const FAST = { pct: 4, highLen: 30, minDay: 2, maxDay: 6, gain: 0.5, distMax: 3, distLen: 9 }, js = (o) => (Object.keys(o).length ? `{ ${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(', ')} }` : '')
    const held = (o) => js({ ...o, exit: "'rallyLow'" }), LOOSE = { pct: 3, volume: false }, SHORT = { pct: 3, highLen: 12, minDay: 2, gain: 0.5, volume: false, distMax: 2 }
    return { ...Object.fromEntries([{}, FAST, LOOSE].map((o) => [js(o), (S) => cycleSaid(S, o)])), ...Object.fromEntries([{}, FAST, LOOSE, SHORT].map((o) => [held(o), (S) => marketCycleHeld(S, o)])) } })()),
  asked('bases', { '': (S) => bases(S, S.weekly ? 1 : 5, {}), '{ flatWeeks: 2, flatDepth: 20, cupWeeks: 3, cupDepth: [8, 50], priorGain: 5, priorWeeks: 6, maxWeeks: 12 }': (S) => bases(S, S.weekly ? 1 : 5, { flatWeeks: 2, flatDepth: 20, cupWeeks: 3, cupDepth: [8, 50], priorGain: 5, priorWeeks: 6, maxWeeks: 12 }) }, () => 1e-9),
]

// ── a higher timeframe's swings: the asks by timeframe, and their columns from the chart (`S`) and the periods beside it
const HIGHER_ASKS = [["'hx'", 'hx', {}], ["'hx', L", 'hx', { left: 2, right: 1, minBars: 1, maxBars: 40 }], ["'hx', O", 'hx', { left: 1, right: 2, minBars: 2, maxBars: 9, on: 'osc' }], ["'hc', L", 'hc', { left: 2, right: 1, minBars: 1, maxBars: 40 }]]
export const HIGHER = (tf) => [{ id: 'divergence tf', js: Object.fromEntries(HIGHER_ASKS.map(([k, s, o]) => [k, `bar.ta.divergence('${s}', ${JSON.stringify({ ...o, tf })})`])),
  ref: (S) => Object.fromEntries(HIGHER_ASKS.map(([k, s, o]) => [k, divergenceOn(S, S.rows, S.known, S.inside, S[s], { ...DIV, right: o.left || 5, ...o })])) }]
/** `columnsOf`, and what the higher timeframe adds; `start(ms)` gives a bar's {period, regular}. */
export function higherColumnsOf(bars, rows, start) {
  const S = columnsOf(bars), own = S.time.map(start)
  S.rows = rows; S.known = own.map((p) => rows.reduce((k, r, q) => (r.day < p.period ? q : k), -1))
  S.hx = S.known.map((k) => (k < 0 ? null : num(rows[k].v))); S.hc = S.known.map((k) => (k < 0 ? null : num(rows[k].c)))
  S.inside = (day, up) => { const all = times(S.n, (i) => i).filter((i) => own[i].period === day), reg = all.filter((i) => own[i].regular), a = up ? S.high : S.low
    const w = (reg.length ? reg : all).filter((i) => a[i] !== null); return w.length ? w.reduce((b, i) => ((up ? a[i] > a[b] : a[i] < a[b]) ? i : b)) : null }
  return S
}

// ── drift: the same helpers at the end of a long history, each over a short and a long window
const exact = (a) => { let s = 0, c = 0; return a.map((x) => { const t = s + x; c += Math.abs(s) >= Math.abs(x) ? (s - t) + x : (x - t) + s; s = t; return s + c }) }   // a compensated sum
const at200 = (name, ref, opts) => windowed(name, ref, [14, 200], { srcs: ['close'], ...opts })
/** A helper that walks its window afresh on every ask keeps nothing that could drift: asked now and then only (it is slow). */
const walks = (name, ref, opts) => ({ ...windowed(name, ref, [14, 50], { srcs: ['close'], ...opts }), walks: true })
export const LONG = [
  at200('sma', sma), at200('sum', (a, n) => over(a, n, add)), walks('wma', wma), walks('hma', hma), walks('vwma', (a, n, S) => vwma(a, S.volume, n)), at200('highest', highest), at200('lowest', lowest),
  walks('stdev', stdev, { abs: price }), walks('zscore', zscore, { abs: () => 1e-7 }), at200('median', median), at200('percentile', (a, n) => percentile(a, n, 80), { tail: ', 80' }), at200('percentrank', percentrank),
  walks('linreg', (a, n) => linreg(a, n, 0)), at200('ema', ema), at200('rma', rma), at200('rsi', rsi, { abs: () => 1e-7 }), walks('cmo', cmo, { abs: () => 1e-7 }), at200('rising', (a, n) => streak(a, n, 1)),
  { ...asked('correlation', { "'close', 'volume', 50": (S) => correlation(S.close, S.volume, 50) }, () => 1e-6), walks: true }, asked('mfi', { 14: (S) => mfi(S, 14) }, () => 1e-9), asked('atr', { 14: (S) => atr(S, 14) }, price),
  asked('dmi', { '': rows((S) => dmi(S, 14, 14), ['plus', 'minus', 'adx']) }, () => 1e-6), asked('macd', { "'close'": rows((S) => macd(S.close, 12, 26, 9), ['macd', 'signal', 'hist']) }, price),
  asked('supertrend', { '': (S) => supertrend(S, 3, 10) }), asked('sar', { '': (S) => sar(S, 0.02, 0.2) }), asked('zigzag', { '': (S) => zigzag(S, 5) }),
  asked('obv', { '': obv }), asked('cum', { "'volume'": (S) => exact(S.volume), "'close'": (S) => exact(S.close) }), asked('vwap', { "'close', 'Y'": (S) => { const on = newPeriod(S, 'Y'); return S.close.map((_, i) => (i % 500 && i !== S.n - 1 ? null : vwapTo(S, on, i))) } }),
]
const vwapTo = (S, on, i) => { let r = i; while (!on[r]) r -= 1; const p = S.close.slice(r, i + 1), v = S.volume.slice(r, i + 1); return add(p.map((x, k) => x * v[k])) / add(v) }

// ── the Deepvue layer's own forms (a pasted Deepvue program's `bar.ta`, `bar.prev` and another symbol's helpers)
const plus = (js0, ref, id) => ({ id, js: { v: js0 }, ref: (S) => ({ v: ref(S) }), abs: price })
const up = (S) => S.close.map((c, i) => (c ?? 0) > (S.open[i] ?? 0))
const soFar = (a, best) => a.map((_, i) => { const w = a.slice(0, i + 1).filter((v) => v !== null); return w.length ? best(...w) : null })
const hlcc4 = (S) => S.high.map((h, i) => ([h, S.low[i], S.close[i]].includes(null) ? null : (h + S.low[i] + 2 * S.close[i]) / 4))
const carried = (a) => a.map((_, i) => { let j = i; while (j >= 0 && a[j] === null) j -= 1; return j < 0 ? null : a[j] })
const other = [['sma', sma], ['ema', DV.ema], ['rma', DV.rma], ['smma', DV.rma], ['wma', wma], ['hma', DV.hma], ['rsi', DV.rsi], ['highest', highest], ['lowest', lowest], ['stdev', stdev], ['percentrank', percentrank]]
const whole = (S, fill) => Object.fromEntries(['open', 'high', 'low', 'close'].map((k) => [k, fill ? carried(S.spy[k]) : S.spy[k]]))
export const DEEPVUE = [
  // the ones whose answer is not a native script's
  ...['ema', 'rma', 'hma', 'rsi'].flatMap((name) => [5, 14, 21].map((n) => plus(`bar.ta.${name}('close', ${n})`, (S) => DV[name](S.close, n), `${name} ${n}`))),
  plus('bar.ta.atr(5)', (S) => DV.atr(S, 5), 'atr'), plus("bar.ta.tsi('close', 3, 7)", (S) => DV.tsi(S.close, 3, 7), 'tsi'), plus("bar.ta.kcw('close', 7)", (S) => DV.kcw(S, 7, 2, true), 'kcw'),
  plus("bar.ta.macd('close', 3, 7, 4)", rows((S) => DV.macd(S.close, 3, 7, 4), ['macd', 'signal', 'hist']), 'macd'), plus("bar.ta.kc('close', 7, 2)", rows((S) => DV.kc(S, S.close, 7, 2, true), ['basis', 'upper', 'lower']), 'kc'),
  plus('bar.ta.dmi(5, 3)', rows((S) => DV.dmi(S, 5, 3), ['plus', 'minus', 'adx']), 'dmi'), ...[1, 5].map((n) => plus(`bar.ta.supertrend(2, ${n})`, (S) => DV.supertrend(S, 2, n), `supertrend ${n}`)),
  plus("bar.ta.smma('close', 5)", (S) => DV.rma(S.close, 5), 'smma'), plus('bar.ta.barssince(bar.close > bar.open)', (S) => barssince(up(S)), 'barssince of a condition'),
  plus("bar.ta.barssince(bar.close > bar.open && bar.index % 5 === 0, 'mine')", (S) => barssince(up(S).map((v, i) => v && i % 5 === 0)), 'barssince with an id'),
  plus("bar.ta.valuewhen(bar.close > bar.open, 'close', 1)", (S) => valuewhen(up(S), S.close, 1), 'valuewhen of a condition'), plus('bar.ta.valuewhen(bar.close > bar.open, bar.high)', (S) => valuewhen(up(S), S.high, 0), 'valuewhen of a value'),
  plus("bar.ta.max('high')", (S) => soFar(S.high, Math.max), 'max'), plus('bar.ta.min(bar.low)', (S) => soFar(S.low, Math.min), 'min of a value'),
  plus("bar.ta.pivothigh('high', 3, 2)", (S) => pivot(S.high, 3, 2, true), 'pivothigh, source first'), plus("bar.ta.pivotlow('low', 2)", (S) => pivot(S.low, 2, 2, false), 'pivotlow, source first'),
  plus("bar.prev('close', 2)", (S) => S.close.map((_, i) => back(S.close, i, 2)), 'prev'), plus('bar.hlcc4', hlcc4, 'hlcc4'), plus("bar.ta.sma('hlcc4', 5)", (S) => sma(hlcc4(S), 5), 'sma of hlcc4'),
  plus('bar.ta.crossover(bar.close, bar.open)', (S) => crossed(S.close, S.open, true), 'crossover of two values'), plus('bar.ta.crossunder(bar.close, bar.open)', (S) => crossed(S.close, S.open, false), 'crossunder of two values'),
  ...['spy', 'exact'].flatMap((alias) => [
    plus(`bar.symbol('${alias}').close`, (S) => whole(S, alias === 'spy').close, `${alias} close`), plus(`bar.symbol('${alias}').ta.atr(5)`, (S) => DV.atr(whole(S, alias === 'spy'), 5), `${alias} atr`),
    ...other.map(([name, f]) => plus(`bar.symbol('${alias}').ta.${name}('close', 5)`, (S) => f(whole(S, alias === 'spy').close, 5), `${alias} ${name}`)),
  ]),
]
