// app/src/lib/barsStreamManager.renew.test.js
//
// ⭐ (2026-12-31) A CHART LEFT ALONE KEEPS ITS LIVE PRICE. The servers' host ends every connection at 15 minutes, and the page asked again
// five seconds later: four times an hour the chart a member watched stood without its stream (the servers' log: 5.1 s each time). Now
// (barsStreamManager `_renew`, LOST_*):
//   R1 (red first) a connection 13 to 14 minutes old is replaced while it delivers: no candle is missed, delivery is unbroken, no gap asked
//   R2 the page asks for one new connection each time, never more, and one that switches all the while for none
//   R3 5m beside a 1h chart in extended hours: two connections, each renewed for itself, with the same pairs
//   R4 the new one does not get through at once: the old one goes on meanwhile, RENEW_KEEP_MS at most
//   R5 no second connection at once where the page may have none (HTTP/1): the new one is on its way when the old one goes
//   R6 (red first) an open connection that is lost is asked for again within a second, once; then 5, 10, 20 s as ever
//   R7 (negative) lost right after it opened (the second time too), or never open: 5 s, as ever
//   R8 the pages a release reconnected together do not renew together
//   R9 (negative) a regroup on its way opens the new connection anyway: one, not two
//   R11 a minute that ends while both connections are open keeps its whole volume, once: on the chart, and on the prepared next row
//   R10 (negative) the switch off (data/barStore/liveSoonSwitch.js renewOn), on a page left open too, or the pool's own: the host's cut
//      and 5 s, as ever
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as bars from './barsStreamManager'

vi.mock('../utils/afterPaint', async (original) => ({ ...(await original()), afterPaint: (fn) => { fn(); return () => false } }))

