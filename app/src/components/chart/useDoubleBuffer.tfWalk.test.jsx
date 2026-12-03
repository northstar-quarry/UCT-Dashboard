// ⭐ (2026-12-02, the timeframe walk) THE HIDDEN LAYERS HOLD WHAT THE MEMBER IS DOING (doubleBuffer.shadowTargetsFor
// `tfLeft`, useDoubleBuffer's press state). Rig: per pass 3-10 timeframe presses were refused 'shadow-other-tf', because
// three hidden layers held two rows and at most ONE timeframe (none with the session layer on).
//   W0  the order, pure: after a timeframe press the first habitual timeframe, the one just left, the second habitual
//       one, then the row ahead, the pointer's row, the session layer; with no timeframe left, one hidden layer, or a
//       `tfLeft` equal to the front's: today's order exactly (controls)
//   W1  four layers beside a list: a timeframe press flips (the habitual pane, as before), and the layers then hold the
//       timeframe left and the new front's habitual ones; the press BACK flips, and so does the next habitual one
//   W1b a timeframe press that was NOT held (the normal switch) starts the walk as well
//   W2  a symbol press ends the walk: the list order is back, and the arrow press itself still flips to the row ahead
//       when a layer holds it
//   W3  two layers (one hidden): the hidden layer follows the row ahead at the new timeframe, as before
//   W5  (review F1) a typed candidate ends the walk order and the keystroke moves a layer to the TYPED symbol only
//   W6  (review F3) the pointer row is not held in a walk; it is outside one (control)
//   W4  change-date mode: no timeframe is held for a walk (a timeframe press never flips there)
//   W7  (rig 46990435020) a typed name published BEFORE the walk started (a selection leaves it standing 15 s) does not
//       end the walk order: the tf press is the newer intent (red before: the rows at the current tf were staged)
//   W7b (control, #3713 F1) a name typed AFTER the walk started still leads, at a later clock (three timeframes fill the
//       walk order, so only a LEADING name is held at all)
//   W7d ...and at the SAME ms as the press that started the walk (it counts as after)
//   W7c (review of #3785) a name older than the walk is not issued URGENTLY by a publish to the front (the list
//       republished, the pointer's row) ahead of the walk's timeframes: the publish gate reads the plan's rule
//   W8  a plan made under a standing typed name is made again once, at the name's expiry
//   W8b (control) no typed name: no expiry re-plan
//   W8c one timer per widget however many names are published; the unmount clears it
import React, { Suspense } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, TYPED_EXPIRY_PAD_MS } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests, noteTfPress } = await import('./tfHabit')

const ROWS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
for (const s of [...ROWS, 'SLOW']) for (const tf of ['60', 'D', 'W']) bars.set(keyOf(s, tf), Object.freeze([s, tf]))
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
let last = null
const never = new Promise(() => {})
const slow = new Set()
// `eager`: the layer's chart reports its pass in the commit that set it (a chart whose bars are held does), which is BEFORE
// the hook's own layout effect of that commit
const eager = new Set()
// ⛔ as StockChart / ChartPane do: a ref written WHILE RENDERING from the symbol prop (it survives a render React discards)
const renderSym = []
function Layer({ sym, i }) {
  const liveSymRef = React.useRef(null)
  liveSymRef.current = sym
  renderSym[i] = liveSymRef
  if (sym && slow.has(sym)) throw never
  React.useLayoutEffect(() => { if (sym && eager.has(sym) && last) last.reporters[i]({ sym, tf: last.tfs[i] ?? 'D', ext: false, bars: bars.get(keyOf(sym, 'D')), cutoff: null }) }, [sym, i])
  return null
}
const SCOPE = {}, MEMBER = {}
function Widget({ layers = 4, ...props }) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', tfBar: ['60', 'D', 'W'], layers, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  React.useLayoutEffect(() => { last = v })
  return <Suspense fallback={null}>{v.syms.map((s, i) => <Layer key={i} i={i} sym={s} />)}</Suspense>
}
const reportOne = (i) => act(() => { const s = last.syms[i], tf = last.tfs[i]; last.reporters[i]({ sym: s, tf, ext: false, bars: bars.get(keyOf(s, tf)), cutoff: null }) })
const flush = () => act(() => { for (const f of frames.splice(0)) f() })
/** every layer reports the row it holds, and the re-targets that follow are issued, until nothing moves */
const settle = () => { for (let k = 0; k < 4; k++) { last.syms.forEach((s, i) => { if (s) reportOne(i) }); flush() } }
/** the list centred on `sym` (as Watchlists publishes: two ahead in the direction moved, two behind) */
const centre = (sym, dir = 1) => {
  const at = (k) => ROWS[(((ROWS.indexOf(sym) + k) % ROWS.length) + ROWS.length) % ROWS.length]
  act(() => { nf.publishScanNeighbors(sym, [at(dir), at(2 * dir)], [at(-dir), at(-2 * dir)]) })
}
const held = () => last.syms.map((s, i) => (i === last.front ? null : s ? `${s}@${last.tfs[i]}` : null)).filter(Boolean).sort()
const stats = () => db.doubleBufferStats()

