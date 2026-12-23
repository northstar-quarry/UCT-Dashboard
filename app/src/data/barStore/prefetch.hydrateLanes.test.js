// ⚡ (2026-12-02) WHICH HYDRATES MAY WAIT FOR INPUT QUIET (persist.hydrate `warm`, inputQuiet.js).
// prefetch.js reads the device caches through one helper, `_hydrate(key, lane)`, from every kind of caller: the switch's
// own prepares, the typed ticker's warm, the handoff's first looks, the neighbour hold, and the lists' background warms.
// Only a read NOTHING WAITS ON passes WARM; a caller that passes nothing is never held. `URGENT` is the device store's
// lane priority and says nothing about waiting.
//   L1 EVERY `_hydrate(` call site of prefetch.js is in the table below, by the function it sits in and its lane. A new
//      call site fails this rail until it is classified here: awaited by a paint (pass nothing, or URGENT) or a warm.
//   L2 the WARM sites are exactly the three warms no display waits on
//   L3 behaviour: a list's background warm asks the store's hydrate with `warm: true`; the urgent next-row warm, the
//      grid warm and the visible ask do not
//   L4 behaviour: the IDB -> memory promotion and the list's warm from the edge ask with `warm: true`; the shown
//      symbol's OWN warm from the edge (review of #3721, F1: its D / W / M, the W -> 1M press) does not
//   L5 behaviour: a synchronous look (peekBars, holdsBars) at a key whose entry exists tells the store (wakeRead)
//   L6 (review of #3721, F2) a warm hydrate pins its key only when the store says the read is being made (`onRead`):
//      registry refs stay 0 through the hold. Every other hydrate is pinned for its whole read, as before
//   L7 (2026-12-22) behaviour: deviceWarm `hold` (a typed text's undecided top) asks the store's hydrate urgent AND warm, and
//      its device read with `wake: false`; CONTROL: without `hold` the key press's hydrate is urgent and not warm, and its
//      device read wakes as before; `background` ignores `hold`
//   C1 CONTROL: the scanner ignores comments and finds calls in code (it can miss nothing by being blind)
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripComments } from '../../components/chart/engine/__tests__/sourceScan'
import { createPrefetch } from './prefetch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

/** Every `_hydrate(...)` call in `source` (comments stripped; the helper's own definition left out): the nearest
 *  function declared before it, its lane, its arguments. */
