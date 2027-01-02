// ⭐⭐ (2026-12-13) THE BIG BOARD'S STAGED PREPARATION QUEUE (pressBoard stageRowPrep / enqueueRowPrep / runRowPrepStep):
//   Q1 nothing runs when a chart queues; each scheduled task runs exactly ONE step, the lowest rank first; the queue re-arms
//      until it is empty
//   Q2 a press step (runRowPrepStep) runs ONE step in the caller's task; the rest stay queued for the scheduler
//   Q3 nothing is queued without a staged row whose name stands; a new row drops the old queue; a withdrawn name drops it
//   Q4 #5217's busy rule: a long frame that just ended holds the next step (counted), which runs once the window has passed
//   Q5 ...but a long frame that ran a step's OWN work is no busy page: the next step is not held
//   Q6 the press's own check (pressStepFits) is the busy rule alone, counted as #5217's `busy`
//   Q7 markPressTargets asks the charts showing the centre (with the row), no other
//   Q8 (2026-12-19) after a press's step the rest of the queue runs on the PRESS scheduler (a task each, no input-quiet wait),
//      one chart per task; the window ends (PRESS_PREP_WINDOW_MS) and a new staging ends it: the quiet scheduler again
//   Q9 ...but a measured slow device keeps the input-quiet scheduler after a press
//   Q10 (2026-12-21) a row staged `prompt` (a still mouse on a big board) runs its queue on the PRESS scheduler from the
//      first step, one chart per task; CONTROL: an unprompted staging waits on the quiet one; a measured slow device keeps it
//   Q11 (2027-01-02) a long frame holds no step of a row staged `prompt`, nor one after a press, inside their window (counted, `let`), still one
//      chart per task; CONTROLS: an unprompted staging, a window that ended, a measured slow device, the switch off and the
//      server's kill hold it as Q4 does
// Mutation proof (remote runs): `_tick` running every queued step -> Q1 red; the busy check removed from `_tick` -> Q4 red;
// the own-frame exclusion removed from `_take` -> Q5 red; the name check (`_stands`) removed -> Q3 red; (2026-12-19)
// `_armPrep` always on `_schedule` -> Q2/Q8 red; the slow-device check removed from `_pressing` -> Q9 red.
// (2026-12-21) the `prompt` window not set in stageRowPrep -> Q10 red.
// (2027-01-02) `_pressing()` or `pressBusyPrepOn()` removed from `go` in `_tick` -> Q11's controls red; `go` always false -> Q11 red.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const typed = vi.hoisted(() => new Map())
const median = vi.hoisted(() => ({ ms: null }))
vi.mock('./neighborFrames', async (orig) => ({ ...(await orig()), typedNextFor: (c) => typed.get(String(c || '').toUpperCase()) ?? null }))
vi.mock('./boardVisibility', async (orig) => ({ ...(await orig()), pressRenderMedian: () => median.ms }))

const pb = await import('./pressBoard')
const { CHART_SPEED_COOKIE, __resetChartSpeedForTests } = await import('../../lib/chartSpeed')

const ticks = []
const tick = () => { const t = ticks.shift(); if (t) t() }
const pressTicks = []
const pressTick = () => { const t = pressTicks.shift(); if (t) t() }
const queueOf = (list) => (fn) => { list.push(fn); return () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1) } }
const name = (c, s) => { if (s) typed.set(c, s); else typed.delete(c) }
const stage = (c, s) => { pb.stageRowPrep(c, s); name(c, s) }

beforeEach(() => {
  typed.clear(); ticks.length = 0; pressTicks.length = 0; median.ms = null
  pb.__resetPressBoardForTests()
  pb.__setRowPrepSchedulerForTests(queueOf(ticks), queueOf(pressTicks))
})
afterEach(() => { vi.useRealTimers(); pb.__setRowPrepSchedulerForTests(null, null); pb.__resetPressBoardForTests(); pb.__setPressBusyPrepForTests(null) })

const charts = (n, ran) => Array.from({ length: n }, (_, i) => ({ owner: { i }, step: () => ran.push(i), rank: () => n - i }))

