// The pop list's placement (owner 2026-12-02: a bottom card's "UCT ▾" opened its menu "way higher").
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { UniverseMenu } from './MetricMenu'
import { PANEL_BY_ID } from './intradayPanels'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const at = (top, bottom) => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  .mockReturnValue({ top, bottom, left: 100, right: 160, width: 60, height: bottom - top, x: 100, y: top })

describe('PopList placement', () => {
  it('opens below its button when the list fits there', () => {
    at(200, 220)
    render(<UniverseMenu value="uct" def={PANEL_BY_ID.adv_dec} onChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Universe/ }))
    const menu = screen.getByRole('listbox', { name: 'Universe' })
    expect(menu.style.top).toBe('224px')
    expect(menu.style.bottom).toBe('')
  })

  it('near the bottom it sits right ABOVE its button (by its bottom edge), not a max-height away', () => {
    const H = window.innerHeight
    at(H - 60, H - 40)
    render(<UniverseMenu value="uct" def={PANEL_BY_ID.adv_dec} onChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Universe/ }))
    const menu = screen.getByRole('listbox', { name: 'Universe' })
    expect(menu.style.top).toBe('')
    expect(menu.style.bottom).toBe('64px')     // innerHeight − the button's top + 4
  })
})
