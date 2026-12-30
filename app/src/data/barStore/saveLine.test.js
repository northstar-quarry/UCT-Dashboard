// (2026-12-30, saveLine.js) THE SAVES TO THE DEVICE STAND IN ONE BOUNDED LINE.
//   S1 a free place: the save runs in the task that asked, and its end comes back
//   S2 (red first) at most `runMax` at once, whatever is asked; the next starts when one ENDED, the oldest first
//   S3 a save that fails gives its place back
//   S4 a newer save of a series takes the waiting one's place; one that reaches less far back stands beside it; a longer one covers both
//   S5 the same series never runs twice at once
//   S6 past `maxRows`: the oldest is let go; first the ones the device has a copy of; never one a chart shows
//   S7 the wait of the quiet gate is asked before each start from the line, its ticket given back at the end, a held one keeps its place
//   S8 flush starts everything and resolves when it has ended
//   S9 the numbers add up
//   S10 (red first) a series the device has no copy of goes first
//   (review of #6923: a newer save took this page's own older one, landed late, for another writer's newer record, and lost to it)
//   S11 (red first) a save is told when the last older one of its series ended here; the first, and another series', are told 0
//   S12 (red first) older is what the answers' times say, not the arrival: an older one that arrives late is told nothing, never takes a
//       newer one's place, and goes before it where it reaches further back
//   S13 (red first) at once (the page goes): beside whatever runs, in the place of what it covers; and once more when an older one of its
//       series ended meanwhile, told the time of now; never when a newer one has ended or runs by then
import { describe, it, expect } from 'vitest'
import { createSaveLine, SAVE_RUN_MAX, SAVE_WAIT_MAX_ROWS } from './saveLine'

const rows = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ t: from + i }))
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function rig(o = {}) {
  const started = []
  const floors = []
  const ends = new Map()
  const clock = { t: 1000 }
  const line = createSaveLine({ now: () => clock.t, ...o })
  const put = (key, n = 10, { from = 0, name = key, ...how } = {}) => line.put(key, rows(n, from), (floor) => {
    started.push(name)
    floors.push([name, floor])
    return new Promise((resolve, reject) => ends.set(name, { resolve, reject }))
  }, how)
  const end = async (name, how = 'resolve') => { ends.get(name)[how](new Error('x')); await settle() }
  return { line, put, end, started, floors, clock }
}

