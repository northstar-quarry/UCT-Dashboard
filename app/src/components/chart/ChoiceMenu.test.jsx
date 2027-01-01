// The one "pick one" control (ChoiceMenu.jsx): what it says, how the keyboard works it, and where its list stands.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ChoiceMenu from './ChoiceMenu'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((d) => ({ value: d.toLowerCase(), label: d }))
const mount = (props) => { const onChange = vi.fn(); render(<ChoiceMenu ariaLabel="Day" value="wednesday" options={DAYS} onChange={onChange} {...props} />); return onChange }
const button = () => screen.getByRole('button', { name: /^Day: / })
const list = () => screen.queryByRole('listbox')
afterEach(() => { vi.restoreAllMocks(); delete Element.prototype.scrollIntoView })

describe('ChoiceMenu', () => {
  it('is named by what it chooses and by what is chosen, whatever it shows', () => {
    mount()
    expect(button()).toHaveAccessibleName('Day: Wednesday')
    expect(button()).toHaveTextContent('Wednesday')
  })

  it('`face`: other words on the button, the same name', () => {
    mount({ face: 'Midweek' })
    expect(button()).toHaveAccessibleName('Day: Wednesday')
    expect(button()).toHaveTextContent('Midweek')
  })

  it('works from the keyboard: down opens it on the chosen one, Enter takes the next one, and the button keeps the keyboard', () => {
    const onChange = mount()
    button().focus()
    fireEvent.keyDown(button(), { key: 'ArrowDown' })
    expect(screen.getByRole('option', { name: /Wednesday/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(button(), { key: 'ArrowDown' })
    fireEvent.keyDown(button(), { key: 'Enter' })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('thursday')
    expect(list()).toBeNull()
    expect(button()).toHaveFocus()
  })

  it('choosing what is chosen changes nothing', () => {
    const onChange = mount()
    fireEvent.click(button())
    fireEvent.click(screen.getByRole('option', { name: /Wednesday/ }))
    expect(onChange).not.toHaveBeenCalled()
    expect(list()).toBeNull()
  })

  it('`tall`: a list of a dozen lines stands whole where the window has the room; without it a long list keeps its own height', () => {
    const options = Array.from({ length: 14 }, (_, i) => ({ value: `d${i}`, label: `Day ${i + 1}` }))
    const { unmount } = render(<ChoiceMenu ariaLabel="Day" value="d0" options={options} onChange={() => {}} />)
    fireEvent.click(button())
    expect(list().style.maxHeight).toBe('')
    unmount()
    mount({ options, value: 'd0', tall: true })
    fireEvent.click(button())
    expect(list().style.maxHeight).toBe(`${window.innerHeight - 12}px`)
  })

  it('Escape closes the list and nothing around it: the window it stands in stays', () => {
    const heard = vi.fn()
    render(<div onKeyDown={heard}><ChoiceMenu ariaLabel="Day" value="monday" options={DAYS} onChange={() => {}} /></div>)
    fireEvent.click(button())
    fireEvent.keyDown(button(), { key: 'Escape' })
    expect(list()).toBeNull()
    expect(heard).not.toHaveBeenCalled()
  })

  it('a long list opens where the chosen one is, and goes along with the keys but never with the pointer', () => {
    const shown = []
    Element.prototype.scrollIntoView = function scroll() { shown.push(this.textContent.replace('✓', '')) }
    mount()
    fireEvent.click(button())
    expect(shown).toEqual(['Wednesday'])
    fireEvent.keyDown(button(), { key: 'ArrowDown' })
    expect(shown).toEqual(['Wednesday', 'Thursday'])
    fireEvent.mouseEnter(screen.getByRole('option', { name: 'Monday' }))
    expect(shown).toEqual(['Wednesday', 'Thursday'])
  })

  it('a list wider than its button is moved back onto the screen', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: window.innerWidth - 120, right: window.innerWidth - 20, top: 100, bottom: 128, width: 100, height: 28 })
    mount()
    fireEvent.click(button())
    expect(list().style.left).toBe(`${window.innerWidth - 400 - 6}px`)
  })
})
