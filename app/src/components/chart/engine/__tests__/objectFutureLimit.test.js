// app/src/components/chart/engine/__tests__/objectFutureLimit.test.js
//
// ─── (2026-12-04, frontier F066) A DRAWING NEVER SITS MORE THAN 500 BARS PAST THE BAR THAT PLACED IT ─────────────────
//
// A Pine Renko script placed each brick at `bar_index + slot`, with `slot` growing over the whole history and never
// reset: the bricks drifted ever further right of the bars that formed them. TradingView stops a script there
// ("objects positioned using xloc.bar_index cannot be drawn further than 500 bars into the future"); the object engine
// now does too, by name. Run on a LONG history (3000 bars): the drifting placement is refused and leaves nothing past
// the last bar plus the limit; bricks anchored to the bar that formed them run to the end, every one on its own bar.
import { describe, it, expect } from 'vitest'
import { evaluateObjects, OBJECT_STATUS, FUTURE_BAR_LIMIT } from '../objectRuntime'

const N = 3000
const every = Array.from({ length: N }, () => 1)
const ctxOf = (cols) => ({
  barCount: N,
  readNode: (node, bar) => (cols[node] ? cols[node][bar] : NaN),
  readTime: (bar) => 1_700_000_000 + bar * 86400,
})
const P = (over) => ({ programVersion: 1, regs: [], colls: [], ops: [], ...over })
const brick = (left, right, extra = {}) => P({
  ops: [{ k: 'create', family: 'box', site: 'b', into: null, when: { v: 'graph', node: 0 },
    props: { left: { v: 'graph', node: 1 }, right: { v: 'graph', node: 2 }, top: { v: 'const', value: 10 },
      bottom: { v: 'const', value: 5 }, ...extra } }],
})
const lastPlus = (N - 1) + FUTURE_BAR_LIMIT
const furthest = (r) => Math.max(...r.live.map((o) => Math.max(o.props.left, o.props.right)))

describe('F066: the 500-bar future limit, on a long history', () => {
  it('⛔ bricks at bar_index + a slot that grows over the history are stopped by name, nothing past the limit', () => {
    // three bars of width per brick, one brick a bar: slot = 3 * bar, so a brick's right edge is 4 * bar + 3
    const left = every.map((_, bar) => bar + 3 * bar)
    const r = evaluateObjects(brick(left), ctxOf({ 0: every, 1: left, 2: left.map((x) => x + 3) }))
    expect(r.status).toBe(OBJECT_STATUS.RUNTIME_ERROR)
    expect(r.reason).toContain(`more than ${FUTURE_BAR_LIMIT} bars into the future`)
    expect(r.reason).toContain('on bar 166')                // 4 * 166 + 3 = 667 > 166 + 500: the first one past it
    expect(r.live).toEqual([])                              // a stopped script draws nothing, as on TradingView
  })

  it('⭐ bricks anchored to the bar that formed them run to the end, each on its own bar', () => {
    const left = every.map((_, bar) => bar)
    const r = evaluateObjects(brick(left), ctxOf({ 0: every, 1: left, 2: left.map((x) => x + 3) }))
    expect(r.status).toBe(OBJECT_STATUS.OK)
    expect(r.live.length).toBeGreaterThan(0)
    expect(furthest(r)).toBeLessThanOrEqual(lastPlus)
    expect(Math.max(...r.live.map((o) => o.props.left))).toBe(N - 1)       // the newest brick sits on the last bar
  })

  it('⭐ exactly the limit is allowed; one bar more is not', () => {
    const at = every.map((_, bar) => bar + FUTURE_BAR_LIMIT)
    expect(evaluateObjects(brick(at), ctxOf({ 0: every, 1: every.map((_, b) => b), 2: at })).status).toBe(OBJECT_STATUS.OK)
    const over = at.map((x) => x + 1)
    expect(evaluateObjects(brick(over), ctxOf({ 0: every, 1: every.map((_, b) => b), 2: over })).status)
      .toBe(OBJECT_STATUS.RUNTIME_ERROR)
  })

  it('⭐ an xloc.bar_time coordinate is a time, never counted as bars ahead', () => {
    const t = every.map((_, bar) => 1_700_000_000 + (bar + 10_000) * 86400)
    const r = evaluateObjects(brick(t, t, { xloc: { v: 'const', value: 'bar_time' } }), ctxOf({ 0: every, 1: t, 2: t }))
    expect(r.status).toBe(OBJECT_STATUS.OK)
  })

  it('⛔ an update that moves an edge past the limit is stopped too', () => {
    const prog = P({
      regs: [{ id: 'a', family: 'box' }],
      ops: [
        { k: 'create', family: 'box', site: 'sa', into: 'a', when: { v: 'graph', node: 0 },
          props: { left: { v: 'const', value: 0 }, right: { v: 'const', value: 1 } } },
        { k: 'update', target: { r: 'reg', id: 'a' }, when: { v: 'graph', node: 1 },
          props: { right: { v: 'graph', node: 2 } } },
      ],
    })
    const onlyFirst = every.map((_, b) => (b === 0 ? 1 : 0))
    const onlyTenth = every.map((_, b) => (b === 10 ? 1 : 0))
    const r = evaluateObjects(prog, ctxOf({ 0: onlyFirst, 1: onlyTenth, 2: every.map((_, b) => b + FUTURE_BAR_LIMIT + 1) }))
    expect(r.status).toBe(OBJECT_STATUS.RUNTIME_ERROR)
    expect(r.reason).toContain('on bar 10')
  })
})
