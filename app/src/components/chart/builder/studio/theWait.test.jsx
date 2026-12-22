// The wait says only what the browser knows (member-experience audit 2026-12-21, item 4): the request left, how long
// earlier turns took here, how long this one has gone, and that it has gone past what is usual. No stage is invented.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { mergeChartSettings } from '../../chartDefaults'
import {
  WAIT_WORKING, WAIT_LONG, WAIT_LONG_NOTE, LONG_AFTER_MS, MIN_SAMPLES, MAX_SAMPLES, TURN_TIMES_KEY,
  readTurnTimes, recordTurnTime, typicalMs, turnKindOf, wasAnswered, typicalWords, elapsedWords, longAfterMs, waitWords,
} from './waitWords'
import WaitLine from './WaitLine'
import IndicatorStudio from './IndicatorStudio'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map(() => 0) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

function box(initial = {}) {
  const held = new Map(Object.entries(initial))
  return { getItem: (k) => (held.has(k) ? held.get(k) : null), setItem: (k, v) => { held.set(k, String(v)) }, held }
}

afterEach(() => { cleanup(); vi.useRealTimers(); try { window.localStorage.removeItem(TURN_TIMES_KEY) } catch { /* none */ } })

describe('the words of the wait', () => {
  it('starts by saying the request left, and nothing about a stage nobody can see', () => {
    const w = waitWords(0)
    expect(w).toEqual({ long: false, stage: WAIT_WORKING, lines: [] })
    expect(WAIT_WORKING).toBe('Sent. The UCT Agent is working on it.')
    for (const made of ['Reading', 'Matching', 'Checking it on your chart', 'Drawing']) {
      expect([WAIT_WORKING, WAIT_LONG, WAIT_LONG_NOTE].join(' ')).not.toContain(made)
    }
  })

  it.each([
    [0, ''], [9_999, ''], [10_000, 'About 10 seconds so far.'], [19_500, 'About 10 seconds so far.'],
    [47_000, 'About 40 seconds so far.'], [60_000, 'Over a minute so far.'], [119_000, 'Over a minute so far.'],
    [125_000, 'Over 2 minutes so far.'],
  ])('says how long it has gone in round words: %i ms -> "%s"', (ms, said) => {
    expect(elapsedWords(ms)).toBe(said)
    expect(said).not.toMatch(/\d+s\b/)                 // never a ticking "12s"
  })

  it.each([
    [8_000, 'words', 'Here it has usually answered in about 8 seconds.'],
    [1_200, 'words', 'Here it has usually answered in about 1 second.'],
    [27_000, 'picture', 'With a picture it has usually answered in about 25 seconds.'],
    [62_000, 'words', 'Here it has usually answered in about a minute.'],
    [118_000, 'picture', 'With a picture it has usually answered in about 2 minutes.'],
  ])('says what is usual from a measured time: %i ms (%s)', (ms, kind, said) => {
    expect(typicalWords(ms, kind)).toBe(said)
  })

  it('says nothing about what is usual when nothing was measured', () => {
    for (const none of [null, undefined, 0, -5, NaN, 'soon']) expect(typicalWords(none)).toBe('')
    expect(waitWords(4_000).lines).toEqual([])
  })

  it('past what is usual it says it is still working, with what a member can count on', () => {
    expect(longAfterMs(8_000)).toBe(12_000)
    expect(longAfterMs(2_000)).toBe(10_000)            // never called long inside ten seconds
    expect(longAfterMs(null)).toBe(LONG_AFTER_MS)
    const late = waitWords(12_000, { typical: 8_000 })
    expect(late).toEqual({ long: true, stage: WAIT_LONG, lines: ['About 10 seconds so far.', WAIT_LONG_NOTE] })
    // controls: the same moment is not long for a slower usual, and an unmeasured turn waits for LONG_AFTER_MS
    expect(waitWords(12_000, { typical: 40_000 })).toEqual({ long: false, stage: WAIT_WORKING,
      lines: ['About 10 seconds so far.', 'Here it has usually answered in about 40 seconds.'] })
    expect(waitWords(LONG_AFTER_MS - 1).long).toBe(false)
    expect(waitWords(LONG_AFTER_MS).long).toBe(true)
  })
})

