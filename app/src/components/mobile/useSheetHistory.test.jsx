import { useState } from 'react'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Sheet from './Sheet'
import useSheetHistory, { __resetSheetHistory } from './useSheetHistory'

// The router's own entry shape (BrowserRouter numbers entries `idx`).
const BASE = { usr: null, key: 'base', idx: 3 }
const marker = () => window.history.state?.__uctSheet?.id ?? 0
const tick = () => act(() => new Promise((r) => setTimeout(r, 20)))

function Probe({ name, open, onClose }) {
  useSheetHistory(open, onClose)
  return open ? <div>{name} open</div> : null
}

function Harness({ initial = [], onCloses = {} }) {
  const [open, setOpen] = useState(() => new Set(initial))
  const close = (n) => { onCloses[n]?.(); setOpen((s) => { const t = new Set(s); t.delete(n); return t }) }
  const show = (n) => setOpen((s) => new Set(s).add(n))
  return (
    <>
      <button onClick={() => show('A')}>open A</button>
      <button onClick={() => show('B')}>open B</button>
      <button onClick={() => close('A')}>close A</button>
      <button onClick={() => close('B')}>close B</button>
      <button onClick={() => { close('A'); show('B') }}>swap</button>
      <button onClick={() => { close('A'); window.history.pushState({ usr: null, key: 'next', idx: 4 }, '', '/next') }}>go</button>
      <Probe name="A" open={open.has('A')} onClose={() => close('A')} />
      <Probe name="B" open={open.has('B')} onClose={() => close('B')} />
    </>
  )
}

beforeEach(() => {
  __resetSheetHistory()
  window.history.replaceState(BASE, '', '/page')
})
afterEach(async () => { await tick() })

describe('useSheetHistory', () => {
  it('open pushes ONE entry at the same URL, keeping the router state; Back closes it and the page stays', async () => {
    const push = vi.spyOn(window.history, 'pushState')
    render(<Harness />)
    fireEvent.click(screen.getByText('open A'))
    expect(push).toHaveBeenCalledTimes(1)
    push.mockRestore()
    expect(window.location.pathname).toBe('/page')
    expect(window.history.state).toMatchObject({ key: 'base', idx: 3 })
    expect(marker()).toBeGreaterThan(0)
    window.history.back()
    await waitFor(() => expect(screen.queryByText('A open')).toBeNull())
    expect(window.location.pathname).toBe('/page')
    expect(marker()).toBe(0)
    expect(window.history.state.key).toBe('base')
  })

  it('closed another way, it pops its own entry exactly once', async () => {
    const go = vi.spyOn(window.history, 'go')
    render(<Harness />)
    fireEvent.click(screen.getByText('open A'))
    fireEvent.click(screen.getByText('close A'))
    await waitFor(() => expect(marker()).toBe(0))
    expect(go).toHaveBeenCalledTimes(1)
    expect(go).toHaveBeenCalledWith(-1)
    await tick()
    expect(window.location.pathname).toBe('/page')
    go.mockRestore()
  })

  it('a pop caused by Back does not trigger a second back (no double navigation)', async () => {
    render(<Harness />)
    fireEvent.click(screen.getByText('open A'))
    window.history.back()
    const go = vi.spyOn(window.history, 'go')
    const back = vi.spyOn(window.history, 'back')
    await waitFor(() => expect(screen.queryByText('A open')).toBeNull())
    await tick()
    expect(go).not.toHaveBeenCalled()
    expect(back).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe('/page')
    go.mockRestore(); back.mockRestore()
  })

  it('nested sheets unwind one per Back, top first', async () => {
    render(<Harness />)
    fireEvent.click(screen.getByText('open A'))
    fireEvent.click(screen.getByText('open B'))
    window.history.back()
    await waitFor(() => expect(screen.queryByText('B open')).toBeNull())
    expect(screen.getByText('A open')).toBeInTheDocument()
    window.history.back()
    await waitFor(() => expect(screen.queryByText('A open')).toBeNull())
    expect(marker()).toBe(0)
    expect(window.location.pathname).toBe('/page')
  })

  it('closing one sheet and opening another in one tap leaves exactly the new entry', async () => {
    render(<Harness />)
    fireEvent.click(screen.getByText('open A'))
    const a = marker()
    const len = window.history.length
    fireEvent.click(screen.getByText('swap'))
    await waitFor(() => expect(marker()).toBeGreaterThan(a))
    expect(screen.getByText('B open')).toBeInTheDocument()
    expect(window.history.length).toBe(len) // A's entry gave way to B's: one sheet, one entry
    window.history.back()
    await waitFor(() => expect(screen.queryByText('B open')).toBeNull())
    expect(marker()).toBe(0)
  })

  it('a navigation pushed over the sheet is never undone; Back later steps over the left-behind entry', async () => {
    const go = vi.spyOn(window.history, 'go')
    render(<Harness />)
    fireEvent.click(screen.getByText('open A'))
    go.mockClear()
    fireEvent.click(screen.getByText('go'))
    await tick()
    expect(window.location.pathname).toBe('/next') // the navigation stands
    expect(go).not.toHaveBeenCalled()
    window.history.back() // onto the entry the sheet left behind, then on to the page under it
    await waitFor(() => expect(window.location.pathname).toBe('/page'))
    await waitFor(() => expect(window.history.state.key).toBe('base'))
    expect(marker()).toBe(0)
    go.mockRestore()
  })

  it('a synthetic popstate (a link door) closes nothing', async () => {
    render(<Harness />)
    fireEvent.click(screen.getByText('open A'))
    // The Notebook's link door: its own pushState to another URL, then a synthetic popstate for the router.
    window.history.pushState({ usr: null, key: 'note', idx: 4 }, '', '/journal/notebook?note=n1')
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state })) })
    expect(screen.getByText('A open')).toBeInTheDocument()
  })

  it("a pop that only closes a sheet is hidden from the page's other popstate listeners (the router)", async () => {
    const router = vi.fn()
    window.addEventListener('popstate', router)
    render(<Harness />)
    fireEvent.click(screen.getByText('open A'))
    window.history.back()
    await waitFor(() => expect(screen.queryByText('A open')).toBeNull())
    await tick()
    expect(router).not.toHaveBeenCalled()
    window.removeEventListener('popstate', router)
  })

  it('CONTROL: a pop to another page still reaches the router', async () => {
    window.history.pushState({ usr: null, key: 'k2', idx: 4 }, '', '/other')
    const router = vi.fn()
    window.addEventListener('popstate', router)
    window.history.back()
    await waitFor(() => expect(router).toHaveBeenCalledTimes(1))
    window.removeEventListener('popstate', router)
  })
})

