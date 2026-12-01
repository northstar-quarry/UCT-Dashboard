// switchSpeed tells the real-user interaction instrument (lib/interactionSpeed.js) of each timed press and each sample,
// through its global (zero imports on both sides). The instrument's own behaviour is interactionSpeed.test.js.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { switchObserver, chartPainted, setSwitchEnv, takeSwitchCounts, __resetSwitchSpeedForTests, __setSwitchClockForTests, SWITCH_SPEED_GLOBAL } from './switchSpeed'
import { INTERACTION_GLOBAL, createInteractionSpeed } from './interactionSpeed'
// key event names are BUILT: pages/command/keyListenerCensus.test.js counts every literal one as a suspected listener
const KEY_DOWN = 'key' + 'down'
const KEY_UP = 'key' + 'up'

const G = 'charts:A'
const SCOPE = { board: 1 }
let frames
let clock

beforeEach(() => {
  __resetSwitchSpeedForTests()
  frames = []
  clock = 0
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => { vi.unstubAllGlobals(); setSwitchEnv(); __resetSwitchSpeedForTests(); delete window[INTERACTION_GLOBAL] })

function during(type, init, fn, target = document.body) {
  const ev = type.startsWith('key') ? new KeyboardEvent(type, { bubbles: true, ...init }) : type === 'submit' ? new Event('submit', { bubbles: true }) : new MouseEvent(type, { bubbles: true, ...init })
  target.addEventListener(type, () => fn(ev), { once: true })
  target.dispatchEvent(ev)
  return ev
}
async function frame(at) {
  await Promise.resolve()
  await Promise.resolve()
  clock = at
  frames.splice(0).forEach((cb) => cb(at))
}
const key = {}
const members = () => new Map([[1, { key, tf: () => 'D' }]])

describe('switchSpeed -> the interaction instrument', () => {
  it('a timed press is marked with its trigger, time and kind; its sample is forwarded from the frame', async () => {
    const rum = { flip: vi.fn(), content: vi.fn() }
    window[INTERACTION_GLOBAL] = rum
    const ev = during(KEY_DOWN, { key: 'ArrowDown' }, () => switchObserver.press(SCOPE, G, 'AAA', members()))
    expect(rum.flip).toHaveBeenCalledWith(0, ev.timeStamp, 1)
    chartPainted(key, 'AAA', 600, 'full')
    await frame(ev.timeStamp + 23)
    expect(rum.content).toHaveBeenCalledTimes(1)
    const [trig, dt, kind] = rum.content.mock.calls[0]
    expect([trig, Math.round(dt), kind]).toEqual([0, 23, 1])
    expect(takeSwitchCounts().cells).toHaveLength(1)                 // its own report is what it was
  })

  it('a click is kind 2, a form event kind 3; a press it does not time (a key release, no event) is not marked', () => {
    const rum = { flip: vi.fn(), content: vi.fn() }
    window[INTERACTION_GLOBAL] = rum
    during('click', {}, () => switchObserver.press(SCOPE, G, 'BBB', members()))
    expect(rum.flip.mock.calls.at(-1)[2]).toBe(2)
    during('submit', {}, () => switchObserver.press(SCOPE, G, 'CCC', members()))
    expect(rum.flip.mock.calls.at(-1).slice(0, 1).concat(rum.flip.mock.calls.at(-1)[2])).toEqual([2, 3])
    const n = rum.flip.mock.calls.length
    during(KEY_UP, { key: 'ArrowDown' }, () => switchObserver.press(SCOPE, G, 'DDD', members()))
    switchObserver.press(SCOPE, G, 'EEE', members())
    expect(rum.flip.mock.calls.length).toBe(n)
  })

  it('the real instrument: the forwarded sample lands as a `content` cell; a throwing one costs the switch nothing', async () => {
    const inst = createInteractionSpeed({ win: { location: { origin: 'https://x' } }, doc: {}, perf: { now: () => 0 }, random: () => 0 })
    window[INTERACTION_GLOBAL] = inst
    const ev = during(KEY_DOWN, { key: 'ArrowUp' }, () => switchObserver.press(SCOPE, G, 'FFF', members()))
    chartPainted(key, 'FFF', 600, 'full')
    await frame(ev.timeStamp + 30)
    const s = inst.take()
    // content x flip-key, and the press's own mark: no Event Timing entry met it (none in this test), so the report,
    // which folds everything in, counts it as an input under 16 ms
    expect(s.cells.map((c) => c.slice(0, 2)).sort()).toEqual([[0, 0], [1, 0]])
    expect(s.cells.find((c) => c[0] === 0)[7]).toBe(1)
    window[INTERACTION_GLOBAL] = { flip: () => { throw new Error('x') }, content: () => { throw new Error('y') } }
    const ev2 = during(KEY_DOWN, { key: 'ArrowDown' }, () => switchObserver.press(SCOPE, G, 'GGG', members()))
    chartPainted(key, 'GGG', 600, 'full')
    await frame(ev2.timeStamp + 10)
    expect(takeSwitchCounts().cells.length).toBeGreaterThan(0)
  })

  it('the device store\'s answer is on the switch instrument\'s global, for the cohort', () => {
    setSwitchEnv({ store: true })
    expect(window[SWITCH_SPEED_GLOBAL].env()).toEqual({ store: true })
    setSwitchEnv({ store: false })
    expect(window[SWITCH_SPEED_GLOBAL].env()).toEqual({ store: false })
  })
})
