import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Lane KEYS3: the touch tier is switched per test (a sheet instead of the anchored menu).
const touch = vi.hoisted(() => ({ on: false }))
vi.mock('../../../hooks/useBreakpoint', async (importOriginal) => ({
  ...(await importOriginal()),
  useIsTouch: () => touch.on,
}))

import CaptureMenu from './CaptureMenu'

const sendMock = vi.fn(() => Promise.resolve('AMD sent to “Tuesday”'))
vi.mock('../lib/sendToJournal', () => ({
  sendCaptureToJournal: (...args) => sendMock(...args),
}))

beforeEach(() => { sendMock.mockClear(); touch.on = false })

describe('CaptureMenu — Wave 1 (P1-1) destination + comment picker', () => {
  it('renders nothing when closed', () => {
    render(<CaptureMenu open={false} onClose={() => {}} widgetId="chart" capture={{ symbol: 'AMD' }} label="AMD" />)
    expect(screen.queryByPlaceholderText(/add a comment/i)).not.toBeInTheDocument()
  })

  it('shows a comment field and every universal destination when open', () => {
    render(<CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }} widgetId="breadth" capture={{}} label="Breadth" />)
    expect(screen.getByPlaceholderText(/add a comment/i)).toBeInTheDocument()
    expect(screen.getByText('Current note')).toBeInTheDocument()
    expect(screen.getByText('New entry')).toBeInTheDocument()
    expect(screen.getByText('Notebook inbox')).toBeInTheDocument()
    // breadth has no symbol — copyChartLink must not appear (targetsFor's own filter).
    expect(screen.queryByText('Copy chart link')).not.toBeInTheDocument()
  })

  it('a chart capture with a symbol also offers Copy chart link', () => {
    render(<CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }} widgetId="chart" capture={{ symbol: 'AMD', tf: '5' }} label="AMD" />)
    expect(screen.getByText('Copy chart link')).toBeInTheDocument()
  })

  it('clicking a destination sends the SAME frozen capture with the typed comment, then closes', async () => {
    const onClose = vi.fn()
    const onSent = vi.fn()
    const capture = { symbol: 'AMD', tf: '5' }
    render(
      <CaptureMenu open onClose={onClose} onSent={onSent} anchor={{ x: 0, y: 0 }}
        widgetId="chart" capture={capture} label="AMD" />,
    )
    fireEvent.change(screen.getByPlaceholderText(/add a comment/i), { target: { value: 'watching for a breakout' } })
    fireEvent.click(screen.getByText('New entry'))

    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1))
    expect(sendMock).toHaveBeenCalledWith('chart', capture, {
      label: 'AMD', target: 'newNote', comment: 'watching for a breakout', tradeRef: undefined,
    })
    expect(onSent).toHaveBeenCalledWith('AMD sent to “Tuesday”')
    expect(onClose).toHaveBeenCalled()
  })

  it.each([
    ['at a desk', false, 'Capture failed — try again'],
    ['on a phone', true, 'This note is still syncing — try again in a moment.'],
  ])('one that was not saved stays open with what was typed, and says why: %s', async (_where, onTouch, line) => {
    touch.on = onTouch
    const onClose = vi.fn(), onSent = vi.fn()
    const keyboardIsOn = (name) => (onTouch ? null : waitFor(() => expect(document.activeElement).toBe(screen.getByText(name))))      // Enter tries again
    sendMock.mockResolvedValueOnce(line)
    render(<CaptureMenu open onClose={onClose} onSent={onSent} anchor={{ x: 0, y: 0 }} widgetId="chart" capture={{ symbol: 'AMD' }} label="AMD" />)
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'watching for a breakout' } })
    fireEvent.click(screen.getByText('Current note'))
    expect(await screen.findByRole('alert')).toHaveTextContent(line)
    expect(screen.getByLabelText('Comment')).toHaveValue('watching for a breakout')
    await keyboardIsOn('Current note')
    expect(onClose).not.toHaveBeenCalled()
    expect(onSent).not.toHaveBeenCalled()             // nothing was sent
    // the same one again, or another destination
    sendMock.mockResolvedValueOnce(line)
    fireEvent.click(screen.getByText('New entry'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(line))
    await keyboardIsOn('New entry')
    fireEvent.click(screen.getByText('Notebook inbox'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onSent.mock.calls).toEqual([['AMD sent to “Tuesday”']])
    expect(sendMock.mock.calls.map(([, , o]) => [o.target, o.comment])).toEqual(['note', 'newNote', 'inbox'].map((t) => [t, 'watching for a breakout']))
  })

  it('an answer that comes after the member has closed it is for the page, and never for the menu of the next capture', async () => {
    const onClose = vi.fn(), onSent = vi.fn()
    let answer
    sendMock.mockReturnValueOnce(new Promise((r) => { answer = r }))
    const menu = (open, symbol) => <CaptureMenu open={open} onClose={onClose} onSent={onSent} anchor={{ x: 0, y: 0 }} widgetId="chart" capture={{ symbol }} label={symbol} />
    const { rerender } = render(menu(true, 'AMD'))
    fireEvent.click(screen.getByText('Notebook inbox'))
    rerender(menu(false, 'AMD'))
    rerender(menu(true, 'MSFT'))
    await act(async () => { answer('Capture failed — try again') })
    expect(onSent.mock.calls).toEqual([['Capture failed — try again']])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('an empty/whitespace-only comment is sent as undefined, not a blank string', async () => {
    render(
      <CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }}
        widgetId="chart" capture={{ symbol: 'AMD' }} label="AMD" />,
    )
    fireEvent.change(screen.getByPlaceholderText(/add a comment/i), { target: { value: '   ' } })
    fireEvent.click(screen.getByText('Notebook inbox'))
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1))
    expect(sendMock.mock.calls[0][2].comment).toBeUndefined()
  })

  it('a tradeRef passed to the menu rides along to whichever destination is chosen', async () => {
    render(
      <CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }}
        widgetId="chart" capture={{ symbol: 'AMD' }} label="AMD" tradeRef="trade_42" />,
    )
    fireEvent.click(screen.getByText('Notebook inbox'))
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1))
    expect(sendMock.mock.calls[0][2].tradeRef).toBe('trade_42')
  })

  it('a stale comment does NOT survive into the next, unrelated capture', async () => {
    // The real host (TradeDetailPage, every widget door) renders <CaptureMenu>
    // UNCONDITIONALLY and toggles `open` — this component instance never
    // unmounts between captures. Caught by real browser E2E (2026-09-05):
    // typing a comment on one capture, sending it, then opening the picker
    // again for a DIFFERENT symbol/widget silently resent the FIRST comment,
    // because `useState('')` only initializes once for a component that never
    // remounts. Simulated here the same way — one instance, toggled via
    // rerender — rather than mounting a fresh instance per open, which would
    // pass trivially without proving the fix.
    const { rerender } = render(
      <CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }}
        widgetId="chart" capture={{ symbol: 'AMD' }} label="AMD" />,
    )
    fireEvent.change(screen.getByPlaceholderText(/add a comment/i), { target: { value: 'stale note about AMD' } })
    fireEvent.click(screen.getByText('Notebook inbox'))
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1))

    // Close (open=false — the host's onClose already did this in real usage).
    rerender(
      <CaptureMenu open={false} onClose={() => {}} anchor={{ x: 0, y: 0 }}
        widgetId="chart" capture={{ symbol: 'AMD' }} label="AMD" />,
    )
    // Reopen for a DIFFERENT capture entirely.
    rerender(
      <CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }}
        widgetId="chart" capture={{ symbol: 'MSFT' }} label="MSFT" />,
    )
    expect(screen.getByPlaceholderText(/add a comment/i)).toHaveValue('')

    fireEvent.click(screen.getByText('Notebook inbox'))
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2))
    expect(sendMock.mock.calls[1][2].comment).toBeUndefined()
  })

})