describe('Sheet + history', () => {
  it('Back closes an open Sheet through its onClose', async () => {
    const onClose = vi.fn()
    render(<Sheet open onClose={onClose} title="T">body</Sheet>)
    window.history.back()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('backCloses={false} keeps no entry', () => {
    const len = window.history.length
    render(<Sheet open onClose={() => {}} title="T" backCloses={false}>body</Sheet>)
    expect(window.history.length).toBe(len)
    expect(marker()).toBe(0)
  })
})

// Lane R2 (iPad hardware keyboards): Esc is the keyboard's Back for sheets. It closes the top-most sheet only, and that
// sheet's history entry goes with it, so the next Back (or Esc) is not spent on a sheet that is already gone.
describe('Esc on a hardware keyboard (lane R2)', () => {
  function Two() {
    const [outer, setOuter] = useState(true)
    const [inner, setInner] = useState(true)
    return (
      <>
        <Sheet open={outer} onClose={() => setOuter(false)} title="Outer"><p>outer body</p></Sheet>
        <Sheet open={inner} onClose={() => setInner(false)} title="Inner"><p>inner body</p></Sheet>
      </>
    )
  }

  it('closes the top sheet and unwinds its entry; a second Esc closes the next one; the page stays', async () => {
    render(<Two />)
    await tick()
    const opened = marker()
    expect(opened).toBeGreaterThan(0)
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('inner body')).toBeNull())
    expect(screen.getByText('outer body')).toBeTruthy()
    await waitFor(() => expect(marker()).toBeGreaterThan(0))
    expect(marker()).not.toBe(opened)
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('outer body')).toBeNull())
    await waitFor(() => expect(marker()).toBe(0))
    expect(window.location.pathname).toBe('/page')
    expect(window.history.state.key).toBe('base')
  })
})
