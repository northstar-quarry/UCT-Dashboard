// A request given up here is still running on the door (member-experience audit 2026-12-21, item 4: Stop). The next
// request can come back "one at a time" (`rate:busy`); it then says the stopped request is still finishing and by when
// it will have ended, never that the member is "sending requests faster than the UCT Agent can take them".
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { mergeChartSettings } from '../../chartDefaults'
import { TURN_CEILING_MS } from '../authoring/authoringSession'
import { BUSY_WORDS, busyWords, endsWithin } from './busyWords'
import { noteGivenUp, stillFinishingLeftS, withStillFinishing, __forgetGivenUp } from './stoppedTurn'
import { friendlyRefusal } from './plainWords'
import { dockPlain } from './dockText'
import IndicatorStudio from './IndicatorStudio'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map(() => 0) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

const OLD_WORDS = "You're sending requests faster than the UCT Agent can take them. Wait a minute, then try again."
const busyEntry = (extra = {}) => ({ role: 'uct', kind: 'refusal', gate: 'rate:busy', reason: 'the UCT Agent is still working on your previous request', lines: [OLD_WORDS, 'Nothing changed.'], ...extra })
const T0 = 1_800_000_000_000

beforeEach(() => { __forgetGivenUp() })
afterEach(() => { cleanup(); __forgetGivenUp() })

describe('the words', () => {
  it.each([
    [90, 'within a minute and a half'], [61, 'within a minute and a half'], [60, 'within a minute'], [31, 'within a minute'],
    [30, 'within half a minute'], [1, 'within half a minute'],
  ])('%i seconds left is said as "%s"', (left, said) => {
    expect(endsWithin(left)).toBe(said)
    expect(busyWords(left)).toBe(`Your last request was stopped here, but it is still finishing on our side, so this one was not taken and nothing on your chart changed. It ends by itself ${said}. Then send this again.`)
  })

  it.each([[null], [undefined], [0], [-4], [NaN], [Infinity], ['40']])('CONTROL with no stopped request in hand (%s) it is the plain sentence', (left) => {
    expect(busyWords(left)).toBe(BUSY_WORDS)
  })

  it('neither sentence blames the member, counts seconds or ends mid-thought', () => {
    for (const s of [BUSY_WORDS, busyWords(75), busyWords(45), busyWords(10)]) {
      expect(s).not.toMatch(/faster than|too many|\d/)
      expect(s).toMatch(/nothing on your chart changed/)
      expect(s).toMatch(/[a-z]\.$/)
    }
  })
})

describe('how long the stopped request may still run', () => {
  it('nothing was given up: nothing is known', () => {
    expect(stillFinishingLeftS(T0)).toBeNull()
  })

  it('counts down from the press for one turn ceiling, then is over', () => {
    noteGivenUp(T0)
    expect(stillFinishingLeftS(T0)).toBe(TURN_CEILING_MS / 1000)
    expect(stillFinishingLeftS(T0 + 1_000)).toBe(TURN_CEILING_MS / 1000 - 1)
    expect(stillFinishingLeftS(T0 + 59_400)).toBe(31)
    expect(stillFinishingLeftS(T0 + TURN_CEILING_MS - 1)).toBe(1)
    expect(stillFinishingLeftS(T0 + TURN_CEILING_MS)).toBeNull()
    expect(stillFinishingLeftS(T0 + 10 * TURN_CEILING_MS)).toBeNull()
  })

  it('CONTROL a clock that went backwards claims nothing', () => {
    noteGivenUp(T0)
    expect(stillFinishingLeftS(T0 - 5_000)).toBeNull()
  })

  it('the newest press is the one counted from; a press with no time is not one', () => {
    noteGivenUp(T0)
    noteGivenUp(T0 + 30_000)
    expect(stillFinishingLeftS(T0 + 100_000)).toBe(20)
    noteGivenUp(NaN)
    expect(stillFinishingLeftS(T0 + 100_000)).toBe(20)
  })
})