// Finish program, lane KEYS3 (Q6). On a phone-sized screen this menu is a sheet, and a sheet
// takes focus for itself: the default destination was then behind Close and the comment box
// (three Tab stops). When the sheet has taken focus, it goes on to the first destination. Not
// to the comment box: on a phone that would raise the keyboard. The anchored (wide) menu is
// unchanged: it still puts the cursor in the comment box.
describe('CaptureMenu on the touch tier: focus lands on the first destination (lane KEYS3)', () => {
  const frames = (n = 6) => act(() => new Promise((resolve) => {
    const step = (k) => (k ? requestAnimationFrame(() => step(k - 1)) : resolve())
    step(n)
  }))

  it('in the sheet, focus goes to "Current note"', async () => {
    touch.on = true
    render(<CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }} widgetId="breadth" capture={{}} label="Breadth" />)
    expect(document.querySelector('[data-sheet-panel]')).not.toBeNull()      // control: a sheet
    await frames()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Current note' }))
  })

  it('a member who is already in the sheet (typing a comment) keeps their place', async () => {
    touch.on = true
    render(<CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }} widgetId="breadth" capture={{}} label="Breadth" />)
    const box = screen.getByLabelText('Comment')
    box.focus()
    await frames()
    expect(document.activeElement).toBe(box)
  })

  it('CONTROL: the anchored menu on a wide screen never has its focus moved to a destination', async () => {
    touch.on = false
    render(<CaptureMenu open onClose={() => {}} anchor={{ x: 0, y: 0 }} widgetId="breadth" capture={{}} label="Breadth" />)
    expect(document.querySelector('[data-sheet-panel]')).toBeNull()
    await frames()
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Current note' }))
  })
})