function hydrateCalls(source) {
  const src = stripComments(source)
  const fns = [...src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => ({ at: m.index, name: m[1] }))
  const out = []
  for (const m of src.matchAll(/\b_hydrate\(/g)) {
    if (/function\s+$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue      // the definition
    let i = m.index + m[0].length, depth = 1
    while (i < src.length && depth > 0) { const c = src[i]; if (c === '(') depth++; else if (c === ')') depth--; i++ }
    const args = src.slice(m.index + m[0].length, i - 1).trim()
    let fn = '(top)'
    for (const f of fns) { if (f.at < m.index) fn = f.name; else break }
    const lane = /\bWARM\b/.test(args) ? 'warm' : /\bURGENT\b/.test(args) ? 'urgent' : 'plain'
    out.push({ fn, lane, args })
  }
  return out
}

// THE CLASSIFICATION (in source order). 'plain' and 'urgent' are never held; 'warm' waits for input quiet.
const TABLE = [
  ['ensure', 'plain'],                    // a caller without a snapshot: the typed warm, the deep join (asks at visible / urgent / grid)
  ['_warmOne', 'warm'],                   // WARM only at priority 'background' (L3): the lists' warms
  ['peekDisplayable', 'plain'],           // the switch's first look
  ['noDataNow', 'plain'],                 // (2026-12-06) the switch's no-data look: an unseen key, synchronous
  ['peekBars', 'plain'],                  // a synchronous reader's first look
  ['holdsBars', 'plain'],                 // a synchronous reader's first look
  // (2026-12-08) #4319 (94ecfeb5b9) wrapped both prepares in a diagnostics shell (prepareErrorWhy) and moved their bodies,
  // call sites unchanged, into `_prepareForDisplay` / `_prepareDailyForDisplay`. The wrappers await nothing before the
  // body, so the switch's own device read still leaves at once, URGENT; only the enclosing names moved.
  ['_prepareForDisplay', 'urgent'],       // the switch's intraday prepare (raced HYDRATE_WAIT_MS)
  ['_joinDeepDate', 'plain'],             // the neighbour rows' and the hovered row's deep history
  // (2026-12-02) deviceWarm has TWO lanes since #3723 (c956ec84b1, review A): `background` (the typed text's second and
  // third completions: nothing paints on them, plain and never held) and the key press (URGENT, unchanged). #3721 wrote
  // this table against the single URGENT call; after both merged the one call read `_hydrate(key, lane)` and L1 saw
  // 'plain'. No urgency was lost: the key press still hydrates URGENT; the call is now two literal calls, one per lane.
  ['deviceWarm', 'plain'],                // background: the typed text's later completions (ChartPane deviceWarmBackground)
  // (2026-12-22) `hold`: a typed text's UNDECIDED top (typedLocal): its device read urgent, its IndexedDB reads held for input
  // quiet or for a waiter (L7). Nothing paints before something waits on the key, and that wakes it.
  ['deviceWarm', 'warm'],
  ['deviceWarm', 'urgent'],               // the key press's own device read
  // (2026-12-14) the switch's tail asked ahead: a copy not held yet is read to judge it behind the clock; nothing paints on
  // this read (the switch's own prepare reads the key itself), and it is never held for input quiet
  ['tailAhead', 'plain'],
  ['_prepareDailyForDisplay', 'urgent'],  // the switch's daily prepare (raced HYDRATE_WAIT_MS)
  ['_warmFromEdge', 'warm'],              // WARM unless `own` (L2, L4): the list's rows around the selection, never the shown symbol's own
  ['deepen', 'plain'],                    // (the neighbour hold's `set`, declared after `deepen`): the rows the flip shows next
  ['warmMemFromIDB', 'warm'],             // IDB -> memory promotion of a list
  ['_warmTypedIntraday', 'plain'],        // the typed ticker: the daily pack's vouch (raced INTENT_HYDRATE_RACE_MS)
  ['_warmTypedIntraday', 'plain'],        // the typed ticker's own key (raced INTENT_HYDRATE_RACE_MS)
  ['warmTypedSymbol', 'plain'],           // the typed ticker, D / W / M
  ['warmTypedCandidates', 'plain'],       // the typed candidates: the pane Enter flips to
]

const SOURCE = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'prefetch.js'), 'utf8')

