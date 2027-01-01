// What every form of the Journal has in common (formParts.jsx): how it closes, how it says what is wrong, how its fields behave.
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FormWindow, MainButton, NumberField, Result, SetupField, TagFields, TextField } from './formParts'

function Form({ onClose = () => {}, onEdit, problem = '', wrong = false }) {
  const [symbol, setSymbol] = useState('')
  const [shares, setShares] = useState('10')
  return (
    <FormWindow title="Log open position" note="Default" onClose={onClose} onEdit={onEdit} problem={problem} foot={<MainButton>Save position</MainButton>}>
      <TextField label="Symbol" needed hint="The ticker." value={symbol} onChange={setSymbol} />
      <NumberField label="Shares" needed wrong={wrong} value={shares} onChange={setShares} />
    </FormWindow>
  )
}
const pressBeside = () => fireEvent.mouseDown(screen.getByRole('dialog').parentElement)

describe('a form of the Journal', () => {
  it('is named by its title, and a field that cannot stay empty has a star', () => {
    render(<Form />)
    expect(screen.getByRole('dialog', { name: /^Log open position/ })).toBeInTheDocument()
    expect(screen.getByLabelText('Symbol *')).toHaveValue('')
    expect(screen.getByText('The ticker.')).toBeInTheDocument()
  })

  it('a press beside it closes one that nothing was typed in, and never one that something was', () => {
    const onClose = vi.fn(); const onEdit = vi.fn()
    render(<Form onClose={onClose} onEdit={onEdit} />)
    pressBeside()
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.input(screen.getByLabelText('Symbol *'), { target: { value: 'NVDA' } })
    expect(onEdit).toHaveBeenCalledTimes(1)
    pressBeside()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Symbol *')).toHaveValue('NVDA')
  })

  it('says what is wrong right above the button that was pressed, and puts the keyboard in the field that is wrong', () => {
    const { rerender } = render(<Form />)
    expect(screen.queryByRole('alert')).toBeNull()
    rerender(<Form problem="Shares must be more than 0." wrong />)
    const said = screen.getByRole('alert')
    expect(said).toHaveTextContent('Shares must be more than 0.')
    expect(said.compareDocumentPosition(screen.getByRole('button', { name: 'Save position' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByLabelText('Shares *')).toHaveFocus()
    expect(screen.getByLabelText('Shares *')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Symbol *')).not.toHaveAttribute('aria-invalid')
  })

  it('turning the wheel over a number scrolls the form and never changes the number', () => {
    render(<Form />)
    const shares = screen.getByLabelText('Shares *')
    shares.focus()
    fireEvent.wheel(shares, { deltaY: 100 })
    expect(shares).not.toHaveFocus()
    expect(shares).toHaveValue(10)
  })
})

describe('the fields of a trade', () => {
  it('a setup that was taken off the list stays on the trade that has it', () => {
    render(<SetupField value="Old one" setups={['VCP', 'Breakout']} onChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Setup: Old one' }))
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent.replace('✓', ''))).toEqual(['None', 'Old one', 'VCP', 'Breakout'])
  })

  it('a list of mistakes or feelings the member never made takes no room; one the trade already has is shown', () => {
    const { container, rerender } = render(<TagFields settings={{}} mistakes={[]} emotions={[]} onMistakes={() => {}} onEmotions={() => {}} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<TagFields settings={{ emotionTags: ['Calm'] }} mistakes={['No plan']} emotions={[]} onMistakes={() => {}} onEmotions={() => {}} />)
    expect(screen.getByText('Mistakes')).toBeInTheDocument()
    expect(screen.getByText('Feelings')).toBeInTheDocument()
  })

  it('what the trade comes to is said once the prices are in, and says when fees are taken off', () => {
    const { container, rerender } = render(<Result of={null} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<Result of={{ net: -120.5, r: -0.5, fees: 2 }} />)
    expect(container).toHaveTextContent('-$120.50-0.5Rafter fees')
    expect(container.querySelector('[data-private]')).toHaveAttribute('data-tone', 'down')
    rerender(<Result of={{ net: 80, r: null, fees: 0 }} />)
    expect(container).toHaveTextContent(/^\+\$80\.00$/)
  })
})
