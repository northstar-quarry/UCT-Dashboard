// app/src/components/chart/engine/runtime/__tests__/linesPlacedByTheRun.test.js
//
// ⭐⭐ (2026-12-23) A LIST OF EMPTY LINES, PLACED ON THE LAST BAR. `line.new(na, na, na, na)` pushed into a list on the first
// bar and moved with `line.set_xy1(array.get(ls, j), …)` on the last is how many scripts draw a curve. The page's fast engine
// made the lines and lost the calls that place them, so it showed none; the run, which places them, was turned away because
// "drawn by one lane and not the other". Seen on a community forecast script (NYSE:RDDT 1D): 217 of its 500 lines are placed,
// each on TradingView's coordinates now. The rule: a drawing the page shows nowhere, in a family no page step can move, is a
// call the page lost, and the run's stands (`runHalfObjectRail.js::familiesPlaced`).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { openDoor, closeDoor, paste, walk } from './memberDoorRun.js'
import { runHalfObjectVerdict } from '../../runHalfObjectRail.js'

beforeAll(openDoor)
afterAll(closeDoor)

const SRC = `//@version=5
indicator("t", overlay = true, max_lines_count = 500)
f(float[] x, int p) =>
    int n = array.size(x)
    float[] r = array.new<float>(n, 0.)
    for i = 0 to n - 1
        array.set(r, i, array.get(x, i) + p)
    r
np = 5
float[] pv = array.new<float>(np, 0.)
var ls = array.new_line(0)
if barstate.isfirst
    for i = 0 to 9
        array.push(ls, line.new(na, na, na, na))
if barstate.islast
    float[] a = array.new<float>(np, 0.)
    for i = 0 to np - 1
        array.set(a, i, nz(close[i]))
    b = f(a, 2)
    int j = 0
    for i = 0 to np - 2 by 1
        if j > array.size(ls) - 1
            break
        l = array.get(ls, j)
        line.set_xy1(l, bar_index - i - 1, array.get(b, i + 1))
        line.set_xy2(l, bar_index - i, array.get(b, i))
        line.set_color(l, color.red)
        j += 1
plot(close)`
const BARS = walk(7, 60)

describe('a list of empty lines placed on the last bar', () => {
  it('each placed line stands where the script puts it, the others stay empty', () => {
    const r = paste(SRC, { bars: BARS })
    const lines = r.objects.live.filter((o) => o.family === 'line').sort((a, b) => a.id - b.id)
    expect(lines).toHaveLength(10)
    const n = BARS.length
    const y = (i) => BARS[n - 1 - i].c + 2
    lines.forEach((l, i) => {
      if (i < 4) expect([l.props.x1, l.props.y1, l.props.x2, l.props.y2]).toEqual([n - 2 - i, y(i + 1), n - 1 - i, y(i)])
      else expect(Number.isNaN(Number(l.props.y1 ?? NaN))).toBe(true)
    })
  })
})

describe('the rail', () => {
  const NA = { x1: NaN, y1: NaN, x2: NaN, y2: NaN }
  const AT = { x1: 1, y1: 5, x2: 2, y2: 6 }
  const live = (site, props) => [{ id: 1, family: 'line', site, createdBar: 0, props }]
  const create = { k: 'create', family: 'line', site: 's1', into: 'r0', props: {} }
  const ask = (ops, host, run) => runHalfObjectVerdict({
    program: { pineVersion: 5, regs: [{ id: 'r0', family: 'line' }], colls: [], ops: [create, ...ops] },
    hostRun: { status: 'ok', live: live('s1', host), withheld: {} }, sites: { s1: '3:1' }, payload: { live: live('3:1', run), pineVersion: 5 }, bars: BARS, tf: 'D' })
  const move = (target) => ({ k: 'update', target, props: { y1: { v: 'const', value: 1 } } })
  it('no step of the page moves a line: the run places it', () => expect(ask([], NA, AT).ok).toBe(true))
  it('a step that only colours it moves nothing', () => expect(ask([{ k: 'update', target: { r: 'reg', id: 'r0' }, props: { color: {} } }], NA, AT).ok).toBe(true))
  it('⛔ a step does: the page says it is nowhere, and the run is refused', () => expect(ask([move({ r: 'reg', id: 'r0' })], NA, AT)).toMatchObject({ ok: false, code: 'run-half:object-rail' }))
  it('⛔ nor may a step hide in a loop, or name nothing known', () => {
    expect(ask([{ k: 'loop', body: [move({ r: 'site', id: 's1' })] }], NA, AT).ok).toBe(false)
    expect(ask([move({ r: 'reg', id: 'r9' })], NA, AT).ok).toBe(false)
  })
  it('⛔ a line the page draws and the run does not is never taken away', () => expect(ask([], AT, NA).ok).toBe(false))
})
