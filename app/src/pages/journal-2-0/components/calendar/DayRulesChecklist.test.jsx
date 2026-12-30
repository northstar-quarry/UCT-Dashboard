// The day's checklist: ticks are never lost, a failed save is said, a removed item can come back.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DayRulesChecklist from './DayRulesChecklist'

const RULES = [{ id: 'a', label: 'Wait for the open', checked: false }, { id: 'b', label: 'Sized at 1R', checked: false }, { id: 'c', label: 'Stop is in', checked: true }]
const box = (name) => screen.getByRole('checkbox', { name })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('the day\'s checklist', () => {
  it('two ticks right after each other are both kept, while the first is still being saved', async () => {
    const waiting = []
    const onSave = vi.fn(() => new Promise((r) => waiting.push(r)))
    render(<DayRulesChecklist rules={RULES} onSave={onSave} />)
    fireEvent.click(box('Wait for the open'))
    fireEvent.click(box('Sized at 1R'))
    expect(box('Wait for the open')).toBeChecked()
    expect(box('Sized at 1R')).toBeChecked()
    expect(onSave.mock.calls.map(([body]) => body.rules.map((r) => r.checked))).toEqual([[true, false, true], [true, true, true]])
    await act(async () => { waiting.forEach((done) => done(true)) })
  })

  it('a tick that was not saved goes back to what the server has, and says so', async () => {
    render(<DayRulesChecklist rules={RULES} onSave={vi.fn(async () => false)} />)
    fireEvent.click(box('Wait for the open'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Couldn’t save the tick. Try again.'))
    expect(box('Wait for the open')).not.toBeChecked()
  })

  it('an item that was not saved stays in the field', async () => {
    render(<DayRulesChecklist rules={[]} onSave={vi.fn(async () => false)} />)
    fireEvent.change(screen.getByLabelText('New item'), { target: { value: 'No revenge trades' } })
    fireEvent.keyDown(screen.getByLabelText('New item'), { key: 'Enter' })
    await screen.findByRole('alert')
    expect(screen.getByLabelText('New item').value).toBe('No revenge trades')
  })

  it('a removed item can be put back in its place', async () => {
    const onSave = vi.fn(async () => true)
    const { rerender } = render(<DayRulesChecklist rules={RULES} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Sized at 1R' }))
    const left = [RULES[0], RULES[2]]
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ rules: left }))
    rerender(<DayRulesChecklist rules={left} onSave={onSave} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ rules: RULES }))
  })

  it('has a title and a count on the day\'s page, and neither inside a card that is named already', () => {
    const { rerender } = render(<DayRulesChecklist title="Checklist" rules={RULES} onSave={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Checklist' })).toBeInTheDocument()
    expect(screen.getByText('1 of 3 done')).toBeInTheDocument()
    rerender(<DayRulesChecklist rules={RULES} onSave={vi.fn()} />)
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.queryByText('1 of 3 done')).toBeNull()
  })

  it('offers only the standing rules that are not on the list yet', async () => {
    const onSave = vi.fn(async () => true)
    render(<DayRulesChecklist rules={RULES} onSave={onSave} myRules={['sized at 1r ', 'No trades before 10:00', 'Two losses and I stop']} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add my 2 rules to this list' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0].rules.map((r) => r.label)).toEqual([...RULES.map((r) => r.label), 'No trades before 10:00', 'Two losses and I stop'])
  })

  it('a full list has no field, and says why', () => {
    render(<DayRulesChecklist rules={Array.from({ length: 25 }, (_, i) => ({ id: `${i}`, label: `Rule ${i}`, checked: false }))} onSave={vi.fn()} myRules={['One more']} />)
    expect(screen.queryByLabelText('New item')).toBeNull()
    expect(screen.queryByRole('button', { name: /Add my/ })).toBeNull()
    expect(screen.getByText('This list is full: it holds 25 items.')).toBeInTheDocument()
  })
})
