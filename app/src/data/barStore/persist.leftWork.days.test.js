// (2026-12-30, review of #6923; the days and the slow database are the reviewer's) RANDOM DAYS ON A BOARD, THE LINE OF SAVES AGAINST NO LINE.
// Tickers changed, answers, rows warmed, presses, the page hidden and shown, a database that takes up to 2.7 s a write.
//   D1 (red first) the page goes away: every series ON A CHART is stored with the newest candle the page had, wherever it is without
//      the line (22 of the reviewer's 90 days had an older one: a newer save had lost to this page's own older one, landed late), and no
//      copy is older or shorter than without the line unless saves were let go; at most two saves run while the page is shown;
//      nothing waits for ever. (A chart that leaves a ticker while a save of it runs drops what came after that save's snapshot,
//      with and without the line; how much is chance. Those series, behind without the line too, are not compared.)
//      (Not "the same as without the line": there two saves of a series can run at once, and the newer one loses now and then.)
//   D2 (red first) a chart that rests: the same without the page ever going away
//   D3 NON-VACUITY: in these days saves waited, took places and were let go
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { TAIL_ENTRY_MAX_BARS } from '../../utils/historyPrepend'
import { keyOf, ACTION } from './types'
import { memClear } from '../../utils/barsMemCache'
import { __setPressLeftWorkForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
// (a small line: the real bound needs 200,000 waiting rows)
vi.mock('./saveLine', async (orig) => { const m = await orig(); return { ...m, createSaveLine: (o) => m.createSaveLine({ ...o, maxRows: 6000 }) } })

const T0 = Date.UTC(2026, 10, 10, 15, 0)
const seen = { charts: 0, waited: 0, letGo: 0, replaced: 0 }
let hadScheduler, doc
beforeEach(() => {
  memClear(); vi.useFakeTimers(); vi.setSystemTime(T0)
  hadScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => Promise.resolve() } })
  doc = { hidden: false, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
  vi.stubGlobal('document', doc)
})
afterEach(() => {
  if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', hadScheduler); else delete globalThis.scheduler
  vi.unstubAllGlobals(); vi.useRealTimers(); __setPressLeftWorkForTests(null)
})