beforeEach(() => {
  frames.length = 0; last = null; slow.clear(); eager.clear(); renderSym.length = 0
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1, 2, 3].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  __resetTfHabitForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

function start(layers = 4) {
  centre('BBB')
  const h = render(<Widget sym="BBB" layers={layers} />)
  return h
}


const names = (...a) => db.shadowTargetsFor(...a).map((t) => `${t.sym}@${t.tf}${t.ext == null ? '' : t.ext ? '+ext' : '+rth'}`)
const pressTf = (h, tf, over = {}) => { h.rerender(<Widget sym={over.sym ?? 'BBB'} tf={tf} layers={over.layers ?? 4} {...(over.cutoff ? { cutoff: over.cutoff } : {})} />); flush() }

describe('useDoubleBuffer: the timeframe walk', () => {
  it('W0 the order after a timeframe press, and every case that keeps the order of before', () => {
    centre('BBB')
    // CONTROL (no timeframe left): rows first, one timeframe
    expect(names('BBB', 'W', ['60', 'D'], 3)).toEqual(['CCC@W', 'AAA@W', 'BBB@60'])
    // the walk: habitual #1, the timeframe left, habitual #2, then the row ahead
    expect(names('BBB', 'W', ['60', 'M'], 3, null, null, 'D')).toEqual(['BBB@60', 'BBB@D', 'BBB@M'])
    expect(names('BBB', 'W', ['60', 'M'], 4, null, null, 'D')).toEqual(['BBB@60', 'BBB@D', 'BBB@M', 'CCC@W'])
    // the timeframe left is often the first habitual one: named once, the row ahead takes the third layer
    expect(names('BBB', 'W', ['D', '60'], 3, null, null, 'D')).toEqual(['BBB@D', 'BBB@60', 'CCC@W'])
    // two hidden layers: habitual #1 and the timeframe left
    expect(names('BBB', 'W', ['60', 'M'], 2, null, null, 'D')).toEqual(['BBB@60', 'BBB@D'])
    // the session layer and the pointer's row no longer take a timeframe's place
    expect(names('BBB', '5', ['15', '60'], 3, true, 'EEE', '1')).toEqual(['BBB@15', 'BBB@1', 'BBB@60'])
    expect(names('BBB', '5', ['15'], 5, true, 'EEE', '1')).toEqual(['BBB@15', 'BBB@1', 'CCC@5', 'EEE@5', 'BBB@5+ext'])
    // ONE hidden layer: exactly as with no timeframe left
    expect(names('BBB', 'W', ['60', 'M'], 1, null, null, 'D')).toEqual(names('BBB', 'W', ['60', 'M'], 1))
    expect(names('BBB', 'W', ['60', 'M'], 1, null, null, 'D')).toEqual(['CCC@W'])
    // a `tfLeft` that is the front's own timeframe names nothing
    expect(names('BBB', 'W', ['60', 'M'], 3, null, null, 'W')).toEqual(names('BBB', 'W', ['60', 'M'], 3))
  })

  it('W1 four layers beside a list: the walk D -> W -> D -> 60 flips every time', () => {
    const h = start(4)
    settle()
    expect(held()).toEqual(['AAA@D', 'BBB@W', 'CCC@D'])
    pressTf(h, 'W')
    expect(stats().flips, 'D -> W: the habitual pane, as before').toBe(1)
    settle()
    // the timeframe left (the old front, already drawn), the other habitual timeframe, the row ahead at the new one
    expect(held()).toEqual(['BBB@60', 'BBB@D', 'CCC@W'])
    pressTf(h, 'D')
    expect(stats().flips, 'W -> D: the press back').toBe(2)
    settle()
    expect(held()).toEqual(['BBB@60', 'BBB@W', 'CCC@D'])
    pressTf(h, '60')
    expect(stats().flips, 'D -> 60: the second timeframe held').toBe(3)
    expect(stats().switches).toBe(0)
  })

  it('W1b a timeframe press that is NOT held (the normal switch) starts the walk too', () => {
    const h = start(4)
    settle()
    pressTf(h, '60')
    expect(stats().flips).toBe(0)
    expect(stats().why['shadow-other-tf']).toBe(1)
    settle()
    expect(held()).toEqual(['BBB@D', 'BBB@W', 'CCC@60'])
    pressTf(h, 'D')
    expect(stats().flips, 'the press back flips').toBe(1)
  })

  it('W2 a symbol press ends the walk: the list order is back', () => {
    const h = start(4)
    settle()
    pressTf(h, 'W')
    settle()
    expect(held()).toEqual(['BBB@60', 'BBB@D', 'CCC@W'])
    centre('CCC')
    act(() => { h.rerender(<Widget sym="CCC" tf="W" layers={4} />) })
    flush()
    expect(stats().why['flip'], 'the row ahead was still held: the arrow press flips').toBe(2)
    settle()
    expect(held()).toEqual(['BBB@W', 'CCC@D', 'DDD@W'])
  })

  it('W3 two layers: the one hidden layer follows the row ahead at the new timeframe', () => {
    const h = start(2)
    settle()
    expect(held()).toEqual(['CCC@D'])
    pressTf(h, 'W', { layers: 2 })
    settle()
    expect(held()).toEqual(['CCC@W'])
  })

  it('W5 (review F1) a typed candidate ends the walk order: the keystroke moves a layer to THE TYPED SYMBOL, in its task', () => {
    const h = start(4)
    settle()
    pressTf(h, 'W')
    settle()
    expect(held()).toEqual(['BBB@60', 'BBB@D', 'CCC@W'])
    act(() => { nf.publishTypedNext('BBB', 'EEE') })
    // no frame flushed: the urgent re-target ran in the publishing task, and it moved a layer to EEE, not to a timeframe
    expect(held()).toContain('EEE@W')
    expect(held().filter((x) => x.startsWith('BBB@')).length, 'no timeframe layer was issued by the keystroke').toBeLessThanOrEqual(2)
    last.syms.forEach((x, i) => { if (x === 'EEE') reportOne(i) })
    // the next keystroke's candidate: the layer holding the previous one is kept (it was recorded as the typed one)
    act(() => { nf.publishTypedNext('BBB', 'DDD') })
    expect(held()).toContain('DDD@W')
    expect(held(), 'the previous typed candidate keeps its layer').toContain('EEE@W')
    // Enter on the newest flips
    last.syms.forEach((x, i) => { if (x === 'DDD') reportOne(i) })
    const flips = stats().flips
    act(() => { h.rerender(<Widget sym="DDD" tf="W" layers={4} />) })
    expect(stats().flips).toBe(flips + 1)
  })

  it('W5b (review F1) ...also when three timeframes fill every hidden layer (both habits differ from the one left)', () => {
    noteTfPress('W', '5'); noteTfPress('W', '5'); noteTfPress('W', '60')
    const h = start(4)
    settle()
    pressTf(h, 'W')
    expect(db.shadowTargetsFor('BBB', 'W', ['5', '60'], 3, null, null, 'D').map((t) => `${t.sym}@${t.tf}`), 'NON-VACUITY: no row in the walk order').toEqual(['BBB@5', 'BBB@D', 'BBB@60'])
    act(() => { nf.publishTypedNext('BBB', 'EEE') })
    expect(held()).toContain('EEE@W')
  })

  it('W6 (review F3) the pointer row in a walk: not held while the timeframes fill the layers; held again after a symbol press', () => {
    const h = start(4)
    settle()
    pressTf(h, 'W')
    settle()
    act(() => { nf.publishHoverNext('BBB', 'EEE') })
    settle()
    expect(held()).toEqual(['BBB@60', 'BBB@D', 'CCC@W'])
    // CONTROL: outside a walk the pointer row takes the third hidden layer
    h.unmount()
    start(4)
    settle()
    act(() => { nf.publishHoverNext('BBB', 'EEE') })
    settle()
    expect(held()).toContain('EEE@D')
  })

  it('W4 change-date mode: no timeframe is held for the walk', () => {
    const cutoff = { t: 1767225600, tf: 'D' }
    const h = render(<Widget sym="BBB" layers={4} cutoff={cutoff} />)
    centre('BBB')
    settle()
    pressTf(h, 'W', { cutoff })
    // at every step, not only at the end (a layer named and then dropped again would pass an end-state check)
    for (let k = 0; k < 5; k++) {
      expect(held().filter((x) => x.startsWith('BBB@')), `step ${k}`).toEqual([])
      last.syms.forEach((x, i) => { if (x) reportOne(i) })
      expect(held().filter((x) => x.startsWith('BBB@')), `step ${k}, reported`).toEqual([])
      flush()
    }
    // CONTROL: the same press outside change-date mode holds the timeframe left
    h.unmount()
    const g = start(4)
    settle()
    pressTf(g, 'W')
    settle()
    expect(held()).toContain('BBB@D')
  })

  it('W7 (rig 46990435020) a typed name published BEFORE the walk started keeps the walk order', () => {
    let clock = 1_800_000_000_000
    const sp = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      const h = start(4)
      settle()
      // the name typed on BBB (the member went to EEE by it, and came back): a selection leaves it standing
      act(() => { nf.publishTypedNext('BBB', 'EEE') })
      settle()
      expect(held(), 'NON-VACUITY: the name stands and leads before the walk').toContain('EEE@D')
      clock += 3000
      pressTf(h, 'W')
      settle()
      expect(nf.typedNextFor('BBB'), 'NON-VACUITY: the name still stands during the walk').toBe('EEE')
      // (the name still standing is the row ahead, after the timeframes: shadowTargetsFor's walk order)
      expect(held(), 'the timeframes the walk goes to next, not the rows at W').toEqual(['BBB@60', 'BBB@D', 'EEE@W'])
    } finally { sp.mockRestore() }
  })

  it.each([['W7b', 2000], ['W7d', 0]])('%s (control, #3713 F1) a name typed after the walk started (+%i ms) still leads', (_n, later) => {
    let clock = 1_800_000_000_000
    const sp = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      noteTfPress('W', '5'); noteTfPress('W', '5'); noteTfPress('W', '60')   // (W5b) three timeframes fill the walk order
      const h = start(4)
      settle()
      pressTf(h, 'W')
      settle()
      expect(held(), 'NON-VACUITY: no row in the walk order').toEqual(['BBB@5', 'BBB@60', 'BBB@D'])
      clock += later
      act(() => { nf.publishTypedNext('BBB', 'EEE') })
      expect(held(), 'the keystroke moved a layer to the typed name').toContain('EEE@W')
      settle()
      expect(held(), 'and the plan under it is the typed order').toContain('EEE@W')
    } finally { sp.mockRestore() }
  })

  it.each([['the list republished', () => centre('BBB')], ['the pointer row', () => act(() => { nf.publishHoverNext('BBB', 'DDD') })]])('W7c (review of #3785) a name older than the walk, a publish to the front (%s): never issued urgently ahead of the walk', (_n, publish) => {
    let clock = 1_800_000_000_000
    const sp = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      const h = start(4)
      settle()
      act(() => { nf.publishTypedNext('BBB', 'EEE') })
      settle()
      expect(held(), 'NON-VACUITY: the name stands and leads before the walk').toContain('EEE@D')
      clock += 3000
      h.rerender(<Widget sym="BBB" tf="W" layers={4} />)   // the press; its walk re-target waits for the paint
      expect(nf.typedNextFor('BBB'), 'NON-VACUITY: the name still stands').toBe('EEE')
      publish()                                          // ...and a publish lands first
      expect(held(), 'the stale name was issued in the publish task').not.toContain('EEE@W')
      flush()
      settle()
      expect(held()).toEqual(['BBB@60', 'BBB@D', 'EEE@W'])
    } finally { sp.mockRestore() }
  })

  it('W8 a plan made under a standing typed name is made again once, at its expiry', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      start(4)
      settle()
      const before = held()
      act(() => { nf.publishTypedNext('BBB', 'EEE') })
      settle()
      expect(held(), 'NON-VACUITY: the plan under the name').toContain('EEE@D')
      act(() => { vi.advanceTimersByTime(nf.TYPED_NEXT_MS - 100) })
      expect(frames.length, 'nothing re-plans while the name stands').toBe(0)
      act(() => { vi.advanceTimersByTime(100 + TYPED_EXPIRY_PAD_MS + 1) })
      expect(nf.typedNextFor('BBB')).toBe(null)
      expect(frames.length, 'one re-plan, at the expiry').toBe(1)
      settle()
      expect(held(), 'the list order again').toEqual(before)
    } finally { vi.useRealTimers() }
  })

  it('W8b (control) no typed name: no expiry re-plan', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      start(4)
      settle()
      act(() => { vi.advanceTimersByTime(nf.TYPED_NEXT_MS * 2) })
      expect(frames.length).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('W8c one expiry timer per widget, however many names; the unmount clears it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const h = start(4)
      settle()
      act(() => { nf.publishTypedNext('BBB', 'EEE') })
      settle()
      const one = vi.getTimerCount()
      for (const s of ['DDD', 'EEE', 'DDD', 'CCC']) {
        act(() => { vi.advanceTimersByTime(500) })
        act(() => { nf.publishTypedNext('BBB', s) })
        settle()
      }
      expect(vi.getTimerCount(), 'no timer piles up per name').toBe(one)
      h.unmount()
      expect(vi.getTimerCount(), 'the unmount cleared every timer of the widget, the expiry one included').toBe(0)
      frames.length = 0
      act(() => { vi.advanceTimersByTime(nf.TYPED_NEXT_MS * 2) })
      expect(frames.length, 'nothing re-plans after the unmount').toBe(0)
    } finally { vi.useRealTimers() }
  })
})
