// (2026-12-09, plan D1) the dock's steps follow what the door REALLY does, never backwards
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ThinkingSteps } from './IndicatorStudio'
import { stepOfStage, stageNote } from './stageWords'
import { stageOf } from './useIndicatorConversation'

describe('real turn progress', () => {
  it('the steps follow the door stage, not the timers', () => {
    render(<ThinkingSteps onStop={() => {}} stage={{ stage: 'checking' }} />)
    const states = screen.getAllByTestId('create-indicator-step').map((li) => li.dataset.state)
    expect(states).toEqual(['done', 'done', 'done', 'now', 'next'])
    expect(screen.getByTestId('create-indicator-step-note').textContent).toMatch(/chart/)
  })

  it('CONTROL: with no stage the first step is current (timers drive it)', () => {
    render(<ThinkingSteps onStop={() => {}} />)
    expect(screen.getAllByTestId('create-indicator-step')[0].dataset.state).toBe('now')
    expect(screen.queryByTestId('create-indicator-step-note')).toBe(null)
  })

  it('a stage never moves the dock backwards, and keeps the lane and size', () => {
    let s = stageOf(null, { stage: 'writing', lane: 'pine' })
    s = stageOf(s, { stage: 'writing', written: 2400 })
    s = stageOf(s, { stage: 'matching' })
    expect(s).toEqual({ stage: 'writing', lane: 'pine', written: 2400 })
    expect(stepOfStage(s)).toBe(2)
    expect(stageNote(s)).toBe('Writing a Pine script · 2.4k characters so far')
    expect(stageOf(s, { stage: 'nonsense' })).toBe(s)
  })

  it('a repair says it is improving after a check', () => {
    expect(stageNote({ stage: 'improving', lane: 'formula' })).toBe('Improving the formula after a check')
  })
})