const HOST_MS = 900_000                                         // the host ends a connection at this age
class ES {
  static all = []
  constructor(url) { this.url = url; this.l = {}; this.at = Date.now(); this.closedAt = null; ES.all.push(this) }
  addEventListener(k, fn) { (this.l[k] ||= []).push(fn) }
  close() { this.closedAt ??= Date.now() }
  get closed() { return this.closedAt != null }
  open() { this.openAt = Date.now(); this.onopen?.() }
  bar(sym, tf, c, final = false) { const t = Math.floor(Date.now() / (tf * 60_000)) * tf * 60_000; for (const f of this.l.bar || []) f({ data: JSON.stringify({ sym, tf, bar: { t, o: 1, h: 1, l: 1, c, v: 1, ...(final ? { final: true } : {}) } }) }) }
  beat() { for (const f of this.l.heartbeat || []) f({ data: '{}' }) }
  lose() { if (!this.closed) this.onerror?.() }
}
const pairs = (e) => new URL(e.url, 'http://x').searchParams.get('bars').split(',').sort()
const on = () => ES.all.filter((e) => !e.closed)
/** A server that opens a connection after 100 ms, sends every pair's candle four times a second, and ends it at HOST_MS. */
let price = 1, serve = true, refuse = 0, keep = true
function run(ms, step = 250) {
  for (let t = 0; t < ms; t += step) {
    vi.advanceTimersByTime(step); price++
    for (const e of ES.all) {
      if (e.closed || !serve) continue
      if (!e.openAt) { if (Date.now() - e.at < 100) continue; if (refuse > 0) { refuse--; e.lose(); continue } e.open() }
      if (Date.now() - e.openAt >= HOST_MS) { e.lose(); continue }
      for (const p of pairs(e)) { const [sym, tf] = p.split(':'); e.bar(sym, tf, price) }
    }
  }
}
/** A chart as data/barStore/liveFeed subscribes it: what reached it with its time, and the gaps it was asked to fill. */
function chart(sym, tf = '5', o = {}) {
  const c = { got: [], gaps: [] }
  c.off = bars.subscribe(sym, tf, { soon: true, renew: () => keep, ...o, onBar: (d) => c.got.push([Date.now(), d.bar.c]), onReconnect: (t) => c.gaps.push(t) })
  bars.want(sym, tf, o.session)
  /** the longest it stood without a new price, from `from` (ms) on */
  c.quiet = (from) => { const at = c.got.map((g) => g[0]).filter((t) => t >= from); return Math.max(...at.map((t, i) => (i ? t - at[i - 1] : t - from)), Date.now() - at.at(-1)) }
  return c
}

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(1_800_000_001_000)
  ES.all = []; price = 1; serve = true; refuse = 0; keep = true
  globalThis.EventSource = ES
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  bars._resetForTests()
})
afterEach(() => { bars._resetForTests(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.removeItem('uct.barsPool.disabled') })

describe('a chart left alone', () => {
  it('R1 (red first) gets every price through its connection\'s 15 minutes, on the old one or the new', () => {
    const spy = chart('SPY')
    run(5000)
    const from = Date.now(), since = bars.getStatus('SPY', '5').liveSince
    expect([ES.all.length, typeof since], 'NON-VACUITY: one connection, delivering').toEqual([1, 'number'])
    spy.gaps.length = 0
    run(HOST_MS * 2)
    expect(ES.all.length, 'NON-VACUITY: the host would have ended two').toBe(3)
    expect(spy.quiet(from), 'the longest wait for a price').toBeLessThanOrEqual(500)
    expect(spy.got.every((g, i) => !i || g[1] >= spy.got[i - 1][1]), 'never an older price after a newer one').toBe(true)
    expect([spy.gaps, bars.getStatus('SPY', '5').liveSince === since], 'nobody asks for a gap: there is none').toEqual([[], true])
    expect(ES.all.slice(0, 2).map((e, i) => [e.closedAt - e.openAt < HOST_MS, e.closedAt >= ES.all[i + 1].openAt]), 'before its time, and after the next one opened').toEqual([[true, true], [true, true]])
  })

  it('R2 one new connection each time; a page that keeps switching renews none', () => {
    chart('SPY')
    run(5000)
    run(3_600_000 - 5000, 1000)
    expect(ES.all.length).toBe(5)                                // (an hour: at 13.5, 27, 40.5 and 54 minutes, by the sweep's 10 s)
    expect(on().length).toBe(1)
    const n = ES.all.length
    const next = chart('AAA'); run(10_000)
    for (let i = 0; i < 30; i++) { const c = chart(`B${i}`); run(60_000, 1000); c.off(); run(1000) }
    const lone = ES.all.slice(n).filter((e) => (e.closedAt ?? Date.now()) - e.at > bars.RENEW_MS)
    expect(lone, 'none got old enough').toEqual([])
    next.off()
  })

  it('R3 two connections (5m, and 1h in extended hours): each for itself, with its own pairs', () => {
    const five = chart('SPY', '5'), hour = chart('SPY', '60', { session: 'eth' })
    bars.subscribe('QQQ', '5', { ahead: true, onBar: () => {} })   // (the list's next row rides along, as `ahead=`)
    run(5000)
    const was = on().map((e) => e.url), from = Date.now()
    expect([was.length, was.filter((u) => /[?&]ahead=QQQ(:|%3A)5/.test(u)).length], 'NON-VACUITY').toEqual([2, 1])
    run(HOST_MS)
    expect([on().map((e) => e.url).sort(), ES.all.length]).toEqual([[...was].sort(), 4])
    expect([five.quiet(from) <= 500, hour.quiet(from) <= 500]).toEqual([true, true])
  })

  it('R4 (red first) the new one does not get through at once: the old one goes on, RENEW_KEEP_MS at most', () => {
    for (const answers of [true, false]) {
      bars._resetForTests(); ES.all = []; refuse = 0
      const c = chart('SPY')
      run(5000)
      const [old] = on(), from = Date.now()
      refuse = answers ? 1 : Infinity                            // the server refuses the next one, or all that come
      while (ES.all.length === 1) run(250)
      const at = Date.now()
      run(12_000)
      if (answers) expect([ES.all.length, old.closed, on().length, c.quiet(from) <= 500], 'the second try, five seconds on, took over').toEqual([3, true, 1, true])
      else {
        expect([old.closed, c.quiet(from) <= 500]).toEqual([false, true])
        run(bars.RENEW_KEEP_MS)
        expect([old.closed, old.closedAt - at <= bars.RENEW_KEEP_MS + 250]).toEqual([true, true])
      }
      c.off()
    }
  })

  it('R5 where the page may have no second connection the new one is on its way when the old one goes', () => {
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) => (type === 'navigation' ? [{ nextHopProtocol: 'http/1.1' }] : []))
    const c = chart('SPY')
    run(5000)
    const from = Date.now(), [old] = on()
    run(HOST_MS)
    expect([ES.all.length, old.closedAt === ES.all[1].at]).toEqual([2, true])
    expect(c.quiet(from), 'a connect, not five seconds').toBeLessThanOrEqual(1000)
  })

  it('R9 (negative) a regroup is on its way: it opens the new connection, and no other is asked for', () => {
    Math.random.mockReturnValue(0)
    chart('SPY'); vi.advanceTimersByTime(30)                      // (the sweeps come every 10 s from here)
    const [old] = on(); vi.advanceTimersByTime(100); old.open()
    const TO = bars.RENEW_MS + 9_980
    for (let t = 100; t < TO; t += 5000) { vi.advanceTimersByTime(Math.min(5000, TO - t)); old.bar('SPY', '5', ++price) }
    expect([ES.all.length, Date.now() >= old.openAt + bars.RENEW_MS], 'NON-VACUITY: old enough, and the next sweep comes in 20 ms').toEqual([1, true])
    bars.subscribe('AAA', '5', { onBar: () => {} })               // (another chart: the regroup gathers for 30 ms, across that sweep)
    vi.advanceTimersByTime(600)
    expect(ES.all.map(pairs)).toEqual([['SPY:5'], ['AAA:5', 'SPY:5']])
  })
})