describe('the outcome of the next turn', () => {
  it('a busy answer inside that time carries how long is left', () => {
    noteGivenUp(T0)
    const out = withStillFinishing({ ok: false, entries: [busyEntry()] }, T0 + 20_000)
    expect(out.entries[0].stoppedLeftS).toBe(70)
    expect(out.entries[0].lines).toEqual(busyEntry().lines)
  })

  it('CONTROLS: no request given up, the time passed, another refusal, an answer: each comes back as it was given', () => {
    const busy = { ok: false, entries: [busyEntry()] }
    expect(withStillFinishing(busy, T0)).toBe(busy)
    noteGivenUp(T0)
    expect(withStillFinishing(busy, T0 + TURN_CEILING_MS + 1)).toBe(busy)
    const timeout = { ok: false, entries: [{ role: 'uct', kind: 'refusal', gate: 'internal:timeout', lines: ['x'] }] }
    expect(withStillFinishing(timeout, T0 + 1_000)).toBe(timeout)
    const hourly = { ok: false, entries: [{ role: 'uct', kind: 'refusal', gate: 'http:429', lines: ['x'] }] }
    expect(withStillFinishing(hourly, T0 + 1_000)).toBe(hourly)
    const answer = { ok: true, entries: [{ role: 'uct', kind: 'answer', gate: 'rate:busy', lines: ['x'] }] }
    expect(withStillFinishing(answer, T0 + 1_000)).toBe(answer)
    expect(withStillFinishing(null, T0 + 1_000)).toBeNull()
  })
})

describe('what the dock says', () => {
  it('after a stop: the stopped request is still finishing, and the same words go again in one press', () => {
    const r = friendlyRefusal({ ...busyEntry(), words: 'add a 20 ema', stoppedLeftS: 70 })
    expect(r).toEqual({ tone: 'retry', text: busyWords(70), steps: [{ label: 'Try again', message: 'add a 20 ema' }] })
    expect(dockPlain(busyEntry({ stoppedLeftS: 70 }), { words: 'add a 20 ema' })).toContain(busyWords(70))
  })

  it('with no stop behind it: the plain sentence, whole (it was cut to "Wait a minute, then")', () => {
    const r = friendlyRefusal({ ...busyEntry(), words: 'add a 20 ema' })
    expect(r.text).toBe(BUSY_WORDS)
    expect(r.text).not.toMatch(/\bthen$/)
    expect(r.steps).toEqual([{ label: 'Try again', message: 'add a 20 ema' }])
  })

  it('there is always a next step, with no words to send again too', () => {
    expect(friendlyRefusal(busyEntry()).steps).toHaveLength(1)
  })

  it('CONTROL the hourly limit and a timed-out turn are worded as before, whatever is passed', () => {
    const hourly = { gate: 'http:429', kind: 'refusal', lines: ['You’ve sent a lot of requests this hour. Try again in 12 minutes.'], words: 'x y z' }
    expect(friendlyRefusal({ ...hourly, stoppedLeftS: 70 })).toEqual(friendlyRefusal(hourly))
    const late = { gate: 'internal:timeout', kind: 'refusal', lines: ['I ran out of time building that, so nothing changed.'], words: 'x y z' }
    expect(friendlyRefusal({ ...late, stoppedLeftS: 70 })).toEqual(friendlyRefusal(late))
    expect(friendlyRefusal(hourly).text).not.toBe(BUSY_WORDS)
  })
})

describe('in the studio', () => {
  const busy = { ok: false, gate: 'rate:busy', reason: 'the UCT Agent is still working on your previous request -- wait for it to finish, then try again', notUnderstood: [], unavailable: [] }
  function mount(converse) {
    render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}} converse={converse} />)
  }
  async function send(text) {
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  }
  const dock = () => document.body.textContent

  it('Stop, then send again while the door is still on the stopped request', async () => {
    let calls = 0
    mount(vi.fn(({ signal }) => {
      calls += 1
      if (calls > 1) return Promise.resolve(busy)
      return new Promise((r) => { signal.addEventListener('abort', () => r({ ok: false, gate: 'client:stopped', reason: '', notUnderstood: [], unavailable: [] })) })
    }))
    await send('add a 20 ema')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-stop')) })
    await send('add a 20 ema')
    expect(dock()).toContain(busyWords(TURN_CEILING_MS / 1000))
    expect(dock()).not.toContain('faster than')
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0)
  })

  it('CONTROL a busy answer with no Stop before it says the plain sentence', async () => {
    mount(vi.fn(() => Promise.resolve(busy)))
    await send('add a 20 ema')
    expect(dock()).toContain(BUSY_WORDS)
    expect(dock()).not.toContain('was stopped here')
  })

  it('a dock closed on a request in flight counts as giving it up', async () => {
    mount(vi.fn(() => new Promise(() => {})))
    await send('add a 20 ema')
    expect(stillFinishingLeftS()).toBeNull()
    cleanup()
    expect(stillFinishingLeftS()).toBeGreaterThan(80)
  })

  it('CONTROL a dock closed with nothing in flight gives nothing up', async () => {
    mount(vi.fn(() => Promise.resolve(busy)))
    await send('add a 20 ema')
    cleanup()
    expect(stillFinishingLeftS()).toBeNull()
  })
})