const rng = (seed) => { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const settle = async () => { for (let i = 0; i < 25; i++) await Promise.resolve() }
const TFS = ['5', '15', '60', 'D'], STEP = { 5: 300, 15: 900, 60: 3600, D: 86400 }
/** `n` rows of `sym` that end at bucket `end` (a whole number of steps), the last one at version `ver` */
function rowsOf(sym, tf, n, end, ver) {
  const out = [], step = STEP[tf], base = 20 + sym.charCodeAt(1) % 7
  for (let i = n - 1; i >= 0; i--) {
    const k = end - i, c = Math.round((base + (k % 41) * 0.01 + (i === 0 ? ver * 0.01 : 0)) * 100) / 100
    out.push({ t: tf === 'D' ? new Date(k * 86400 * 1000).toISOString().slice(0, 10) : k * step, o: base, h: Math.max(base, c) + 0.02, l: Math.min(base, c) - 0.02, c, v: 1000 + (k % 13) + (i === 0 ? ver : 0) })
  }
  return out
}
/** one day on the board, drawn beforehand so that both runs live the same day */
function script(seed, steps) {
  const R = rng(seed), pick = (a) => a[Math.floor(R() * a.length)], ops = [], SYMS = 'ABCDEFGHIJKLMN'.split('').map((c, i) => `S${c}${String.fromCharCode(65 + i)}`)
  const end = {}, len = {}, ver = {}
  const grow = (k, tf) => {
    end[k] ??= Math.floor(T0 / 1000 / STEP[tf]); ver[k] ??= 0
    len[k] ??= tf === '5' && R() < 0.3 ? TAIL_ENTRY_MAX_BARS + 200 + Math.floor(R() * 300) : 60 + Math.floor(R() * 500)
    const r = R()
    if (r < 0.45) ver[k]++
    else if (r < 0.8) { end[k]++; len[k]++; ver[k] = 0 }
    else if (r < 0.9) len[k] += 40 + Math.floor(R() * 200)          // (older rows came)
    return { n: len[k], end: end[k], ver: ver[k] }
  }
  let board = [], shown = true
  const nCharts = 2 + Math.floor(R() * 3), tfs = Array.from({ length: nCharts }, () => pick(TFS)), slow = R() < 0.5
  for (let i = 0; i < steps; i++) {
    ops.push({ wait: pick(R() < 0.7 ? [0, 5, 20, 90, 300] : [700, 1600, 2600, 6000]) })
    const r = R()
    if (r < 0.34 && shown) {                                       // a new ticker on all charts
      const sym = pick(SYMS); board = tfs.map((tf) => [sym, tf]); ops.push({ board: [...board] }, { press: true })
      for (const [s, tf] of board) if (R() < 0.85) ops.push({ wait: pick([30, 80, 200]) }, { answer: [s, tf, grow(`${s}|${tf}`, tf)] })
    } else if (r < 0.52 && board.length) { const [s, tf] = pick(board); ops.push({ answer: [s, tf, grow(`${s}|${tf}`, tf)] }) }
    else if (r < 0.75) { const s = pick(SYMS), tf = pick(TFS); if (!board.some((b) => b[0] === s && b[1] === tf)) ops.push({ answer: [s, tf, grow(`${s}|${tf}`, tf)] }, R() < 0.8 ? { soon: [s, tf] } : { once: [s, tf] }) }
    else if (r < 0.9) ops.push({ press: true })
    else if (r < 0.94) { shown = !shown; ops.push(shown ? { show: true } : { hide: true }) }
  }
  if (!shown) ops.push({ show: true })
  return { ops, slow, seed }
}
/** the browser's database: one write at a time, each takes its time; the one merge rule (barsIDB): the newer save's rows win, older and newer rows of the other stay */
function disk(seed, slow, log) {
  const R = rng(seed ^ 0x5bd1e995), store = new Map(); let tail = Promise.resolve(), n = 0, most = 0, free = false
  const put = (kind, sym, tf, rows, opts) => {
    n++; if (!free && !doc.hidden) most = Math.max(most, n)
    log.push([kind, Date.now() - T0, sym, tf, rows.length, rows[0].t, rows.at(-1).t, rows.at(-1).c, JSON.stringify(opts ?? null)])
    const ms = slow ? 150 + R() * 2600 : 3 + R() * 30, at = Date.now()
    const p = tail.then(() => new Promise((r) => setTimeout(r, ms))).then(() => {
      const k = `${kind}|${sym}|${tf}`, cur = store.get(k), startedAt = opts?.startedAt
      if (!cur) store.set(k, { rows, savedAt: Date.now() })
      else {
        const curNewer = Number.isFinite(startedAt) && cur.savedAt > startedAt, a = curNewer ? cur.rows : rows, b = curNewer ? rows : cur.rows
        const have = new Set(a.map((x) => x.t)), merged = [...b.filter((x) => !have.has(x.t)), ...a].sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0))
        store.set(k, { rows: merged, savedAt: Date.now() })
      }
      n--
      return kind === 'hist' ? [rows[0], rows.at(-1)] : null
    })
    tail = p.catch(() => {})
    return p
  }
  return { store, put, most: () => most, setFree: (v) => { free = v } }
}
async function live(on, day) {
  vi.setSystemTime(T0); vi.clearAllTimers(); memClear(); __setPressLeftWorkForTests(on); doc.hidden = false
  const log = [], d = disk(day.seed, day.slow, log)
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) }), onBoard = new Map()
  let lastInput = -Infinity
  const io = {
    memPeekEntry: () => null, memPutMonotonic: (sym, tf, rows, opts) => { log.push(['mem', Date.now() - T0, sym, tf, rows.length, rows.at(-1).t, rows.at(-1).c, JSON.stringify(opts ?? null)]) },
    idbGet: async () => null, idbGetHistoryEntry: async () => null,
    idbPutMonotonic: (sym, tf, rows, opts) => d.put('tail', sym, tf, rows, opts), idbPutHistory: (sym, tf, rows, opts) => d.put('hist', sym, tf, rows, opts),
  }
  const persist = createPersist({ registry, io, device: null, idle: (fn) => { setTimeout(fn, 4) }, lastInput: () => lastInput, onScreen: (k) => onBoard.has(k) })
  const K = (s, tf) => keyOf({ sym: s, tf })
  for (const op of day.ops) {
    if (op.wait != null) await vi.advanceTimersByTimeAsync(op.wait)
    else if (op.press) lastInput = Date.now()
    else if (op.board) {
      const want = new Set(op.board.map(([s, tf]) => K(s, tf)))
      for (const [k, off] of [...onBoard]) if (!want.has(k)) { off(); onBoard.delete(k) }
      for (const k of want) if (!onBoard.has(k)) onBoard.set(k, persist.attach(k))
    } else if (op.answer) { const [s, tf, x] = op.answer; registry.dispatch(K(s, tf), { type: ACTION.REST_FULL, key: K(s, tf), payload: { ticker: s, tf, bars: rowsOf(s, tf, x.n, x.end, x.ver) } }) }
    else if (op.soon) persist.writeSoon(K(...op.soon))
    else if (op.once) persist.writeOnce(K(...op.once)).catch(() => {})
    else if (op.hide) { doc.hidden = true; d.setFree(true); persist.flush() }
    else if (op.show) { doc.hidden = false }
    await settle()
  }
  return { log, d, persist, registry, onBoard, K }
}
const stored = (d) => Object.fromEntries([...d.store].map(([k, v]) => [k, `${v.rows.length} ${v.rows[0].t} ${v.rows.at(-1).t} ${v.rows.at(-1).c} ${v.rows.at(-1).v}`]))
const boardOf = (w) => [...w.onBoard.keys()]