describe('what is usual is measured in this browser', () => {
  it('needs a few answered turns before it is believed, and is their middle', () => {
    const s = box()
    expect(typicalMs('words', s)).toBeNull()
    recordTurnTime('words', 6_000, s)
    recordTurnTime('words', 30_000, s)
    expect(readTurnTimes(s).words).toHaveLength(MIN_SAMPLES - 1)
    expect(typicalMs('words', s)).toBeNull()
    recordTurnTime('words', 9_000, s)
    expect(typicalMs('words', s)).toBe(9_000)          // the middle, not the mean (15,000)
    recordTurnTime('words', 11_000, s)
    expect(typicalMs('words', s)).toBe(10_000)
  })

  it('keeps a picture turn apart from a turn of words', () => {
    const s = box()
    for (const ms of [30_000, 34_000, 38_000]) recordTurnTime('picture', ms, s)
    expect(typicalMs('picture', s)).toBe(34_000)
    expect(typicalMs('words', s)).toBeNull()
  })

  it('keeps the newest turns only, and durations only', () => {
    const s = box()
    for (let i = 1; i <= MAX_SAMPLES + 5; i += 1) recordTurnTime('words', i * 1000, s)
    expect(readTurnTimes(s).words).toHaveLength(MAX_SAMPLES)
    expect(readTurnTimes(s).words[0]).toBe(6_000)
    expect(JSON.parse(s.held.get(TURN_TIMES_KEY))).toEqual({ words: readTurnTimes(s).words, picture: [] })
  })

  it('takes no time that is not one, and reads a broken record as none', () => {
    const s = box()
    for (const bad of [0, -1, NaN, Infinity, '9000', 11 * 60_000]) expect(recordTurnTime('words', bad, s)).toBe(false)
    expect(recordTurnTime('other', 5_000, s)).toBe(false)
    expect(s.held.size).toBe(0)
    expect(typicalMs('words', box({ [TURN_TIMES_KEY]: '{not json' }))).toBeNull()
    expect(typicalMs('words', box({ [TURN_TIMES_KEY]: JSON.stringify({ words: [5000, 'x', -3, 7000, 6000] }) }))).toBe(6_000)
  })

  it('times a turn the door answered, never a stopped wait, a lost connection or a refusal', () => {
    const member = { role: 'member', text: 'x' }
    for (const kind of ['created', 'patched', 'script', 'script-js', 'answer', 'question', 'unsupported']) {
      expect(wasAnswered([member, { role: 'uct', kind }])).toBe(true)
    }
    for (const kind of ['stopped', 'refusal', 'undo', 'flip']) expect(wasAnswered([member, { role: 'uct', kind }])).toBe(false)
    expect(wasAnswered([member])).toBe(false)
    expect(wasAnswered([])).toBe(false)
  })

  it('reads the kind of the turn from the member\'s newest message', () => {
    expect(turnKindOf([{ role: 'member', text: 'a' }])).toBe('words')
    expect(turnKindOf([{ role: 'member', text: 'a', picture: 'chart.png' }])).toBe('picture')
    expect(turnKindOf([{ role: 'member', text: 'a', picture: 'chart.png' }, { role: 'uct', kind: 'created' }, { role: 'member', text: 'b' }])).toBe('words')
  })
})

