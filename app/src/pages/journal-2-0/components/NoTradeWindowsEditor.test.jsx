import { useState } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import NoTradeWindowsEditor from './NoTradeWindowsEditor'

// Stateful test harness — the editor is fully controlled, so a parent must
// own the value array. This wrapper plays that role and surfaces the
// latest array via an `onLatest` callback so assertions are easy.
function Stateful({ initial = [], onLatest }) {
  const [value, setValue] = useState(initial)
  return (
    <NoTradeWindowsEditor
      value={value}
      onChange={(next) => { setValue(next); onLatest?.(next) }}
    />
  )
}

describe('NoTradeWindowsEditor', () => {
  it('shows each time with its name, and every field says which it is', () => {
    const value = [
      { start: '11:30', end: '13:30', label: 'Lunch' },
      { start: '09:30', end: '09:45', label: '' },
    ]
    render(<NoTradeWindowsEditor value={value} onChange={() => {}} />)
    expect(screen.getByLabelText('No-trade time 1, from')).toHaveValue('11:30')
    expect(screen.getByLabelText('No-trade time 1, to')).toHaveValue('13:30')
    expect(screen.getByLabelText('No-trade time 1, name')).toHaveValue('Lunch')
    expect(screen.getByLabelText('No-trade time 2, from')).toHaveValue('09:30')
  })

  it('Add a time appends an empty row, and the keyboard is in it', async () => {
    const user = userEvent.setup()
    const onLatest = vi.fn()
    render(<Stateful initial={[{ start: '11:30', end: '13:30', label: '' }]} onLatest={onLatest} />)
    await user.click(screen.getByRole('button', { name: 'Add a time' }))
    expect(onLatest).toHaveBeenLastCalledWith([
      { start: '11:30', end: '13:30', label: '' },
      { start: '', end: '', label: '' },
    ])
    expect(screen.getByLabelText('No-trade time 2, from')).toHaveFocus()
  })

  it('changing a field calls onChange with updated list', () => {
    const onLatest = vi.fn()
    render(
      <Stateful
        initial={[{ start: '11:30', end: '13:30', label: '' }]}
        onLatest={onLatest}
      />,
    )
    fireEvent.change(screen.getByLabelText('No-trade time 1, from'), { target: { value: '12:00' } })
    expect(onLatest).toHaveBeenLastCalledWith([{ start: '12:00', end: '13:30', label: '' }])
  })

  it('the cross takes the row away, and the keyboard stands on the button that adds one', async () => {
    const user = userEvent.setup()
    const onLatest = vi.fn()
    render(
      <Stateful
        initial={[{ start: '11:30', end: '13:30', label: 'Lunch' }]}
        onLatest={onLatest}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Remove no-trade time 1' }))
    expect(onLatest).toHaveBeenLastCalledWith([])
    expect(screen.getByRole('button', { name: 'Add a time' })).toHaveFocus()
  })

  it('what is wrong with a row stands under that row, and only its fields are marked', () => {
    const value = [{ start: '11:30', end: '13:30', label: '' }, { start: '13:00', end: '11:30', label: '' }]
    render(<NoTradeWindowsEditor value={value} onChange={() => {}} problems={['', 'The end must be later than the start.']} />)
    expect(screen.getByRole('alert')).toHaveTextContent('The end must be later than the start.')
    expect(screen.getByLabelText('No-trade time 2, from')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('No-trade time 1, from')).not.toHaveAttribute('aria-invalid')
  })
})
