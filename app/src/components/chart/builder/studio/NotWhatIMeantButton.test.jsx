// ⭐ LEARNING LOOP P3 -- "Not what I meant": one press posts the ask, the built summary, the lane and the chart, then
// says "Thanks, noted" (a status line); a failure says so and can be pressed again.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import NotWhatIMeantButton, { notWhatIMeantBody, NOT_WHAT_I_MEANT_URL } from './NotWhatIMeantButton'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('NotWhatIMeantButton', () => {
  it('is a labelled, keyboard-reachable button that posts once and then says thanks', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, logged: true }) }))
    vi.stubGlobal('fetch', fetchMock)
    render(<NotWhatIMeantButton request="arrows when price reclaims the 21 ema" built="Built an arrow on each close above the 21-bar EMA."
      lane="formula" sym="NVDA" tf="D" />)
    const btn = screen.getByRole('button', { name: /not what i meant/i })
    expect(btn.tagName).toBe('BUTTON')
    expect(btn.getAttribute('type')).toBe('button')
    expect(btn.getAttribute('aria-label')).toMatch(/not what i meant/i)
    expect(btn.disabled).toBe(false)
    expect(btn.getAttribute('tabindex')).not.toBe('-1')
    btn.focus()
    expect(document.activeElement).toBe(btn)
    fireEvent.click(btn)
    const done = await screen.findByRole('status')
    expect(done.textContent).toBe('Thanks, noted')
    expect(screen.queryByTestId('create-indicator-not-meant')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(NOT_WHAT_I_MEANT_URL)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(JSON.parse(init.body)).toEqual({
      request: 'arrows when price reclaims the 21 ema', built: 'Built an arrow on each close above the 21-bar EMA.',
      lane: 'formula', chart: { sym: 'NVDA', tf: 'D' }, followup: false,
    })
  })

  it('says so when the post fails, and can be pressed again', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: false, status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    render(<NotWhatIMeantButton request="x" />)
    const btn = screen.getByTestId('create-indicator-not-meant')
    fireEvent.click(btn)
    await waitFor(() => expect(btn.dataset.state).toBe('failed'))
    expect(btn.textContent).toBe('Could not send. Try again')
    fireEvent.click(btn)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('a network error is a failure, never a thrown error', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    render(<NotWhatIMeantButton request="x" />)
    const btn = screen.getByTestId('create-indicator-not-meant')
    fireEvent.click(btn)
    await waitFor(() => expect(btn.dataset.state).toBe('failed'))
  })

  it('renders nothing without the words the member asked', () => {
    const { container } = render(<NotWhatIMeantButton request="  " built="x" />)
    expect(container.innerHTML).toBe('')
  })

  it('sends only the fields it has', () => {
    expect(notWhatIMeantBody({ request: 'a', built: '  ', lane: '', followup: 'yes' })).toEqual({ request: 'a', followup: false })
    expect(notWhatIMeantBody({ request: 'a', tf: '5m', followup: true })).toEqual({ request: 'a', chart: { tf: '5m' }, followup: true })
  })
})