describe('the wait line in the dock', () => {
  beforeEach(() => { vi.useFakeTimers() })
  const stage = () => screen.getByTestId('create-indicator-wait-stage').textContent
  const lines = () => screen.queryAllByTestId('create-indicator-wait-line').map((n) => n.textContent)

  it('moves from working to still working as the time passes, and only the sentence is announced', () => {
    render(<WaitLine onStop={() => {}} typical={8_000} />)
    expect(stage()).toBe(WAIT_WORKING)
    expect(lines()).toEqual(['Here it has usually answered in about 8 seconds.'])
    expect(screen.getByTestId('create-indicator-working').getAttribute('data-long')).toBe('false')
    act(() => { vi.advanceTimersByTime(10_500) })
    expect(stage()).toBe(WAIT_WORKING)
    expect(lines()).toEqual(['About 10 seconds so far.', 'Here it has usually answered in about 8 seconds.'])
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(stage()).toBe(WAIT_LONG)
    expect(lines()).toEqual(['About 10 seconds so far.', WAIT_LONG_NOTE])
    expect(screen.getByTestId('create-indicator-working').getAttribute('data-long')).toBe('true')
    // the announced region is the sentence alone: the time under it changes without being read out
    const live = screen.getByRole('status')
    expect(live.textContent).toBe(WAIT_LONG)
    expect(screen.getByTestId('create-indicator-working').querySelectorAll('[aria-live]')).toHaveLength(1)
  })

  it('with nothing measured it promises no time, and says still working at the unmeasured mark', () => {
    render(<WaitLine onStop={() => {}} />)
    expect(lines()).toEqual([])
    act(() => { vi.advanceTimersByTime(LONG_AFTER_MS - 2_000) })
    expect(stage()).toBe(WAIT_WORKING)
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(stage()).toBe(WAIT_LONG)
    expect(screen.getByTestId('create-indicator-working').textContent).not.toMatch(/\d+s\b/)
  })

  it('Stop is there from the first moment and gives up the wait', () => {
    const onStop = vi.fn()
    render(<WaitLine onStop={onStop} />)
    fireEvent.click(screen.getByTestId('create-indicator-stop'))
    expect(onStop).toHaveBeenCalledTimes(1)
  })
})

describe('in the studio', () => {
  const answer = { ok: true, disposition: 'answer', turn: 'patch', reply: 'A moving average smooths price.', notUnderstood: [], unavailable: [],
    envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'answer', ops: [] } }
  function mount(converse) {
    render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}} converse={converse} />)
  }
  async function send(text) {
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  }

  it('an answered turn is timed and the next wait says what is usual; the made-up steps are gone', async () => {
    window.localStorage.setItem(TURN_TIMES_KEY, JSON.stringify({ words: [7_000, 9_000], picture: [] }))
    let release
    mount(vi.fn(() => new Promise((r) => { release = r })))
    await send('what is a moving average')
    expect(screen.getByTestId('create-indicator-wait-stage').textContent).toBe(WAIT_WORKING)
    expect(screen.queryAllByTestId('create-indicator-wait-line')).toHaveLength(0)       // two turns measured: not yet believed
    expect(screen.queryByTestId('create-indicator-step')).toBeNull()
    expect(screen.getByTestId('create-indicator-working').textContent).not.toMatch(/Drawing it|Reading your idea/)
    await act(async () => { release(answer) })
    expect(screen.queryByTestId('create-indicator-working')).toBeNull()
    expect(readTurnTimes().words).toHaveLength(3)
    await send('and an exponential one')
    expect(screen.getAllByTestId('create-indicator-wait-line').map((n) => n.textContent).join(' ')).toMatch(/^Here it has usually answered in about \d+ seconds?\.$/)
    await act(async () => { release(answer) })
  })

  it('a wait the member stopped is not timed', async () => {
    mount(vi.fn(({ signal }) => new Promise((r) => {
      signal.addEventListener('abort', () => r({ ok: false, gate: 'client:stopped', reason: '', notUnderstood: [], unavailable: [] }))
    })))
    await send('add a 20 ema')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-stop')) })
    expect(screen.queryByTestId('create-indicator-working')).toBeNull()
    expect(readTurnTimes().words).toHaveLength(0)
  })
})