describe('the line of saves', () => {
  it('S1 a free place: at once, and the end comes back', async () => {
    const r = rig()
    let over = false
    const p = r.put('A')
    expect(r.started, 'not in the task that asked').toEqual(['A'])
    p.then(() => { over = true })
    await settle()
    expect(over).toBe(false)
    await r.end('A')
    expect(over).toBe(true)
  })
  it('S2 S3 a bounded number at once, the oldest next, also after a failure', async () => {
    const r = rig()
    const back = ['A', 'B', 'C', 'D', 'E'].map((k) => r.put(k))
    expect(SAVE_RUN_MAX).toBe(2)
    expect(r.started, 'more saves than places').toEqual(['A', 'B'])
    expect(back.slice(2), 'a save that waits must not hold its caller').toEqual([null, null, null])
    await settle()
    expect(r.started).toEqual(['A', 'B'])
    await r.end('B', 'reject')
    expect(r.started).toEqual(['A', 'B', 'C'])
    await r.end('A')
    expect(r.started).toEqual(['A', 'B', 'C', 'D'])
    await r.end('C'); await r.end('D'); await r.end('E')
    expect(r.started).toEqual(['A', 'B', 'C', 'D', 'E'])
    expect(r.line.stats()).toMatchObject({ waiting: 0, rows: 0, running: 0, saved: 5, letGo: 0 })
  })
  it('S4 a newer save of the series takes the waiting place, unless the waiting one reaches further back', async () => {
    const r = rig({ runMax: 1 })
    r.put('X')
    r.put('A', 10, { from: 100, name: 'A1' })
    r.put('B')
    r.put('A', 12, { from: 100, name: 'A2' })
    expect(r.line.stats()).toMatchObject({ waiting: 2, rows: 22, replaced: 1 })
    r.put('A', 5, { from: 107, name: 'A3' })                  // only the newest rows: the deeper one must still be saved
    expect(r.line.stats()).toMatchObject({ waiting: 3, rows: 27 })
    await r.end('X')
    expect(r.started, 'the newer one did not keep the place in the line').toEqual(['X', 'A2'])
    r.put('A', 90, { from: 20, name: 'A4' })                  // covers A3
    await r.end('A2'); await r.end('B')
    await r.end('A4')
    expect(r.started, 'a save another one covers ran').toEqual(['X', 'A2', 'B', 'A4'])
    expect(r.line.stats()).toMatchObject({ waiting: 0, running: 0, saved: 4 })
  })
  it('S4b a longer one covers every waiting one of its series', () => {
    const r = rig({ runMax: 1 })
    r.put('X')
    r.put('A', 10, { from: 100, name: 'A1' })
    r.put('A', 5, { from: 107, name: 'A2' })
    r.put('A', 90, { from: 20, name: 'A3' })
    expect(r.line.stats()).toMatchObject({ waiting: 1, rows: 90 })
  })
  it('S5 one series never runs twice at once, and does not stop the others', async () => {
    const r = rig()
    r.put('A', 10, { name: 'A1' })
    expect(r.put('A', 10, { name: 'A2' }), 'the second write of the series waits').toBe(null)
    r.put('B')
    expect(r.started).toEqual(['A1', 'B'])
    await r.end('B')
    expect(r.started).toEqual(['A1', 'B'])
    await r.end('A1')
    expect(r.started).toEqual(['A1', 'B', 'A2'])
  })
  it('S6 past the bound: copies first, then the oldest, never one on a chart', () => {
    const shown = new Set(['A'])
    const spare = new Set(['D'])
    const r = rig({ runMax: 1, maxRows: 30, shown: (k) => shown.has(k), spare: (k) => spare.has(k) })
    r.put('X')
    for (const k of ['A', 'B', 'D']) r.put(k)
    expect(r.line.stats(), 'CONTROL: 30 rows fit').toMatchObject({ waiting: 3, rows: 30, letGo: 0 })
    r.put('E')
    expect(r.line.stats()).toMatchObject({ rows: 30, letGo: 1, letGoSpare: 1 })
    r.put('F')
    expect(r.line.stats()).toMatchObject({ rows: 30, letGo: 2, letGoSpare: 1 })
    r.line.flush()
    expect(r.started, 'D (a copy is there), then B (the oldest not on a chart) were to go').toEqual(['X', 'A', 'E', 'F'])
  })
  it('S6b only series on charts: none is let go', () => {
    const r = rig({ runMax: 1, maxRows: 5, shown: () => true })
    r.put('X'); r.put('A'); r.put('B')
    expect(r.line.stats()).toMatchObject({ waiting: 2, rows: 20, letGo: 0 })
  })
  it('S7 the gate is asked before a start from the line', async () => {
    const asked = []
    let open
    let given = 0
    const r = rig({ runMax: 1, hold: (k) => { asked.push(k); return new Promise((res) => { open = () => res({ done: () => { given++ } }) }) } })
    r.put('A')
    expect(asked, 'its caller has been through the gate').toEqual([])
    r.put('B'); r.put('C')
    await r.end('A')
    expect(asked).toEqual(['B'])
    expect(r.started, 'started while the member presses').toEqual(['A'])
    open(); await settle()
    expect(r.started).toEqual(['A', 'B'])
    expect(given).toBe(0)
    await r.end('B')
    expect(given, 'the ticket was not given back').toBe(1)
    expect(asked).toEqual(['B', 'C'])
  })
  it('S8 flush: all at once, and it ends when they have', async () => {
    const r = rig()
    for (const k of ['A', 'B', 'C', 'D']) r.put(k)
    let over = false
    r.line.flush().then(() => { over = true })
    expect(r.started).toEqual(['A', 'B', 'C', 'D'])
    await r.end('C')
    expect(over).toBe(false)
    await r.end('D')
    expect(over).toBe(true)
  })
  it('S10 (red first) a series the device has no copy of is saved before the ones it has', async () => {
    const r = rig({ runMax: 1, spare: (k) => k.startsWith('D') })
    for (const k of ['X', 'D1', 'A', 'D2', 'B']) r.put(k)
    for (const k of ['X', 'A', 'B', 'D1', 'D2']) await r.end(k)
    expect(r.started).toEqual(['X', 'A', 'B', 'D1', 'D2'])
  })
  it('S11 the floor: when the last older save of the series ended', async () => {
    const r = rig()
    r.put('A', 10, { name: 'A1' }); r.put('A', 10, { name: 'A2' }); r.put('B')
    r.clock.t = 1500
    await r.end('A1')
    expect(r.floors).toEqual([['A1', 0], ['B', 0], ['A2', 1500]])
    r.clock.t = 1700
    await r.end('A2')
    r.clock.t = 1900
    r.put('A', 10, { name: 'A3' })
    r.put('C')
    await r.end('B')
    expect(r.floors.slice(3), 'asked after the older one had ended').toEqual([['A3', 1700]].concat([['C', 0]]))
  })
  it('S12b the older answer, asked for later (a warm answer\'s save after its debounce)', async () => {
    const r = rig()
    r.put('A', 10, { name: 'new', since: 900 })
    await r.end('new')
    r.put('A', 10, { name: 'old', since: 800 })
    expect(r.floors, 'an older answer was written over a newer one').toEqual([['new', 0], ['old', 0]])
    r.clock.t = 1600
    await r.end('old')
    r.put('A', 10, { name: 'newest', since: 950 })
    expect(r.floors[2], 'the last landing of all, for one newer than both').toEqual(['newest', 1600])
  })
  it('S13b no second run over a newer one that has landed', async () => {
    const r = rig()
    r.put('A', 10, { name: 'A1' })
    r.put('A', 10, { name: 'A2', atOnce: true })
    await r.end('A1')                                            // A2 is to run once more...
    r.put('A', 10, { name: 'A3', atOnce: true })
    await r.end('A3')                                            // ...but A3 is there now
    await r.end('A2')
    expect(r.started, 'an older one was written over the newest').toEqual(['A1', 'A2', 'A3'])
    r.clock.t = 1800
    r.put('A', 10, { name: 'A4' })
    expect(r.floors[3][0]).toBe('A4')
  })
  it('S13c three of a series at the page\'s going: only the newest repeats itself, after every older one\'s end', async () => {
    const r = rig()
    r.put('A', 10, { name: 'A1' })
    r.put('A', 10, { name: 'A2', atOnce: true })
    r.put('A', 10, { name: 'A3', atOnce: true })
    r.clock.t = 2000; await r.end('A1')
    r.clock.t = 2100; await r.end('A2')
    expect(r.started, 'A2 wrote its rows again behind the newest').toEqual(['A1', 'A2', 'A3'])
    r.clock.t = 2200; await r.end('A3')
    expect(r.floors.slice(3), 'the newest did not repeat itself').toEqual([['A3', 2200]])
    await r.end('A3')
    expect(r.started).toHaveLength(4)
    expect(r.line.stats()).toMatchObject({ running: 0, waiting: 0, saved: 3 })
  })
  it('S12 the order of the asking, whatever arrives first', async () => {
    const r = rig({ runMax: 1 })
    const [o1, o2, o3, o4] = [r.line.order(), r.line.order(), r.line.order(), r.line.order()]
    r.put('A', 10, { name: 'A2', order: o2 })
    r.put('A', 10, { name: 'A1', order: o1 })
    r.clock.t = 1500
    await r.end('A2')
    expect(r.floors, 'an older save was told that it is the newer one').toEqual([['A2', 0], ['A1', 0]])
    r.put('A', 10, { from: 100, name: 'A4', order: o4 })
    r.put('A', 5, { from: 105, name: 'late', order: o3 })
    expect(r.line.stats(), 'an older save took a newer one\'s place').toMatchObject({ waiting: 1, rows: 10, replaced: 1 })
    r.put('A', 90, { from: 20, name: 'deep', order: o3 })
    expect(r.line.stats()).toMatchObject({ waiting: 2, rows: 100 })
    await r.end('A1'); await r.end('deep')
    expect(r.started, 'the older, deeper one must be written first').toEqual(['A2', 'A1', 'deep', 'A4'])
  })
  it('S13 at once: beside what runs, and once more when an older one ended meanwhile', async () => {
    const r = rig()
    r.put('A', 10, { name: 'A1' }); r.put('B')
    r.put('A', 10, { name: 'A2' }); r.put('C')
    r.clock.t = 2000
    let over = false
    r.put('A', 10, { name: 'A3', atOnce: true }).then(() => { over = true })
    expect(r.started, 'the page is going and its newest save waits').toEqual(['A1', 'B', 'A3'])
    expect(r.line.stats(), 'A2 is in A3').toMatchObject({ waiting: 1, replaced: 1 })
    r.clock.t = 2100
    await r.end('A1')
    r.clock.t = 2200
    await r.end('A3')
    expect(over, 'over although the older one may have won').toBe(false)
    expect(r.floors.filter(([n]) => n === 'A3')).toEqual([['A3', 0], ['A3', 2200]])
    await r.end('A3')
    expect(over).toBe(true)
    // the other way round: the newer one ended first, the older one is no reason to write again
    r.put('D', 10, { name: 'D1', atOnce: true }); r.put('D', 10, { name: 'D2', atOnce: true })
    await r.end('D2'); await r.end('D1')
    expect(r.started.filter((n) => n[0] === 'D')).toEqual(['D1', 'D2'])
  })
  it('S9 the bound is one of rows, about 20 whole histories', () => {
    expect(SAVE_WAIT_MAX_ROWS).toBe(200_000)
    const r = rig()
    for (let i = 0; i < 100; i++) r.put(`K${i}`, 10_000)
    const s = r.line.stats()
    expect(s.rows).toBeLessThanOrEqual(SAVE_WAIT_MAX_ROWS)
    expect(s).toMatchObject({ running: 2, waiting: 20, letGo: 78, waited: 98 })
  })
})
