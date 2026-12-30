import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { Unscheduled } from './NoteViewParts'

/** The notes without a date, under the calendar and the timeline: a long pile never buries the page. */
const notes = (n) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, title: `Note ${i + 1}` }))
const chip = (n) => <button key={n.id} type="button">{n.title}</button>
const chips = () => within(screen.getByRole('region', { name: 'Unscheduled' })).getAllByRole('button', { name: /^Note / })

describe('Unscheduled', () => {
  it('shows the first dozen and says how many there are; one press shows them all', () => {
    render(<Unscheduled notes={notes(30)} chip={chip} />)
    expect(screen.getByRole('heading')).toHaveTextContent(/^Unscheduled\s?30$/)
    expect(chips()).toHaveLength(12)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 30' }))
    expect(chips()).toHaveLength(30)
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })

  it('CONTROL: a dozen or fewer are all there, with nothing to press', () => {
    render(<Unscheduled notes={notes(12)} chip={chip} />)
    expect(chips()).toHaveLength(12)
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })

  it('with none it is not drawn, unless the place itself is worth a line (the calendar drops notes on it)', () => {
    const { rerender } = render(<Unscheduled notes={[]} chip={chip} />)
    expect(screen.queryByRole('region')).toBeNull()
    rerender(<Unscheduled notes={[]} chip={chip} empty="Every note has a date." />)
    expect(screen.getByRole('region', { name: 'Unscheduled' })).toHaveTextContent('Every note has a date.')
  })
})