describe('which hydrates may wait for input quiet', () => {
  it('L1 every _hydrate call site is classified', () => {
    const got = hydrateCalls(SOURCE).map((c) => [c.fn, c.lane])
    expect(got, 'a new, moved or re-laned call site: classify it in TABLE (does a paint wait on it?)').toEqual(TABLE)
  })

  it('L2 the warm sites are exactly the three warms no display waits on, and a typed prefix\'s held top', () => {
    const warm = hydrateCalls(SOURCE).filter((c) => c.lane === 'warm')
    expect(warm.map((c) => c.fn)).toEqual(['_warmOne', 'deviceWarm', '_warmFromEdge', 'warmMemFromIDB'])
    // the list warm's lane is conditional on its priority, and names no other condition
    expect(warm[0].args.replace(/\s+/g, ' ')).toBe("key, priority === 'background' ? WARM : undefined")
    // (2026-12-22) the typed prefix's top: urgent AND held (its device read keeps the urgent lane)
    expect(warm[1].args.replace(/\s+/g, ' ')).toBe('key, { ...URGENT, ...WARM }')
    // the edge warm's lane is conditional on `own`, and names no other condition
    expect(warm[2].args.replace(/\s+/g, ' ')).toBe('k, own ? undefined : WARM')
    expect(warm[3].args.replace(/\s+/g, ' ')).toBe('k, WARM')
    expect(SOURCE.includes("const WARM = Object.freeze({ warm: true })")).toBe(true)
  })

  function stub({ entry = null } = {}) {
    const lanes = []
    const looks = []
    const store = {
      peek: () => entry,
      registry: { acquire() {}, release() {}, has: () => false, setDwell() {} },
      persist: {
        hydrate: (key, lane) => { lanes.push({ key, warm: lane?.warm === true, urgent: lane?.urgent === true }); return Promise.resolve(null) },
        wakeRead: (key) => { looks.push(key) },
      },
      ensure: () => Promise.resolve(null),
      network: {},
    }
    return { store, lanes, looks, pf: createPrefetch({ store }) }
  }
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

  it('L3 only a background warm asks the store with warm: true', async () => {
    for (const [priority, opts, wantWarm] of [
      ['background', { warm: true }, true],
      ['background', { warm: true, front: true }, true],
      ['grid', {}, false],
      ['urgent', { front: true }, false],
      ['visible', {}, false],
    ]) {
      const s = stub()
      const key = s.pf.keyFor('AAA', '5')
      Promise.resolve(s.pf.prefetch([key], { priority, ...opts })).catch(() => {})
      await settle()
      expect(s.lanes.length, `${priority}: the warm hydrated its key`).toBeGreaterThanOrEqual(1)
      expect(s.lanes[0], `${priority} ${JSON.stringify(opts)}`).toEqual({ key, warm: wantWarm, urgent: false })
    }
  })

  it('L7 deviceWarm hold: urgent and warm, its device read wakes nothing; CONTROL: without hold, as before', async () => {
    for (const [opts, want, look] of [
      [{ hold: true }, { warm: true, urgent: true }, { urgent: true, wake: false }],
      [{}, { warm: false, urgent: true }, { urgent: true }],
      [{ hold: true, background: true }, { warm: false, urgent: false }, undefined],
    ]) {
      const s = stub()
      const reads = []
      s.store.persist.refreshDevice = (key, lane) => { reads.push(lane); return Promise.resolve(false) }
      s.pf.deviceWarm('AAA', '5', opts)
      await settle()
      expect(s.lanes, JSON.stringify(opts)).toEqual([{ key: s.pf.keyFor('AAA', '5'), ...want }])
      expect(reads, JSON.stringify(opts)).toEqual([look])
    }
  })

  it('L4 the IDB -> memory promotion and the warm from the edge ask with warm: true', async () => {
    const a = stub()
    a.pf.warmMemFromIDB(['AAA', 'BBB'], ['D', '5'])
    await settle()
    expect(a.lanes.length).toBe(4)
    expect(a.lanes.every((l) => l.warm === true && l.urgent === false)).toBe(true)
    const b = stub()
    try { b.pf.prefetchBarsToIDB(['AAA'], '5', { priority: true, edge: true, warmers: false }) } catch { /* the stub store has no edge */ }
    await settle()
    expect(b.lanes.length, 'the edge warm read the device').toBeGreaterThanOrEqual(1)
    expect(b.lanes[0].warm).toBe(true)
    // the shown symbol's own D / W / M (the chart's dwell): never held
    for (const tf of ['D', 'W', 'M']) {
      const own = stub()
      try { own.pf.prefetchBarsToIDB(['AAA'], tf, { edge: true, own: true, warmers: false }) } catch { /* the stub store has no edge */ }
      await settle()
      expect(own.lanes.length, `own ${tf}: the device was read`).toBeGreaterThanOrEqual(1)
      expect(own.lanes[0].warm, `own ${tf} is not a warm`).toBe(false)
      // CONTROL: the same key as a list's row is
      const list = stub()
      try { list.pf.prefetchBarsToIDB(['AAA'], tf, { edge: true, warmers: false }) } catch { /* the stub store has no edge */ }
      await settle()
      expect(list.lanes[0].warm, `a list's ${tf} row is a warm`).toBe(true)
    }
    // through the chart's own door (prefetchAllTimeframes `ownSignal`): D / W / M are own, the intraday keys are not
    const dwell = stub()
    try { dwell.pf.prefetchAllTimeframes('AAA', { tfs: ['D', 'W', 'M', '5'], edge: true, ownSignal: new AbortController().signal }) } catch { /* the stub store has no edge */ }
    await settle()
    const byTf = Object.fromEntries(dwell.lanes.map((l) => [l.key, l.warm]))
    for (const tf of ['D', 'W', 'M']) expect(byTf[dwell.pf.keyFor('AAA', tf)], `the dwell's ${tf}`).toBe(false)
    expect(byTf[dwell.pf.keyFor('AAA', '5')]).toBe(true)
  })

  it('L5 a synchronous look at a key whose entry exists tells the store', () => {
    const empty = Object.freeze({ bars: [], developing: null, depth: 0, restSeen: false })
    const s = stub({ entry: empty })
    const key = s.pf.keyFor('AAA', 'D')
    s.pf.holdsBars('AAA', 'D')
    expect(s.looks).toEqual([key])
    try { s.pf.peekBars('AAA', 'D') } catch { /* the stub entry is not a full snapshot */ }
    expect(s.looks).toEqual([key, key])
    expect(s.lanes, 'no read of its own: the entry exists').toEqual([])
    // CONTROL: a key with no entry is hydrated instead (a read of its own, never held)
    const none = stub()
    none.pf.holdsBars('AAA', 'D')
    expect(none.looks).toEqual([])
    expect(none.lanes).toEqual([{ key, warm: false, urgent: false }])
  })

  it('L6 a warm hydrate pins its key only once the read is being made', async () => {
    let refs = 0
    let lane = null
    let finish
    const store = {
      peek: () => null,
      registry: { acquire() { refs++ }, release() { refs-- }, has: () => false, setDwell() {} },
      persist: { hydrate: (_key, l) => { lane = l; return new Promise((resolve) => { finish = resolve }) }, wakeRead() {} },
      ensure: () => Promise.resolve(null),
      network: {},
    }
    const pf = createPrefetch({ store })
    pf.warmMemFromIDB(['AAA'], ['D'])                             // a WARM site
    await settle()
    expect(lane.warm).toBe(true)
    expect(typeof lane.onRead).toBe('function')
    expect(refs, 'held: not pinned').toBe(0)
    lane.onRead()
    expect(refs, 'the read is being made: pinned').toBe(1)
    lane.onRead()
    expect(refs, 'told twice: one pin').toBe(1)
    finish(null)
    await settle()
    expect(refs, 'released when the read is over').toBe(0)
    // a held read that is never made (the store's promise settles without onRead) releases nothing it did not take
    pf.warmMemFromIDB(['BBB'], ['D'])
    await settle()
    finish(null)
    await settle()
    expect(refs).toBe(0)
    // CONTROL: a hydrate that is not warm is pinned at once, for the whole read
    pf.holdsBars('CCC', 'D')
    expect(refs).toBe(1)
    expect(lane?.onRead).toBeUndefined()
    finish(null)
    await settle()
    expect(refs).toBe(0)
  })

  it('C1 CONTROL: the scanner reads code, not comments', () => {
    const fixture = [
      'function a() { _hydrate(k) }',
      '// _hydrate(k, WARM) in a line comment',
      '/* _hydrate(k, WARM) in a block comment */',
      'function b() { return _hydrate(keyFor(T, "D"), URGENT) }',
      'function _hydrate(key, lane) { return lane }',
      'function c() { x(_hydrate(k, cond ? WARM : undefined)) }',
    ].join('\n')
    expect(hydrateCalls(fixture).map((c) => [c.fn, c.lane, c.args])).toEqual([
      ['a', 'plain', 'k'],
      ['b', 'urgent', 'keyFor(T, "D"), URGENT'],
      ['c', 'warm', 'k, cond ? WARM : undefined'],
    ])
    expect(hydrateCalls(SOURCE).length, 'the real file has call sites').toBeGreaterThan(10)
  })
})
