// (2026-12-25) The wait announces the stage the SERVER names (`turnStages.js`), never one it invents; with none it says
// what it always said. Once the program is drawn ahead of its words it no longer says nothing on the chart changes.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'
import WaitLine from './WaitLine'
import { STAGE_WORDS, DRAWN_EARLY_NOTE, stageWords } from './turnStages'
import { WAIT_WORKING, WAIT_LONG, WAIT_LONG_NOTE } from './waitWords'

afterEach(() => { cleanup(); vi.useRealTimers() })

const stage = () => screen.getByTestId('create-indicator-wait-stage').textContent
const lines = () => screen.queryAllByTestId('create-indicator-wait-line').map((n) => n.textContent)

describe('the words of each stage', () => {
  it('one short plain sentence for each of the server’s stages, and none for anything else', () => {
    expect(Object.keys(STAGE_WORDS)).toEqual(['writing', 'testing', 'fixing', 'checking', 'explaining'])
    for (const w of Object.values(STAGE_WORDS)) expect(w.split(' ').length).toBeLessThanOrEqual(6)
    for (const none of [null, undefined, '', 'thinking', 'constructor', 'toString', 7]) expect(stageWords(none)).toBe('')
  })
})

describe('the wait with a stage', () => {
  it('announces the stage the server named', () => {
    render(<WaitLine onStop={() => {}} serverStage="testing" />)
    expect(stage()).toBe('Testing it on your chart')
  })

  it('CONTROL: with no stage, or one it does not know, it says what it always said', () => {
    render(<WaitLine onStop={() => {}} serverStage="pondering" />)
    expect(stage()).toBe(WAIT_WORKING)
    cleanup()
    render(<WaitLine onStop={() => {}} />)
    expect(stage()).toBe(WAIT_WORKING)
  })

  it('past what is usual it keeps the stage and says it is taking longer', () => {
    vi.useFakeTimers()
    let t = 0
    render(<WaitLine onStop={() => {}} typical={8_000} serverStage="fixing" now={() => t} />)
    act(() => { t = 13_000; vi.advanceTimersByTime(1000) })
    expect(stage()).toBe(STAGE_WORDS.fixing)
    expect(lines()).toEqual([WAIT_LONG, 'About 10 seconds so far.', WAIT_LONG_NOTE])
  })

  it('once the program is drawn early it says so, and never that nothing on the chart changes', () => {
    vi.useFakeTimers()
    let t = 0
    render(<WaitLine onStop={() => {}} typical={8_000} serverStage="checking" drawn now={() => t} />)
    act(() => { t = 13_000; vi.advanceTimersByTime(1000) })
    expect(stage()).toBe('Checking the explanation')
    expect(lines()).toEqual([WAIT_LONG, 'About 10 seconds so far.', DRAWN_EARLY_NOTE])
    expect(lines()).not.toContain(WAIT_LONG_NOTE)
  })
})
