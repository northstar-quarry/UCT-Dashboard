// What a card opens while it stands in a window of its own (a second screen) belongs in that window: a question, a message, a help box,
// the trades behind a figure, a list of choices. Each used to open on the page the window came from, or by that page's size.
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { OwnPage } from '../../../components/mobile/ownPage'
import TickListMenu from '../../charts/widgets/TickListMenu'
import { BoardPartContext } from '../lib/tabHotkey'
import { Help } from './analytics/parts'
import ConfirmModal from './ConfirmModal'
import DrillPanel from './notebook/widgets/builtViews/DrillPanel'
import OutOfCard from './OutOfCard'
import Toast from './Toast'

vi.mock('../../../hooks/useBreakpoint', () => ({ default: () => ({}), useIsTouch: () => false, useIsPhone: () => false, useIsTablet: () => false, useIsDesktop: () => true }))

let other
beforeEach(() => {
  const frame = document.createElement('iframe')
  document.body.appendChild(frame)
  other = frame.contentDocument
  other.body.innerHTML = '<div id="root"></div>'
  Object.assign(frame.contentWindow, { innerWidth: 500, innerHeight: 400 })
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ rows: [], more: 0 }) }))
})
afterEach(() => { cleanup(); document.querySelector('iframe')?.remove() })      // the page goes before its window does

const inWindow = (piece) => render(
  <MemoryRouter><p>the main page</p>{createPortal(
    <div data-jboard="" data-own-page=""><OwnPage.Provider value={other}><BoardPartContext.Provider value>{piece}</BoardPartContext.Provider></OwnPage.Provider></div>,
    other.getElementById('root'))}</MemoryRouter>)
const there = () => within(other.body)

describe('a card in a window of its own', () => {
  it('asks its question there, and gives the focus back there', async () => {
    function Row() {
      const [asked, setAsked] = useState(false)
      return <><button type="button" onClick={() => setAsked(true)}>Delete</button><OutOfCard>{asked && <ConfirmModal title="Delete NVDA?" body="It cannot be undone." onClose={() => setAsked(false)} />}</OutOfCard></>
    }
    inWindow(<Row />)
    const opener = there().getByRole('button', { name: 'Delete' })
    opener.focus()
    fireEvent.click(opener)
    const ask = there().getByRole('dialog', { name: 'Delete NVDA?' })
    expect(screen.queryByRole('dialog')).toBeNull()
    const cancel = within(ask).getByRole('button', { name: 'Cancel' })
    await waitFor(() => expect(other.activeElement).toBe(cancel))
    fireEvent.click(cancel)
    await waitFor(() => expect(other.activeElement).toBe(opener))
  })
  it('says there that something was saved, on its page and not inside the card', () => {
    inWindow(<OutOfCard><Toast message="Deleted 3 trades" tone="success" /><p data-testid="beside">a window</p></OutOfCard>)
    expect(there().getByRole('status').textContent).toBe('Deleted 3 trades')
    expect(there().getByRole('status').parentElement).toBe(other.body)
    expect(there().getByTestId('beside').parentElement).toBe(other.querySelector('[data-own-page]'))
    expect(screen.queryByRole('status')).toBeNull()
  })
  it('explains there, inside its width, until a press beside it there', () => {
    inWindow(<Help about="Accounts">How it works.</Help>)
    const q = there().getByRole('button', { name: /^About/ })
    q.getBoundingClientRect = () => ({ left: 460, right: 480, top: 10, bottom: 30, width: 20, height: 20 })
    fireEvent.click(q)
    const box = there().getByRole('note')
    expect(box.parentElement).toBe(other.body)
    expect(parseFloat(box.style.left)).toBeLessThanOrEqual(500 - 320 - 12)
    fireEvent.pointerDown(document.body)
    expect(there().getByRole('note')).toBe(box)
    fireEvent.pointerDown(other.body)
    expect(there().queryByRole('note')).toBeNull()
  })
  it('lists the trades behind a figure inside its own size, and closes them on a press beside them there', async () => {
    const shut = vi.fn()
    function Figure() {
      const box = useRef(null), [mark, setMark] = useState(null)
      return <div ref={box}><button type="button" ref={(el) => { if (el) el.getBoundingClientRect = () => ({ left: 440, right: 490, top: 350, bottom: 380, width: 50, height: 30 }) }} onClick={(e) => setMark(e.currentTarget)}>+$250</button>
        {mark && <DrillPanel params={{ sourceKey: 'closed_trades' }} cell={{}} what="Net P&L" opener={mark} container={box} board onClose={shut} />}</div>
    }
    inWindow(<Figure />)
    fireEvent.click(there().getByRole('button', { name: '+$250' }))
    const panel = await there().findByTestId('built-drill-panel')
    expect(parseFloat(panel.style.left) + parseFloat(panel.style.width)).toBeLessThanOrEqual(500 - 8)
    expect(panel).toHaveAttribute('data-above')            // no room under the figure in this window; on the page it came from there is
    fireEvent.mouseDown(document.body)
    expect(shut).not.toHaveBeenCalled()
    fireEvent.mouseDown(other.body)
    expect(shut).toHaveBeenCalledWith(false)
  })
  it('opens a list of ticks there', () => {
    const shut = vi.fn()
    function Indexes() {
      const [host, setHost] = useState(null)
      return <div ref={setHost}>{host && <TickListMenu title="Indexes" groups={[{ name: '', items: [{ key: 'SPY', label: 'S&P 500' }, { key: 'QQQ', label: 'Nasdaq 100' }] }]} hidden={new Set()} onToggle={() => {}} onClose={shut} hostEl={host} />}</div>
    }
    inWindow(<Indexes />)
    const list = there().getByRole('menu', { name: 'Indexes' })
    expect(list.closest('body')).toBe(other.body)
    expect(parseFloat(list.style.left) + parseFloat(list.style.width)).toBeLessThanOrEqual(500)
    fireEvent.pointerDown(document.body)
    expect(shut).not.toHaveBeenCalled()
    fireEvent.pointerDown(other.body)
    expect(shut).toHaveBeenCalled()
  })
})
