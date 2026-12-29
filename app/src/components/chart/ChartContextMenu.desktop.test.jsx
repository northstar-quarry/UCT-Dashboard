// The menu as a mouse opens it: a floating list beside the pointer (on a touch screen the same rows stand in a sheet).
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../hooks/useBreakpoint', async (original) => ({ ...(await original()), useIsTouch: () => false }))
import ChartContextMenu from './ChartContextMenu'

describe('ChartContextMenu beside the pointer', () => {
  const base = { open: true, x: 100, y: 100, onClose: vi.fn() }
  const sections = () => [{ id: 's', title: 'Chart', items: [{ id: 'a', label: 'Reset view', onSelect: vi.fn() }] }]

  it('stays on the screen, also once a list in it is open', async () => {
    const user = userEvent.setup()
    const tall = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      const top = parseFloat(this.style?.top) || 0; const left = parseFloat(this.style?.left) || 0
      const height = this.querySelector?.('[role="menuitemradio"]') ? 500 : 200
      return { top, left, width: 240, height, right: left + 240, bottom: top + height, x: left, y: top }
    })
    try {
      const secs = [{ id: 's', items: [{ id: 'tf', label: 'Timeframe', kind: 'submenu', submenu: [{ id: 'd', label: 'Daily', kind: 'choice', onSelect: vi.fn() }] }] }]
      render(<ChartContextMenu {...base} x={window.innerWidth - 20} y={window.innerHeight - 30} sections={secs} />)
      const menu = screen.getByRole('dialog')
      expect(parseFloat(menu.style.left)).toBe(window.innerWidth - 8 - 240)
      expect(parseFloat(menu.style.top)).toBe(window.innerHeight - 8 - 200)
      await user.click(screen.getByRole('menuitem', { name: 'Timeframe' }))
      expect(parseFloat(menu.style.top)).toBe(Math.max(8, window.innerHeight - 8 - 500))
    } finally { tall.mockRestore() }
  })

  it('is graphite, and wears the member\'s theme on a page that asks for it', () => {
    const { unmount } = render(<ChartContextMenu {...base} sections={sections()} />)
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-menus')
    unmount()
    document.documentElement.setAttribute('data-journal-page', '')
    try {
      render(<ChartContextMenu {...base} sections={sections()} />)
      expect(screen.getByRole('dialog')).toHaveAttribute('data-menus', 'theme')
    } finally { document.documentElement.removeAttribute('data-journal-page') }
  })
})