describe('nothing is counted twice, nothing is lost', () => {
  /** An exchange with a trade of each ticker every `step` ms. The server sends each open connection the running candle it begins with, then four times a
   *  second, and every closed one at its end. `sum`: ticker -> minute -> what was traded in it. */
  function trade(ms, sum, step = 50) {
    const send = (e, sym, m, final) => { for (const f of e.l.bar || []) f({ data: JSON.stringify({ sym, tf: '1', bar: { t: m * 60_000, o: 1, h: 1, l: 1, c: 1, v: sum[sym].get(m) ?? 0, ...(final ? { final: true } : {}) } }) }) }
    const syms = (e) => [...new URL(e.url, 'http://x').searchParams].filter(([k]) => k === 'bars' || k === 'ahead').flatMap(([, v]) => v.split(',')).map((p) => p.split(':')[0])
    for (let t = 0; t < ms; t += step) {
      const before = Math.floor(Date.now() / 60_000)
      vi.advanceTimersByTime(step)
      const m = Math.floor(Date.now() / 60_000), up = () => ES.all.filter((e) => !e.closed && e.openAt)
      if (m !== before) for (const e of up()) for (const s of syms(e)) send(e, s, before, true)
      for (const s of Object.keys(sum)) sum[s].set(m, (sum[s].get(m) ?? 0) + 1 + Math.floor(Date.now() / 50) % 7)
      for (const e of ES.all) if (!e.closed && !e.openAt && Date.now() - e.at >= 100) { e.open(); e.next = 0 }
      for (const e of up()) if (Date.now() >= e.next) { e.next = Date.now() + 250; for (const s of syms(e)) send(e, s, m, false) }
    }
  }
  /** A chart of SPY and QQQ as its next row, through one renewal; the new connection is asked for `lead` ms before a minute's end (null: anywhere). */
  function world(lead, asked) {
    bars._resetForTests(); ES.all = []
    vi.setSystemTime(1_800_000_000_000 + (lead == null ? 0 : 60_000 * 20 - lead - asked))
    const start = Date.now(), sum = { SPY: new Map(), QQQ: new Map() }, last = { SPY: new Map(), QQQ: new Map() }
    const take = (sym) => (d) => last[sym].set(d.bar.t / 60_000, d.bar.v)
    const offs = [bars.subscribe('SPY', '1', { soon: true, renew: () => true, onBar: take('SPY') }), bars.subscribe('QQQ', '1', { ahead: true, onBar: take('QQQ') })]
    trade(5000, sum); const n = ES.all.length
    trade(bars.RENEW_MS, sum, 1000); trade(bars.RENEW_SPREAD_MS / 2 + 15_000, sum)      // (small steps where the change comes)
    for (const f of offs) f()
    return { sum, last, asked: ES.all[n]?.at - start, opened: ES.all.length - n, first: Math.ceil(start / 60_000), end: Math.floor(Date.now() / 60_000), roll: (ES.all[n]?.at ?? 0) % 60_000, over: (ES.all[n - 1]?.closedAt ?? 0) % 60_000 }
  }

  it('R11 a minute that ends while both are open: its whole volume, on the chart and on the prepared next row', () => {
    const { asked } = world(null)
    let across = 0
    for (const lead of [400, 200, 150, 100, 50, 0]) {
      const w = world(lead, asked)
      expect([w.opened, w.roll], 'NON-VACUITY: renewed once, `lead` before a minute ends').toEqual([1, (60_000 - lead) % 60_000])
      if (w.over < w.roll) across++
      for (const sym of ['SPY', 'QQQ']) for (let m = w.first; m < w.end; m++) expect([lead, sym, m - w.first, w.last[sym].get(m)]).toEqual([lead, sym, m - w.first, w.sum[sym].get(m)])
    }
    expect(across, 'NON-VACUITY: minutes that ended with both open').toBeGreaterThanOrEqual(2)
  }, 30_000)
})

