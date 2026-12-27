// Keyboard help for the Support inbox (inboxKeys.js): Tab stays inside an open dialog, and a row of tabs takes the
// arrow keys. Both run from an element's own onKeyDown.
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { keepTabInside, tabListKeys, tabStops } from './inboxKeys'

function Box({ children }) {
  return (
    <div data-testid="box" tabIndex={-1} onKeyDown={e => keepTabInside(e, e.currentTarget)}>{children}</div>
  )
}
const press = (el, init) => fireEvent.keyDown(el, init)     // false when the key was taken (preventDefault)

describe('tabStops: what Tab can land on', () => {
  it('controls in order; not a disabled one, not one taken out of the Tab order, not one that is hidden or folded away', () => {
    render(
      <Box>
        <button type="button">First</button>
        <button type="button" disabled>Off</button>
        <button type="button" role="tab" tabIndex={-1}>Unchosen tab</button>
        <a href="/x">Link</a>
        <span>words</span>
        <input aria-label="Box" />
        <div hidden><button type="button">Hidden</button></div>
        <details>
          <summary>Fold</summary>
          <button type="button">Inside the fold</button>
        </details>
        <details open>
          <summary>Open fold</summary>
          <button type="button">Inside the open fold</button>
        </details>
        <select aria-label="Pick"><option>one</option></select>
        <textarea aria-label="Words" />
      </Box>,
    )
    const names = tabStops(screen.getByTestId('box')).map(el => el.getAttribute('aria-label') || el.textContent)
    expect(names).toEqual(['First', 'Link', 'Box', 'Fold', 'Open fold', 'Inside the open fold', 'Pick', 'Words'])
    expect(tabStops(null)).toEqual([])
  })
})

describe('keepTabInside: an open dialog keeps Tab', () => {
  function three() {
    render(
      <>
        <button type="button">Outside before</button>
        <Box>
          <button type="button">One</button>
          <button type="button">Two</button>
          <button type="button">Three</button>
        </Box>
        <button type="button">Outside after</button>
      </>,
    )
    return { box: screen.getByTestId('box'), one: screen.getByText('One'), two: screen.getByText('Two'), three: screen.getByText('Three') }
  }

  it('Tab on the last control comes round to the first', () => {
    const { one, three: last } = three()
    last.focus()
    expect(press(last, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(one)
  })

  it('Shift Tab on the first control goes to the last', () => {
    const { one, three: last } = three()
    one.focus()
    expect(press(one, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(last)
  })

  it('Shift Tab on the dialog itself (where focus sits when it opens) goes to the last control, not out of it', () => {
    const { box, three: last } = three()
    box.focus()
    expect(press(box, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(last)
  })

  it('in the middle Tab is the browser\'s own: nothing is taken', () => {
    const { two } = three()
    two.focus()
    expect(press(two, { key: 'Tab' })).toBe(true)
    expect(press(two, { key: 'Tab', shiftKey: true })).toBe(true)
    expect(document.activeElement).toBe(two)
  })

  it('other keys are left alone', () => {
    const { three: last } = three()
    last.focus()
    expect(press(last, { key: 'Enter' })).toBe(true)
    expect(press(last, { key: 'ArrowDown' })).toBe(true)
    expect(document.activeElement).toBe(last)
  })

  it('a dialog with nothing to land on keeps focus on itself', () => {
    render(<Box><p>Loading</p></Box>)
    const box = screen.getByTestId('box')
    box.focus()
    expect(press(box, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(box)
  })
})

describe('tabListKeys: a row of tabs takes the arrow keys', () => {
  function Tabs({ onPick }) {
    return (
      <div role="tablist" aria-label="Show" onKeyDown={tabListKeys}>
        {['One', 'Two', 'Three'].map(name => (
          <button key={name} type="button" role="tab" onClick={() => onPick(name)}>{name}</button>
        ))}
        <select aria-label="Not a tab"><option>x</option></select>
      </div>
    )
  }

  it('Right and Left move to the next tab and choose it, round the ends', () => {
    const onPick = vi.fn()
    render(<Tabs onPick={onPick} />)
    const [one, two, last] = screen.getAllByRole('tab')
    one.focus()
    expect(press(one, { key: 'ArrowRight' })).toBe(false)
    expect(document.activeElement).toBe(two)
    expect(onPick).toHaveBeenLastCalledWith('Two')
    press(two, { key: 'ArrowRight' })
    press(last, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(one)                // past the last: the first
    expect(onPick).toHaveBeenLastCalledWith('One')
    press(one, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(last)               // before the first: the last
    expect(onPick).toHaveBeenLastCalledWith('Three')
  })

  it('Home and End go to the first and the last', () => {
    const onPick = vi.fn()
    render(<Tabs onPick={onPick} />)
    const [one, two, last] = screen.getAllByRole('tab')
    two.focus()
    press(two, { key: 'End' })
    expect(document.activeElement).toBe(last)
    press(last, { key: 'Home' })
    expect(document.activeElement).toBe(one)
    expect(onPick.mock.calls.map(c => c[0])).toEqual(['Three', 'One'])
  })

  it('other keys, and keys pressed on something in the row that is not a tab, are left alone', () => {
    const onPick = vi.fn()
    render(<Tabs onPick={onPick} />)
    const [one] = screen.getAllByRole('tab')
    one.focus()
    expect(press(one, { key: 'ArrowDown' })).toBe(true)
    expect(press(one, { key: 'a' })).toBe(true)
    const other = screen.getByLabelText('Not a tab')
    other.focus()
    expect(press(other, { key: 'ArrowRight' })).toBe(true)
    expect(document.activeElement).toBe(other)
    expect(onPick).not.toHaveBeenCalled()
  })
})
