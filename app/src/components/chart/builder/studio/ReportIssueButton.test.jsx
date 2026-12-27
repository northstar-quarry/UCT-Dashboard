import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

// The Help host's door (Release 4 spec F1). Off for the four cases this file has always had: they are about the log.
const door = vi.hoisted(() => ({ mounted: false, openReport: vi.fn() }))
vi.mock('../../../feedbackDoor', async (original) => ({
  ...(await original()),
  feedbackMenuMounted: () => door.mounted,
  openReport: door.openReport,
}))

import ReportIssueButton, { reportBody, REPORT_URL } from './ReportIssueButton'

beforeEach(() => { door.mounted = false; door.openReport.mockReset() })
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

describe('ReportIssueButton also opens the report panel (Release 4 spec F1)', () => {
  const ASKED = 'weekly rsi on a daily chart'
  const PREFILL = 'Create Indicator did not give me what I asked for.\nWhat I asked: weekly rsi on a daily chart\nWhat went wrong: '
  const ok = () => vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, logged: true }) }))
  const failing = () => vi.fn(() => Promise.resolve({ ok: false, status: 500 }))
  const button = () => screen.getByTestId('create-indicator-report-issue')
  beforeEach(() => { door.mounted = true })

  it('the first press opens it once, as a problem, with the request in its first words and the button to come back to', async () => {
    const fetchMock = ok()
    vi.stubGlobal('fetch', fetchMock)
    render(<ReportIssueButton request={ASKED} gate="unsupported:other-timeframe" outcome="refusal" lane="door" />)
    fireEvent.click(button())
    expect(door.openReport).toHaveBeenCalledTimes(1)
    expect(door.openReport).toHaveBeenCalledWith({ kind: 'problem', prefill: PREFILL, returnTo: button() })
    // and the log is written exactly as before
    await waitFor(() => expect(button().dataset.state).toBe('sent'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(REPORT_URL)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      request: ASKED, gate: 'unsupported:other-timeframe', outcome: 'refusal', lane: 'door',
    })
    expect(button().textContent).toBe('Reported. Thank you.')
    fireEvent.click(button())
    expect(door.openReport).toHaveBeenCalledTimes(1)
  })

  it('not without the Help host on the page: the log alone', async () => {
    door.mounted = false
    const fetchMock = ok()
    vi.stubGlobal('fetch', fetchMock)
    render(<ReportIssueButton request={ASKED} />)
    fireEvent.click(button())
    await waitFor(() => expect(button().dataset.state).toBe('sent'))
    expect(door.openReport).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a log that fails still opens it', async () => {
    vi.stubGlobal('fetch', failing())
    render(<ReportIssueButton request={ASKED} />)
    fireEvent.click(button())
    await waitFor(() => expect(button().dataset.state).toBe('failed'))
    expect(door.openReport).toHaveBeenCalledTimes(1)
    expect(door.openReport.mock.calls[0][0].prefill).toBe(PREFILL)
  })

  it('a log that cannot reach the server still opens it', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    render(<ReportIssueButton request={ASKED} />)
    fireEvent.click(button())
    await waitFor(() => expect(button().dataset.state).toBe('failed'))
    expect(door.openReport).toHaveBeenCalledTimes(1)
  })

  it('pressing again to retry the log does not open it again', async () => {
    const fetchMock = failing()
    vi.stubGlobal('fetch', fetchMock)
    render(<ReportIssueButton request={ASKED} />)
    fireEvent.click(button())
    await waitFor(() => expect(button().dataset.state).toBe('failed'))
    expect(button().textContent).toBe('Could not report. Try again')
    fireEvent.click(button())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    fireEvent.click(button())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    expect(door.openReport).toHaveBeenCalledTimes(1)
  })

  it('a door that throws never stops the log', async () => {
    door.openReport.mockImplementation(() => { throw new Error('no host') })
    const fetchMock = ok()
    vi.stubGlobal('fetch', fetchMock)
    render(<ReportIssueButton request={ASKED} />)
    fireEvent.click(button())
    await waitFor(() => expect(button().dataset.state).toBe('sent'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('the first words carry the first 300 characters of the request; the log still carries all of it', async () => {
    const long = `${'a'.repeat(299)}\u{1F600}${'b'.repeat(200)}`
    const fetchMock = ok()
    vi.stubGlobal('fetch', fetchMock)
    render(<ReportIssueButton request={long} />)
    fireEvent.click(button())
    const { prefill } = door.openReport.mock.calls[0][0]
    // 300 characters, counted as characters: the emoji is the 300th and is whole
    expect(prefill).toBe(`Create Indicator did not give me what I asked for.\nWhat I asked: ${'a'.repeat(299)}\u{1F600}\nWhat went wrong: `)
    await waitFor(() => expect(button().dataset.state).toBe('sent'))
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).request).toBe(long)
  })

  it('the first words: three lines, the request trimmed, the last line open for the member\'s own words', async () => {
    vi.stubGlobal('fetch', ok())
    render(<ReportIssueButton request="  rsi with a 21 ema  " />)
    fireEvent.click(button())
    const { prefill } = door.openReport.mock.calls[0][0]
    expect(prefill).toBe('Create Indicator did not give me what I asked for.\nWhat I asked: rsi with a 21 ema\nWhat went wrong: ')
    expect(prefill.split('\n')).toHaveLength(3)
    expect(prefill.endsWith('What went wrong: ')).toBe(true)
    expect(prefill).not.toMatch(/—/)
    await waitFor(() => expect(button().dataset.state).toBe('sent'))
  })
})