describe('the staged preparation queue', () => {
  it('Q1 nothing runs at the queueing; one step per task, the lowest rank first', () => {
    stage('AAA', 'CCC')
    const ran = []
    for (const c of charts(4, ran)) expect(pb.enqueueRowPrep(c.owner, 'aaa', c.step, c.rank)).toBe(true)
    expect(ran, 'a step ran in the queueing task').toEqual([])
    expect(ticks.length, 'one task armed').toBe(1)
    tick()
    expect(ran, 'one chart per task').toEqual([3])
    tick(); tick(); tick()
    expect(ran).toEqual([3, 2, 1, 0])
    expect(ticks.length, 'nothing left').toBe(0)
    expect(pb.pressBoardStats().prep.steps).toBe(4)
  })

  it('Q2 a press step runs one step now; the rest stay queued', () => {
    stage('AAA', 'CCC')
    const ran = []
    for (const c of charts(3, ran)) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    expect(pb.runRowPrepStep()).toBe(true)
    expect(ran).toEqual([2])
    expect(pb.rowPrepState().queued).toBe(2)
    expect(pressTicks.length, 'the rest re-armed on the press scheduler').toBe(1)
    expect(ticks.length, 'never on the input-quiet one').toBe(0)
    expect(pb.pressBoardStats().prep.pressSteps).toBe(1)
    pressTick(); pressTick()
    expect(ran).toEqual([2, 1, 0])
    expect(pb.runRowPrepStep(), 'an empty queue draws nothing').toBe(false)
  })

  it('Q3 no staged row, a new row, a withdrawn name', () => {
    const ran = []
    const [a, b] = charts(2, ran)
    expect(pb.enqueueRowPrep(a.owner, 'AAA', a.step), 'nothing staged').toBe(false)
    pb.stageRowPrep('AAA', 'CCC')
    expect(pb.enqueueRowPrep(a.owner, 'AAA', a.step), 'staged, but its name was never published').toBe(false)
    name('AAA', 'CCC')
    expect(pb.stagedRowFor('aaa')).toBe('CCC')
    expect(pb.stagedRowFor('BBB'), 'another centre').toBe(null)
    expect(pb.enqueueRowPrep(a.owner, 'AAA', a.step)).toBe(true)
    stage('AAA', 'DDD')
    expect(pb.rowPrepState(), 'a new row dropped the old queue').toEqual({ center: 'AAA', sym: 'DDD', queued: 0 })
    expect(ticks.length).toBe(0)
    pb.enqueueRowPrep(b.owner, 'AAA', b.step)
    name('AAA', 'ZZZ')   // a typed search renamed the centre
    expect(pb.stagedRowFor('AAA')).toBe(null)
    tick()
    expect(ran, 'a step ran for a name that no longer stands').toEqual([])
    expect(pb.rowPrepState().queued).toBe(0)
    expect(pb.stageRowPrep('AAA', 'AAA'), 'never the centre itself').toBe(false)
  })

  it('Q4 a long frame that just ended holds the next step; it runs after the window', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    stage('AAA', 'CCC')
    const ran = []
    for (const c of charts(2, ran)) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    pb.noteLongFrame(performance.now())
    tick()
    expect(ran, 'a step ran right after a long frame').toEqual([])
    expect(pb.pressBoardStats().prep.busy).toBe(1)
    vi.advanceTimersByTime(pb.PRESS_BUSY_WINDOW_MS + 5)
    expect(ticks.length, 'armed again after the window').toBe(1)
    tick()
    expect(ran, 'NON-VACUITY: the step runs once the page is quiet').toEqual([1])
  })

  it("Q5 a long frame that ran a step's own work does not hold the next step", () => {
    stage('AAA', 'CCC')
    const t0 = performance.now()
    const ran = []
    const slow = { owner: {}, step: () => { ran.push('slow'); const end = performance.now() + 3; while (performance.now() < end) { /* the step's own work */ } } }
    pb.enqueueRowPrep(slow.owner, 'AAA', slow.step, () => 0)
    pb.enqueueRowPrep({}, 'AAA', () => ran.push('next'), () => 1)
    tick()
    const t1 = performance.now()
    // the frame that ran the step, as the observer reports it (it began before the step and ended after it)
    pb.__takeLongFramesForTests([{ startTime: t0 - 10, duration: (t1 - t0) + 60 }])
    expect(pb.pageBusyNow(), "a step's own frame made the page busy").toBe(false)
    expect(pb.pressBoardStats().prep.ownLong).toBe(1)
    tick()
    expect(ran).toEqual(['slow', 'next'])
    // CONTROL: a long frame of other work, after the step, is a busy page
    pb.__takeLongFramesForTests([{ startTime: performance.now() + 100, duration: 80 }])
    expect(pb.pageBusyNow(performance.now() + 200), 'NON-VACUITY: another long frame is busy').toBe(true)
  })

  it('Q6 the press check is the busy rule alone', () => {
    const t = 5_000_000
    expect(pb.pressStepFits(t), 'a quiet page').toBe(true)
    pb.noteLongFrame(t - 10)
    expect(pb.pressStepFits(t)).toBe(false)
    expect(pb.pressBoardStats().busy).toBe(1)
    expect(pb.pressBoardStats().big, 'the board size is no refusal here').toBe(0)
  })

  it('Q8 after a press the rest of the row runs one per task, no input-quiet wait; the window and a new row end it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    stage('AAA', 'CCC')
    const ran = []
    for (const c of charts(4, ran)) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    expect(ticks.length, 'CONTROL: before the press, the queue waits for input quiet').toBe(1)
    expect(pressTicks.length).toBe(0)
    pb.runRowPrepStep()
    expect(ran).toEqual([3])
    expect(ticks.length, 'the quiet wait was withdrawn').toBe(0)
    expect(pressTicks.length, 'one task armed').toBe(1)
    pressTick()
    expect(ran, 'one chart per task').toEqual([3, 2])
    expect(pressTicks.length).toBe(1)
    pressTick(); pressTick()
    expect(ran, 'the whole board before the click').toEqual([3, 2, 1, 0])
    expect(pressTicks.length + ticks.length, 'nothing left').toBe(0)
    // the window ends: what is queued after it waits for input quiet again
    stage('AAA', 'DDD')
    const more = []
    for (const c of charts(3, more)) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    pb.runRowPrepStep()
    expect(pressTicks.length).toBe(1)
    vi.advanceTimersByTime(pb.PRESS_PREP_WINDOW_MS + 1)
    pressTick()
    expect(more).toEqual([2, 1])
    expect(pressTicks.length, 'past the window: no press task').toBe(0)
    expect(ticks.length, 'NON-VACUITY: the quiet scheduler again').toBe(1)
    // a new staging ends the window at once
    stage('AAA', 'EEE')
    const third = []
    for (const c of charts(2, third)) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    expect(pressTicks.length, 'a new row is no press').toBe(0)
    expect(ticks.length).toBe(1)
  })

  it('Q9 a measured slow device keeps the input-quiet wait after a press', () => {
    median.ms = pb.PRESS_RENDER_SLOW_MS + 30
    expect(pb.slowPressDevice()).toBe(true)
    stage('AAA', 'CCC')
    const ran = []
    for (const c of charts(3, ran)) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    pb.runRowPrepStep()
    expect(ran).toEqual([2])
    expect(pressTicks.length, 'a slow device stepped without the quiet wait').toBe(0)
    expect(ticks.length).toBe(1)
    // CONTROL: the same press on a fast PC
    median.ms = 20
    stage('AAA', 'DDD')
    for (const c of charts(3, [])) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    pb.runRowPrepStep()
    expect(pressTicks.length, 'NON-VACUITY: a fast PC steps on').toBe(1)
  })

  it('Q10 a prompt staging runs its queue on the press scheduler, one chart per task', () => {
    pb.stageRowPrep('AAA', 'CCC', { prompt: true }); name('AAA', 'CCC')
    const ran = []
    for (const c of charts(3, ran)) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    expect(ran, 'nothing in the queueing task').toEqual([])
    expect(pb.rowPrepPrompt()).toBe(true)
    expect(pressTicks.length, 'armed on the press scheduler').toBe(1)
    expect(ticks.length, 'never on the input-quiet one').toBe(0)
    pressTick()
    expect(ran, 'one chart per task').toEqual([2])
    pressTick(); pressTick()
    expect(ran).toEqual([2, 1, 0])
    // CONTROL: the same row staged without `prompt` waits on the quiet scheduler
    pb.stageRowPrep('AAA', 'DDD'); name('AAA', 'DDD')
    for (const c of charts(2, [])) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    expect(pb.rowPrepPrompt()).toBe(false)
    expect(pressTicks.length).toBe(0)
    expect(ticks.length, 'NON-VACUITY: the quiet scheduler').toBe(1)
    // CONTROL: a measured slow device keeps the input-quiet wait however it was staged
    ticks.length = 0
    median.ms = pb.PRESS_RENDER_SLOW_MS + 30
    pb.stageRowPrep('AAA', 'EEE', { prompt: true }); name('AAA', 'EEE')
    for (const c of charts(2, [])) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
    expect(pressTicks.length, 'a slow device stepped without the quiet wait').toBe(0)
    expect(ticks.length).toBe(1)
  })

  describe('Q11 a long frame just ended (the page drew its rows ahead)', () => {
    const board = (o, n = 3) => {
      pb.stageRowPrep('AAA', 'CCC', o); name('AAA', 'CCC')
      const ran = []
      for (const c of charts(n, ran)) pb.enqueueRowPrep(c.owner, 'AAA', c.step, c.rank)
      pb.noteLongFrame(performance.now())
      return ran
    }
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] }); vi.advanceTimersByTime(5000); localStorage.removeItem(pb.PRESS_BUSY_PREP_KEY); pb.__setPressBusyPrepForTests(null) })

    it('a row a still mouse staged is prepared all the same, one chart per task', () => {
      const ran = board({ prompt: true })
      pressTick()
      expect(ran, 'the step was held').toEqual([2])
      pressTick(); pressTick()
      expect(ran).toEqual([2, 1, 0])
      const p = pb.pressBoardStats().prep
      expect([p.let, p.busy, p.steps]).toEqual([3, 0, 3])
    })

    it('...and so is the rest of a row after its press', () => {
      const ran = board({})
      pb.runRowPrepStep()
      pressTick(); pressTick()
      expect(ran).toEqual([2, 1, 0])
      expect(pb.pressBoardStats().prep.busy).toBe(0)
    })

    it.each([
      ['a row no mouse rests on', () => board({}), ticks],
      ['a measured slow device', () => { median.ms = pb.PRESS_RENDER_SLOW_MS + 30; return board({ prompt: true }) }, ticks],
      ['the switch off', () => { localStorage.setItem(pb.PRESS_BUSY_PREP_KEY, '0'); pb.__setPressBusyPrepForTests(null); return board({ prompt: true }) }, pressTicks],
      ["the server's kill", () => { document.cookie = `${CHART_SPEED_COOKIE}=0; path=/`; __resetChartSpeedForTests(); return board({ prompt: true }) }, pressTicks],
    ])('CONTROL: %s: held for the window, as before', (_, make, queue) => {
      try {
        const ran = make()
        expect(queue.length, 'one task armed').toBe(1)
        queue.shift()()
        expect(ran).toEqual([])
        expect([pb.pressBoardStats().prep.busy, pb.pressBoardStats().prep.let]).toEqual([1, 0])
        vi.advanceTimersByTime(pb.PRESS_BUSY_WINDOW_MS + 5)
        queue.shift()()
        expect(ran, 'NON-VACUITY: it runs once the page is quiet').toEqual([2])
      } finally {
        localStorage.removeItem(pb.PRESS_BUSY_PREP_KEY)
        document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/`; __resetChartSpeedForTests()
      }
    })

    it('CONTROL: once the window is over the rule holds again', () => {
      const ran = board({ prompt: true })
      vi.advanceTimersByTime(pb.PRESS_PREP_WINDOW_MS + 1)
      pb.noteLongFrame(performance.now())
      pressTick()
      expect(ran).toEqual([])
      expect(pb.pressBoardStats().prep.busy).toBe(1)
    })
  })

  it('Q7 markPressTargets aims the charts showing the centre', () => {
    const marked = []
    const offs = [pb.registerPressChart(() => 'AAA', (s) => marked.push([0, s])), pb.registerPressChart(() => 'BBB', (s) => marked.push([1, s])), pb.registerPressChart(() => 'aaa', (s) => marked.push([2, s])), pb.registerPressChart(() => 'AAA')]
    try {
      pb.markPressTargets('AAA', 'ccc')
      expect(marked).toEqual([[0, 'CCC'], [2, 'CCC']])
    } finally { for (const off of offs) off() }
  })
})
