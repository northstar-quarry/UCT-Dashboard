// A board's side panel (panelKit.jsx): what the rest of the page is told while one is open, and where the keyboard goes.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Panel, PanelTabs } from './panelKit'

const mark = () => document.documentElement.dataset.sidePanel
afterEach(() => { delete document.documentElement.dataset.sidePanel })

describe('a side panel', () => {
  it('marks the page while it is open, so the Compass dot stands aside, and takes the mark away with it', () => {
    const { rerender, unmount } = render(<Panel title="Customize" onClose={() => {}}><p>rows</p></Panel>)
    expect(mark()).toBe('1')
    rerender(<Panel title="Widget settings" onClose={() => {}}><p>other rows</p></Panel>)
    expect(mark()).toBe('1')
    unmount()
    expect(mark()).toBeUndefined()
  })
  it('counts two at once: the page stays marked until the last one closes', () => {
    const one = render(<Panel title="One" onClose={() => {}} />)
    const two = render(<Panel title="Two" onClose={() => {}} />)
    expect(mark()).toBe('2')
    one.unmount()
    expect(mark()).toBe('1')
    two.unmount()
    expect(mark()).toBeUndefined()
  })
  it('takes the keyboard, closes on Escape, and gives the keyboard back to what opened it', () => {
    const opener = document.body.appendChild(document.createElement('button'))
    const onClose = vi.fn()
    const { unmount } = render(<Panel title="Customize" onClose={onClose} opener={opener} />)
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus()
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Customize' }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
    expect(opener).toHaveFocus()
    opener.remove()
  })
  it('follows the page\'s theme, and keeps one height when it has tabs', () => {
    const { rerender } = render(<Panel title="Customize" onClose={() => {}} />)
    const panel = () => screen.getByRole('dialog', { name: 'Customize' })
    expect(panel()).toHaveAttribute('data-menus', 'theme')
    expect(panel()).not.toHaveAttribute('data-tabbed')
    rerender(<Panel title="Customize" onClose={() => {}} tabs={<PanelTabs label="Customize" tabs={[['w', 'Widgets'], ['l', 'Look']]} value="w" onChange={() => {}} />} />)
    expect(panel()).toHaveAttribute('data-tabbed')
  })
})
