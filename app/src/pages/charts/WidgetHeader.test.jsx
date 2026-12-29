import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'
import WidgetHeader from './WidgetHeader'
import { HostWidgetsContext } from './hostWidgets'

test('renders the label', () => {
  render(<WidgetHeader label="My Widget" color="A" onColorChange={() => {}} onRemove={() => {}} />)
  expect(screen.getByText('My Widget')).toBeInTheDocument()
})

test('renders the drag handle with the react-grid-layout className', () => {
  const { container } = render(<WidgetHeader label="W" color="A" onColorChange={() => {}} onRemove={() => {}} />)
  expect(container.querySelector('.charts-widget-drag-handle')).toBeInTheDocument()
})

test('color dot click cycles A → B → C → D → A', () => {
  const onColorChange = vi.fn()
  const { rerender } = render(<WidgetHeader label="W" color="A" onColorChange={onColorChange} onRemove={() => {}} />)

  screen.getByRole('button', { name: /color group/i }).click()
  expect(onColorChange).toHaveBeenLastCalledWith('B')

  rerender(<WidgetHeader label="W" color="B" onColorChange={onColorChange} onRemove={() => {}} />)
  screen.getByRole('button', { name: /color group/i }).click()
  expect(onColorChange).toHaveBeenLastCalledWith('C')

  rerender(<WidgetHeader label="W" color="C" onColorChange={onColorChange} onRemove={() => {}} />)
  screen.getByRole('button', { name: /color group/i }).click()
  expect(onColorChange).toHaveBeenLastCalledWith('D')

  rerender(<WidgetHeader label="W" color="D" onColorChange={onColorChange} onRemove={() => {}} />)
  screen.getByRole('button', { name: /color group/i }).click()
  expect(onColorChange).toHaveBeenLastCalledWith('N')   // D → N (grey "not linked")

  rerender(<WidgetHeader label="W" color="N" onColorChange={onColorChange} onRemove={() => {}} />)
  screen.getByRole('button', { name: /not linked/i }).click()
  expect(onColorChange).toHaveBeenLastCalledWith('A')   // N → A (back to the start)
})

test('close button calls onRemove', () => {
  const onRemove = vi.fn()
  render(<WidgetHeader label="W" color="A" onColorChange={() => {}} onRemove={onRemove} />)
  screen.getByRole('button', { name: /close/i }).click()
  expect(onRemove).toHaveBeenCalledTimes(1)
})

test('pop-out button calls onPopOut', () => {
  const onPopOut = vi.fn()
  render(<WidgetHeader label="W" color="A" onColorChange={() => {}} onRemove={() => {}} onPopOut={onPopOut} />)
  screen.getByRole('button', { name: /pop out/i }).click()
  expect(onPopOut).toHaveBeenCalledTimes(1)
})

test('no pop-out button when the surface does not support it', () => {
  // Widgets already inside a popped-out board don't offer it — the window is
  // itself the "move this to another monitor" unit.
  render(<WidgetHeader label="W" color="A" onColorChange={() => {}} onRemove={() => {}} />)
  expect(screen.queryByRole('button', { name: /pop out/i })).toBeNull()
})

// ⛔ REGRESSION (2026-10-30): UCT News is released to every member, so the add-tab menu
// offers it -- from the MEMBER list (WIDGET_TAB_PICKER_TYPES), never UCT Agent's
// widget.addTab list, which stays without it. News & Catalysts is still offered too.
test('the add-tab menu offers UCT News (News & Catalysts is hidden), and adds UCT News as a tab', () => {
  localStorage.removeItem('uct.nb.capture.enabled')
  const onAddTab = vi.fn()
  render(<WidgetHeader label="W" color="A" onColorChange={() => {}} onRemove={() => {}} onAddTab={onAddTab} />)
  fireEvent.click(screen.getByRole('button', { name: /add a tab to this widget/i }))
  const menu = document.querySelector('[data-wtab-add-menu]')
  const items = [...menu.querySelectorAll('button')].map(b => b.textContent)
  expect(items).not.toContain('News & Catalysts')
  expect(items).toContain('News')
  fireEvent.click([...menu.querySelectorAll('button')].find(b => b.textContent === 'News'))
  expect(onAddTab).toHaveBeenCalledWith('tradeExchangeNews')
})

// Up to 28 types, 933 px: from a widget low on the page all but the first few were under the window's edge, out of reach.
test.each([
  ['under its button, where all of it fits', { top: 10, bottom: 32 }, 3000, ['36px', '', '2958px']],
  ['under its button, where a short one fits though the other side has more room', { top: 540, bottom: 562 }, 768, ['566px', '', '196px'], { types: {}, tabTypes: ['chart', 'themes'] }],
  ['over its button, where that side has more room', { top: 540, bottom: 562 }, 768, ['', '232px', '530px']],
  ['under its button and no further than the window, where neither side has room for all of it', { top: 60, bottom: 82 }, 500, ['86px', '', '408px']],
])('the add-tab menu opens %s', (_, at, height, place, host = null) => {
  const view = document.defaultView, was = view.innerHeight
  view.innerHeight = height
  try {
    render(<HostWidgetsContext.Provider value={host}><WidgetHeader label="W" color="A" onColorChange={() => {}} onRemove={() => {}} onAddTab={() => {}} /></HostWidgetsContext.Provider>)
    const button = screen.getByRole('button', { name: /add a tab to this widget/i })
    button.getBoundingClientRect = () => ({ left: 900, right: 924, ...at })
    fireEvent.click(button)
    const { style } = document.querySelector('[data-wtab-add-menu]')
    expect([style.top, style.bottom, style.maxHeight]).toEqual(place)
  } finally { view.innerHeight = was }
})
test('what of the add-tab menu has no room can be scrolled to', () => {
  const css = readFileSync(resolve(globalThis.process.cwd(), 'src/pages/charts/ChartsWorkspace.module.css'), 'utf8')
  expect(/\n\.wtabAddMenu \{([^}]*)\}/.exec(css)[1]).toContain('overflow-y: auto')
})
