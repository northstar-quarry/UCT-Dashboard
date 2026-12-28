// The day's notes: which box shows the microphone and Assist, and what a fold does when it opens. And the small month.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../VoiceInputButton', () => ({ default: ({ hintDeferred }) => <button type="button" aria-label="Start voice input" data-tip={hintDeferred ? undefined : ''} /> }))
vi.mock('../../../../components/voice/CompassAssistButton', () => ({ default: ({ pageHint }) => <button type="button">Assist: {pageHint}</button> }))
import DayReflection from './DayReflection'
import MiniMonthNav from './MiniMonthNav'

const head = (name) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
const mics = () => screen.queryAllByRole('button', { name: 'Start voice input' })
beforeEach(() => localStorage.clear())
afterEach(cleanup)

describe('the day\'s notes', () => {
  it('opens the ones with words in them; an empty day is four closed folds and no tool', () => {
    render(<DayReflection onSave={vi.fn()} initialRecap="Went well" />)
    expect(screen.getAllByRole('textbox').map((t) => t.getAttribute('aria-label'))).toEqual(['Post-market recap'])
    expect(mics()).toHaveLength(0)
  })

  it('a day to come opens on its plan', () => {
    render(<DayReflection onSave={vi.fn()} toCome />)
    expect(screen.getAllByRole('textbox').map((t) => t.getAttribute('aria-label'))).toEqual(['Pre-market prep'])
  })

  it('an empty box that is opened has the caret; one with words is opened to be read', () => {
    render(<DayReflection onSave={vi.fn()} initialNotes="Patient" />)
    fireEvent.click(head('Mid-day review'))
    expect(screen.getByRole('textbox', { name: 'Mid-day review' })).toHaveFocus()
    fireEvent.click(head('General notes'))
    expect(head('General notes').textContent).toBe('General notesPatient')       // closed: its first line
    fireEvent.click(head('General notes'))
    expect(screen.getByRole('textbox', { name: 'General notes' })).not.toHaveFocus()
  })

  it('only the box written in last shows its tools, and the microphone\'s tip is there once', () => {
    const { container } = render(<DayReflection onSave={vi.fn()} initialPrep="a" initialNotes="b" />)
    const shown = () => [...container.querySelectorAll('[data-on]')]
    fireEvent.focus(screen.getByRole('textbox', { name: 'Pre-market prep' }))
    fireEvent.focus(screen.getByRole('textbox', { name: 'General notes' }))
    expect(shown()).toHaveLength(1)
    expect(shown()[0].textContent).toMatch(/General notes/)
    expect(container.querySelectorAll('[data-tip]')).toHaveLength(1)
    localStorage.setItem('voice.dictation.hintSeen', '1')                          // closed in one box: gone from every box
    fireEvent.focus(screen.getByRole('textbox', { name: 'Pre-market prep' }))
    expect(container.querySelectorAll('[data-tip]')).toHaveLength(0)
  })
})

describe('the small month', () => {
  it('its arrows turn the month and leave the day alone; a day is picked by its button', () => {
    const onDay = vi.fn()
    render(<MiniMonthNav date="2026-06-02" onDay={onDay} />)
    expect(screen.getByRole('button', { name: 'Tuesday, June 2, 2026' }).getAttribute('aria-current')).toBe('page')
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(screen.getByText('May 2026')).toBeInTheDocument()
    expect(onDay).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Friday, May 29, 2026' }))
    expect(onDay).toHaveBeenCalledWith('2026-05-29')
  })
  it('comes back to the month of the day when another day is opened', () => {
    const { rerender } = render(<MiniMonthNav date="2026-06-02" onDay={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    rerender(<MiniMonthNav date="2026-06-03" onDay={vi.fn()} />)
    expect(screen.getByText('June 2026')).toBeInTheDocument()
  })
})
