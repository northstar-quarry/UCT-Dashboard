import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ReportIssueButton, { reportBody, REPORT_URL } from './ReportIssueButton'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('ReportIssueButton', () => {
  it('renders on a request and posts the request, gate, outcome and lane once', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, logged: true }) }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ReportIssueButton request="weekly rsi on a daily chart" gate="unsupported:other-timeframe" outcome="refusal" lane="door" />)
    const btn = screen.getByTestId('create-indicator-report-issue')
    expect(btn.textContent).toBe('Report issue')
    fireEvent.click(btn)
    await waitFor(() => expect(btn.dataset.state).toBe('sent'))
    expect(btn.textContent).toBe('Reported. Thank you.')
    expect(btn.disabled).toBe(true)
    fireEvent.click(btn)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(REPORT_URL)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(JSON.parse(init.body)).toEqual({
      request: 'weekly rsi on a daily chart', gate: 'unsupported:other-timeframe', outcome: 'refusal', lane: 'door',
    })
  })

  it('says so when the post fails, and can be pressed again', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: false, status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ReportIssueButton request="x" />)
    const btn = screen.getByTestId('create-indicator-report-issue')
    fireEvent.click(btn)
    await waitFor(() => expect(btn.dataset.state).toBe('failed'))
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('renders nothing without the words the member asked', () => {
    const { container } = render(<ReportIssueButton request="  " gate="a:b" />)
    expect(container.innerHTML).toBe('')
  })

  it('sends only the fields it names', () => {
    expect(reportBody({ request: 'a', gate: '', outcome: null })).toEqual({ request: 'a' })
  })
})