const LONG = 400000                                                // (longer than any day's saves take)
const after = async (w) => { await vi.advanceTimersByTimeAsync(LONG); await settle(); return stored(w.d) }
const keyOfStored = (w, k) => w.K(...k.split('|').slice(1))
/** the newest candle of a stored series, or of what the store itself holds: its time, close and volume */
const newest = (text) => text.split(' ').slice(2).join(' ')
const held = (w, k) => {
  const b = w.registry.peek(keyOfStored(w, k)).bars.at(-1)
  return `${k.endsWith('|D') && Number.isFinite(b.t) ? new Date(b.t * 1000).toISOString().slice(0, 10) : b.t} ${b.c} ${b.v}`
}
/** the series on charts whose stored copy lacks the newest candle the page had */
const behind = (w, copy) => Object.keys(copy).filter((k) => boardOf(w).includes(keyOfStored(w, k)) && newest(copy[k]) !== held(w, k)).map((k) => [k, copy[k], held(w, k)])
/** ...with the line, of those that do not without it. (An answer for a ticker that no chart was on is not saved again when a chart opens
 *  on it before its save's debounce has run out: with and without the line.) */
const worse = (off, sa, on, sb) => { const same = new Set(behind(off, sa).map(([k]) => k)); return behind(on, sb).filter(([k]) => !same.has(k)) }
/** the series whose copy is missing or older than without the line (a later candle, or a later state of the same one: its volume) */
const older = (without, line) => Object.keys(without).filter((k) => {
  if (!line[k]) return true
  const [n, , t, , v] = without[k].split(' '), [n2, , t2, , v2] = line[k].split(' ')
  return Number(n2) < Number(n) || t2 < t || (t2 === t && Number(v2) < Number(v))
})

describe('random days on a board: what is stored, with the line and without', () => {
  it.each(Array.from({ length: 60 }, (_, i) => 500 + i))('D1 day %i: the page goes away', async (seed) => {
    const day = script(seed, 60)
    const off = await live(false, day)
    doc.hidden = true; off.persist.flush()
    const sa = await after(off)
    const on = await live(true, day)
    const most = on.d.most()
    on.d.setFree(true); doc.hidden = true; on.persist.flush()
    const sb = await after(on)
    const l = on.persist.saveLine()
    for (const k of ['waited', 'letGo', 'replaced']) seen[k] += l[k]
    seen.charts += Object.keys(sb).filter((k) => boardOf(on).includes(keyOfStored(on, k))).length
    expect(l, 'something waits for ever').toMatchObject({ waiting: 0, running: 0 })
    expect(worse(off, sa, on, sb), 'a series on a chart was stored without its newest candle').toEqual([])
    const lost = older(sa, sb)
    expect(lost.filter((k) => boardOf(on).includes(keyOfStored(on, k))), 'a series on a chart has less than without the line').toEqual([])
    if (!l.letGo) expect(lost.filter((k) => newest(sa[k]) === held(off, k)), 'a copy is older or missing though no save was let go').toEqual([])
    if (!day.ops.some((o) => o.hide)) expect(most, 'more than two saves ran at once').toBeLessThanOrEqual(2)
    expect(Object.keys(sb).filter((k) => !(k in sa)), 'something was stored that is not without the line').toEqual([])
  }, 60000)

  it.each(Array.from({ length: 40 }, (_, i) => 900 + i))('D2 day %i: a chart that rests', async (seed) => {
    const day = script(seed, 45)
    const off = await live(false, day)
    const sa = await after(off)
    const on = await live(true, day)
    const sb = await after(on)
    expect(on.persist.saveLine()).toMatchObject({ waiting: 0, running: 0 })
    expect(worse(off, sa, on, sb)).toEqual([])
    expect(older(sa, sb).filter((k) => boardOf(on).includes(keyOfStored(on, k)))).toEqual([])
  }, 60000)

  it('D3 NON-VACUITY: saves waited, took places and were let go', () => {
    expect(seen.charts, 'series on charts that were stored').toBeGreaterThan(50)
    expect(seen.waited).toBeGreaterThan(50)
    expect(seen.letGo).toBeGreaterThan(5)
    expect(seen.replaced).toBeGreaterThan(5)
  })
})