describe('the switch', () => {
  it('R10 (negative) off: the connection lives until the host ends it, and the next one comes five seconds later', () => {
    for (const from of ['the start', 'later, on the same page', 'later, the pool itself']) {
      bars._resetForTests(); ES.all = []; keep = from !== 'the start'
      const c = chart('SPY'); run(5000)
      if (from !== 'the start') run(600_000, 1000)
      if (from.endsWith('page')) keep = false
      if (from.endsWith('itself')) localStorage.setItem('uct.barsPool.disabled', '1')
      while (!ES.all[0].closed) run(250)
      const [old] = ES.all, cut = old.closedAt
      expect([from, old.closedAt - old.openAt >= HOST_MS, ES.all.length]).toEqual([from, true, 1])
      run(4750); expect([from, ES.all.length]).toEqual([from, 1])
      run(500); expect([from, ES.all.length]).toEqual([from, 2])
      expect(ES.all[1].at - cut, 'NON-VACUITY: the five seconds').toBeLessThanOrEqual(5250)
      c.off(); localStorage.removeItem('uct.barsPool.disabled')
    }
  })
})

describe('an open connection that is lost', () => {
  it('R6 (red first) is asked for again within a second, once; what fails then waits 5, 10 and 20 s', () => {
    chart('SPY')
    run(30_000)
    const [old] = on(), at = []
    serve = false; old.lose()
    const lost = Date.now()
    for (let i = 0; i < 700; i++) { vi.advanceTimersByTime(100); const e = ES.all.at(-1); if (e !== old && !e.closed) { at.push(Date.now() - lost); e.lose() } }
    expect(at[0], 'half of the spread (the random number above), to the next look').toBe(bars.LOST_RETRY_MS + bars.LOST_SPREAD_MS / 2)
    expect(at.slice(1).map((t, i) => Math.round((t - at[i]) / 1000))).toEqual([5, 10, 20, 20])
  })

  it('R7 (negative) lost right after it opened, or never open: 5 s from the first time', () => {
    for (const open of [true, false]) {
      bars._resetForTests(); ES.all = []
      const c = chart('SPY'); vi.advanceTimersByTime(100)
      const [e] = on(); if (open) { e.open(); vi.advanceTimersByTime(bars.LOST_OPEN_MS - 10) }
      e.lose(); vi.advanceTimersByTime(4900)
      expect([open, ES.all.length]).toEqual([open, 1])
      vi.advanceTimersByTime(200)
      expect(ES.all.length).toBe(2)
      c.off()
    }
  })

  it('R7b (negative) ...and lost again right after it came back: 5 s, not once more within a second', () => {
    chart('SPY'); run(30_000); serve = false
    on()[0].lose(); vi.advanceTimersByTime(1100)
    const back = ES.all[1]; back.open(); vi.advanceTimersByTime(3000); back.lose()
    vi.advanceTimersByTime(4900)
    expect(ES.all.length).toBe(2)
    vi.advanceTimersByTime(200)
    expect(ES.all.length).toBe(3)
  })

  it('R8 the pages a release reconnected together do not renew together: each in a minute of its own', () => {
    const ages = [0, 0.5, 0.999].map((x) => {
      bars._resetForTests(); ES.all = []; Math.random.mockReturnValue(x)
      const c = chart('SPY'); run(2000); const [e] = on()
      while (!e.closed && Date.now() - e.openAt < HOST_MS) run(1000, 500)
      c.off(); return Math.round((e.closedAt - e.openAt) / 1000)
    })
    expect(ages[0]).toBeGreaterThanOrEqual(bars.RENEW_MS / 1000)
    expect(ages[2]).toBeLessThan(HOST_MS / 1000 - 10)
    expect([ages[1] - ages[0] >= 20, ages[2] - ages[1] >= 20]).toEqual([true, true])
  })
})
