// A list that hangs on <body> stays with the button it belongs to (useFollowButton.js), and every list that hangs there
// uses it: one that keeps its place while the page goes on under it lies over something it has nothing to do with.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import useFollowButton from './useFollowButton'
import MenuButton from '../pages/journal-2-0/board/MenuButton'
import ChoiceMenu from '../components/chart/ChoiceMenu'

let y
const at = (top, height = 30) => ({ top, bottom: top + height, left: 100, right: 200, width: 100, height, x: 100, y: top })
beforeEach(() => {
  y = 100
  // the scroller fills the window; everything in it stands at `y`
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() { return this.dataset?.testid === 'scroller' ? at(0, 700) : at(y) })
})
afterEach(() => vi.restoreAllMocks())
const scrollTo = (next, el = screen.getByTestId('scroller')) => act(() => { y = next; fireEvent.scroll(el) })

function Probe({ open, place, close }) {
  return <div data-testid="scroller"><button type="button" ref={(el) => { Probe.el = el }}>b</button><Follow open={open} place={place} close={close} /></div>
}
function Follow({ open, place, close }) { useFollowButton(open, { get current() { return Probe.el } }, place, close); return <ul data-testid="other" /> }

describe('useFollowButton', () => {
  it('places the list again when what holds the button scrolls, and closes it once the button is out of sight', () => {
    const place = vi.fn(), close = vi.fn()
    render(<Probe open place={place} close={close} />)
    expect(place).not.toHaveBeenCalled()
    scrollTo(60)
    expect(place).toHaveBeenCalledTimes(1)
    scrollTo(900, screen.getByTestId('other'))      // something else scrolls
    expect(place).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    scrollTo(-40)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('a change of the window\'s size places it and never closes it; closed, it listens to nothing', () => {
    const place = vi.fn(), close = vi.fn()
    const { rerender } = render(<Probe open place={place} close={close} />)
    act(() => { fireEvent(window, new Event('resize')) })
    expect(place).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    rerender(<Probe open={false} place={place} close={close} />)
    scrollTo(20)
    act(() => { fireEvent(window, new Event('resize')) })
    expect(place).toHaveBeenCalledTimes(1)
  })

  it('a card\'s menu and a choice list go with their button; the row that has the keyboard keeps it', () => {
    render(<div data-testid="scroller"><MenuButton label="Options" items={[{ label: 'One', icon: 'plus', run: vi.fn() }, { label: 'Two', icon: 'plus', run: vi.fn() }]} />
      <ChoiceMenu ariaLabel="Sort" value="a" options={[{ value: 'a', label: 'Newest' }, { value: 'b', label: 'Oldest' }]} onChange={vi.fn()} /></div>)
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    const menu = screen.getByTestId('widget-menu')
    expect(menu.style.top).toBe('134px')
    screen.getByRole('menuitem', { name: 'Two' }).focus()
    scrollTo(40)
    expect(menu.style.top).toBe('74px')
    expect(screen.getByRole('menuitem', { name: 'Two' })).toHaveFocus()
    scrollTo(-200)
    expect(screen.queryByTestId('widget-menu')).toBeNull()
    y = 100
    fireEvent.click(screen.getByRole('button', { name: 'Sort: Newest' }))
    expect(screen.getByRole('listbox').style.top).toBe('134px')
    scrollTo(50)
    expect(screen.getByRole('listbox').style.top).toBe('84px')
  })

  it('every list of the Journal and of the chart in it that is fixed to the window uses it', () => {
    const src = (f) => readFileSync(join(globalThis.process.cwd(), 'src', f), 'utf8')
    for (const f of [
      'pages/journal-2-0/board/MenuButton.jsx', 'pages/journal-2-0/components/ColumnsPicker.jsx', 'pages/journal-2-0/components/scope/TickMenu.jsx',
      'components/chart/ChoiceMenu.jsx', 'components/chart/ColorPicker.jsx', 'components/chart/pane/ChartTypeMenu.jsx', 'components/chart/pane/ChartTfBar.jsx',
      'components/chart/pane/HeaderStatMenu.jsx', 'components/chart/pane/SymbolActionsMenu.jsx', 'pages/charts/widgets/ChartDateNav.jsx',
      'pages/charts/widgets/LeverageInverseControl.jsx', 'pages/charts/widgets/TickListMenu.jsx',
    ]) expect(src(f), f).toMatch(/\buseFollowButton\(/)
  })
})
