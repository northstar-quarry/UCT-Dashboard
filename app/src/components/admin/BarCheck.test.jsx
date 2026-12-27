// "Check this bar" in the admin conversation drawer (Release 4): what it shows before, during and after a check, what
// the press posts, and that nothing here sends anything or works anything out. The answers are the server's real
// ones, word for word (api/services/bar_report_check.py; tests/test_bar_report.py pins the same sentences).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import BarCheck from './BarCheck'

const CSS = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/BarCheck.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const LINE = 'Bar: NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M.'
const URL_T1 = '/api/auth/admin/tickets/t1/bar-check'
const HINT = 'Compares this one bar with our data provider. Read only: nothing is changed and nothing is sent.'
const USE_HINT = 'Puts this text in the reply box for you to edit. Nothing is sent until you press Send.'
const COPY_NOTE = "Stored now is this web server's copy. The member's chart may have read another copy."
const VALUES = { o: '134.20', h: '134.80', l: '133.90', c: '134.55', vol: '1.2M' }
const NOT_READ = [
  { key: 'stored', title: 'Stored now', values: {}, differs: [], empty: 'Not read.' },
  { key: 'provider', title: 'Provider', values: {}, differs: [], empty: 'Not read.' },
]
const column = (key, title, values = VALUES, differs = [], empty = '') => ({ key, title, values, differs, empty })

const MATCH = {
  verdict: 'match', reason: '', small: false, headline: 'This bar matches the provider.', caption: 'NVDA, 5 minute, Dec 22 10:30 ET',
  basis: 'seen',
  columns: [column('seen', 'Member saw'), column('stored', 'Stored now'), column('provider', 'Provider')],
  notes: [COPY_NOTE, 'Extended hours were showing.'],
  reply: 'This bar matches our data provider. We checked NVDA, 5 minute, Dec 22 10:30 ET: Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M. If it still looks off on your chart, reply here and tell us what you expected to see.',
  check_again_at: null, fix_action: null, checked_at: 1798045205,
}
const DIFFERENCE = {
  ...MATCH, verdict: 'difference', headline: 'This bar differs from the provider.',
  columns: [
    column('seen', 'Member saw', VALUES, ['h', 'c']), column('stored', 'Stored now', VALUES, ['h', 'c']),
    column('provider', 'Provider', { ...VALUES, h: '135.40', c: '134.90' }),
  ],
  notes: [COPY_NOTE, 'What we have stored now differs from the provider: High 134.80 and Close 134.55.'],
  reply: 'We found a difference on this bar: we showed High 134.80 and Close 134.55, the provider has High 135.40 and Close 134.90. That is NVDA, 5 minute, Dec 22 10:30 ET. We are looking into it and will reply here with what we find.',
  fix_action: {
    name: 'refresh-bars',
    how: 'To correct our stored bars, send this report to the developers and ask for a bars refresh for NVDA, 5 minute. Nothing here runs it.',
    detail: 'For the developers: POST /api/admin/refresh-bars/NVDA?tf=5.',
  },
}
// Five cents apart on the close: not a match (the printed numbers differ), and not a real difference either.
const SMALL_NOTE = 'Differences this small (within a cent or 0.05% on price, or within 100 shares or 1% on volume) are usual between data feeds.'
const SMALL = {
  ...MATCH, verdict: 'difference', small: true, headline: 'This bar is close to the provider, with small differences.',
  columns: [
    column('seen', 'Member saw', VALUES, ['c']), column('stored', 'Stored now', VALUES, ['c']),
    column('provider', 'Provider', { ...VALUES, c: '134.60' }),
  ],
  notes: [COPY_NOTE, 'What we have stored now differs from the provider: Close 134.55.', SMALL_NOTE],
  reply: 'We checked this bar against our data provider. The numbers are close but not the same: we showed Close 134.55, the provider has Close 134.60. That is NVDA, 5 minute, Dec 22 10:30 ET. Differences this small are usual between data feeds. If it still looks off on your chart, reply here and tell us what you expected to see.',
}
// This web server holds no row for the bar, and what the member saw (Heikin-Ashi) cannot stand in for it.
const NO_COPY_NOTE = "This web server has no copy of this bar. The member's chart may have read another copy."
const NO_COPY = {
  ...MATCH, verdict: 'not_auditable', reason: 'no_copy', headline: 'This server has no copy of this bar to compare.', basis: null,
  columns: [column('seen', 'Member saw'), column('stored', 'Stored now', {}, [], 'Not on this server.'), column('provider', 'Provider')],
  notes: [NO_COPY_NOTE, "The member had Heikin-Ashi on. Those values are calculated from several bars, so they cannot be compared with the provider's bar."],
  reply: null,
}
const NOT_AUDITABLE = {
  ...MATCH, verdict: 'not_auditable', reason: 'timeframe', headline: 'This timeframe cannot be checked yet.', basis: null,
  caption: 'NVDA, 1 hour, Dec 22 10:30 ET', columns: [column('seen', 'Member saw'), ...NOT_READ], notes: [],
  reply: 'This timeframe is not one we can audit yet. Your report on NVDA, 1 hour, Dec 22 10:30 ET is saved with the values you saw, and a person will look at it.',
}
const TOO_EARLY = {
  ...MATCH, verdict: 'too_early', headline: 'This bar is still forming. Check again after 10:35 ET.', basis: null,
  columns: [column('seen', 'Member saw'), ...NOT_READ], notes: [], reply: null, check_again_at: 1798045505,
}
const UNAVAILABLE = {
  ...TOO_EARLY, verdict: 'unavailable', reason: 'provider', check_again_at: null,
  headline: 'The data provider did not answer. Try again in a minute.',
}
// A line chart with no volume for the bar, and the provider has no bar at that time.
const CLOSE_ONLY = {
  ...MATCH, verdict: 'difference', headline: 'This bar differs from the provider.',
  columns: [
    column('seen', 'Member saw', { c: '134.55' }, [], 'Close only (line chart).'),
    column('stored', 'Stored now', { ...VALUES, vol: undefined }),
    column('provider', 'Provider', {}, [], 'The provider has no bar at this time.'),
  ],
}

const answers = (body, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body })
const checkButton = () => screen.getByRole('button', { name: /^Check (this bar|again)$/ })
const status = () => screen.getByRole('status').textContent
const cellsOf = (rowName) => within(screen.getByRole('row', { name: new RegExp(`^${rowName}\\b`) })).getAllByRole('cell')

async function checked(body, props = {}) {
  globalThis.fetch.mockReturnValueOnce(answers(body))
  const onUseReply = props.onUseReply || vi.fn(() => true)
  const view = render(<BarCheck ticketId="t1" barLine={LINE} onUseReply={onUseReply} {...props} />)
  await act(async () => { fireEvent.click(checkButton()) })
  return { ...view, onUseReply }
}

beforeEach(() => { vi.stubGlobal('fetch', vi.fn()) })
afterEach(() => { vi.unstubAllGlobals() })

describe('BarCheck: before a check', () => {
  it('shows the bar, one button and what the button does, and asks the server nothing', () => {
    const { container } = render(<BarCheck ticketId="t1" barLine={LINE} onUseReply={vi.fn()} />)
    expect(screen.getByText(LINE)).toBeTruthy()
    const button = screen.getByRole('button')
    expect(button.textContent).toBe('Check this bar')
    expect(button.getAttribute('aria-disabled')).toBeNull()
    expect(document.getElementById(button.getAttribute('aria-describedby')).textContent).toBe(HINT)
    expect(status()).toBe('')
    expect(container.querySelector('table')).toBeNull()
    expect(screen.queryByText('Suggested reply')).toBeNull()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('is not drawn for a report with no bar', () => {
    for (const props of [{ ticketId: 't1', barLine: '' }, { ticketId: 't1' }, { ticketId: 't1', barLine: '   ' },
      { ticketId: 't1', barLine: { sym: 'NVDA' } }, { ticketId: '', barLine: LINE }]) {
      const { container, unmount } = render(<BarCheck {...props} onUseReply={vi.fn()} />)
      expect(container.innerHTML).toBe('')
      unmount()
    }
  })
})

describe('BarCheck: the check', () => {
  it('posts an empty JSON object to the report\'s own route, once, and says it is checking', async () => {
    let finish
    globalThis.fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    render(<BarCheck ticketId="t1" barLine={LINE} onUseReply={vi.fn()} />)
    fireEvent.click(checkButton())
    expect(globalThis.fetch.mock.calls).toEqual([[URL_T1, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }]])
    expect(status()).toBe('Checking this bar...')
    // aria-disabled, never the disabled attribute: it keeps focus, and a second press asks nothing.
    expect(checkButton().getAttribute('aria-disabled')).toBe('true')
    expect(checkButton().disabled).toBe(false)
    fireEvent.click(checkButton())
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    await act(async () => { finish({ ok: true, status: 200, json: async () => MATCH }) })
    expect(status()).toBe('This bar matches the provider.')
    expect(checkButton().textContent).toBe('Check again')
    expect(checkButton().getAttribute('aria-disabled')).toBeNull()
  })

  it('puts only the report\'s id in the address, encoded', async () => {
    globalThis.fetch.mockReturnValueOnce(answers(MATCH))
    render(<BarCheck ticketId="a/b?c=1#d" barLine={LINE} onUseReply={vi.fn()} />)
    await act(async () => { fireEvent.click(checkButton()) })
    expect(globalThis.fetch.mock.calls[0][0]).toBe('/api/auth/admin/tickets/a%2Fb%3Fc%3D1%23d/bar-check')
  })

  it('a match: the three bars in a real table, the notes, the reply, and when it was checked', async () => {
    const { container } = await checked(MATCH)
    const table = screen.getByRole('table', { name: 'NVDA, 5 minute, Dec 22 10:30 ET' })
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Member saw', 'Stored now', 'Provider'])
    expect(within(table).getAllByRole('rowheader').map(h => h.textContent)).toEqual(['Open', 'High', 'Low', 'Close', 'Volume'])
    expect(cellsOf('Open').map(c => c.textContent)).toEqual(['134.20', '134.20', '134.20'])
    expect(cellsOf('Volume').map(c => c.textContent)).toEqual(['1.2M', '1.2M', '1.2M'])
    expect(container.textContent).not.toContain('differs')
    expect(container.querySelector('strong')).toBeNull()
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual([COPY_NOTE, 'Extended hours were showing.'])
    expect(screen.getByRole('heading', { name: 'Suggested reply' })).toBeTruthy()
    expect(screen.getByText(MATCH.reply)).toBeTruthy()
    const use = screen.getByRole('button', { name: 'Use this reply' })
    expect(document.getElementById(use.getAttribute('aria-describedby')).textContent).toBe(USE_HINT)
    expect(container.querySelector('[data-fix-action]')).toBeNull()
    expect(screen.getByText('Checked at 12:00:05 ET.')).toBeTruthy()
    expect(screen.getByText(LINE)).toBeTruthy()                                     // the bar stays on screen
  })

  it('a difference: a value that differs is bold and says "differs", in words', async () => {
    const { container } = await checked(DIFFERENCE)
    expect(status()).toBe('This bar differs from the provider.')
    expect(cellsOf('High').map(c => c.textContent)).toEqual(['134.80 differs', '134.80 differs', '135.40'])
    expect(cellsOf('Close').map(c => c.textContent)).toEqual(['134.55 differs', '134.55 differs', '134.90'])
    expect(cellsOf('Open').map(c => c.textContent)).toEqual(['134.20', '134.20', '134.20'])
    expect([...container.querySelectorAll('strong')].map(b => b.textContent)).toEqual(['134.80', '134.80', '134.55', '134.55'])
    expect(container.querySelectorAll('td[data-differs]').length).toBe(4)
    expect(screen.getByText(DIFFERENCE.reply)).toBeTruthy()
  })

  it('the way to correct stored bars is text: what to ask the developers for, then their own line. Nothing to press', async () => {
    let view = await checked(DIFFERENCE)
    const { container } = view
    const fix = container.querySelector('[data-fix-action]')
    // the server's two sentences, as they are: the owner's first, the developers' under it and smaller
    expect([...fix.querySelectorAll('p')].map(p => p.textContent)).toEqual([
      'To correct our stored bars, send this report to the developers and ask for a bars refresh for NVDA, 5 minute. Nothing here runs it.',
      'For the developers: POST /api/admin/refresh-bars/NVDA?tf=5.',
    ])
    expect([...fix.querySelectorAll('p')].map(p => /_(detail|small)_/.exec(p.className)?.[1])).toEqual(['detail', 'small'])
    expect(fix.textContent).not.toMatch(/refresh-bars\.|Owner-run|tools\//)       // no tool name, no script path, nothing made up here
    expect(fix.querySelector('a, button, [role], [tabindex]')).toBeNull()
    expect(container.querySelector('a, form, input, textarea')).toBeNull()
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Use this reply', 'Check again'])
    // The owner's sentence alone is printed alone; the developers' line never stands without it; a name is not a sentence.
    view.unmount()
    view = await checked({ ...DIFFERENCE, fix_action: { how: 'Ask the developers.' } })
    expect([...view.container.querySelectorAll('[data-fix-action] p')].map(p => p.textContent)).toEqual(['Ask the developers.'])
    for (const half of [{ name: 'refresh-bars' }, { name: 'refresh-bars', detail: 'For the developers: POST /x.' }, 'refresh-bars', []]) {
      view.unmount()
      view = await checked({ ...DIFFERENCE, fix_action: half })
      expect(view.container.querySelector('table')).toBeTruthy()
      expect(view.container.querySelector('[data-fix-action]')).toBeNull()
    }
  })

  it('small differences: not "matches", the cells that differ are marked, the note says how small, and no fix line', async () => {
    const { container } = await checked(SMALL)
    expect(status()).toBe('This bar is close to the provider, with small differences.')
    expect(container.textContent).not.toContain('matches')
    expect(cellsOf('Close').map(c => c.textContent)).toEqual(['134.55 differs', '134.55 differs', '134.60'])
    expect(container.querySelectorAll('td[data-differs]').length).toBe(2)
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toContain(SMALL_NOTE)
    expect(screen.getByText(SMALL.reply)).toBeTruthy()
    expect(container.querySelector('[data-fix-action]')).toBeNull()
  })

  it('no copy of the bar on this server: the column says so once, and there is no reply to use', async () => {
    const { container } = await checked(NO_COPY)
    expect(status()).toBe('This server has no copy of this bar to compare.')
    expect(cellsOf('Open').map(c => [c.textContent, c.rowSpan])).toEqual([['134.20', 1], ['Not on this server.', 5], ['134.20', 1]])
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual(NO_COPY.notes)
    expect(container.textContent).not.toMatch(/No bar stored|we have no bar|matches/i)
    expect(screen.queryByText('Suggested reply')).toBeNull()
    expect(container.querySelector('[data-fix-action]')).toBeNull()
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Check again'])
  })

  it('a column with nothing in it says why once, across its rows', async () => {
    const { container } = await checked(NOT_AUDITABLE)
    expect(status()).toBe('This timeframe cannot be checked yet.')
    expect(cellsOf('Open').map(c => [c.textContent, c.rowSpan])).toEqual([['134.20', 1], ['Not read.', 5], ['Not read.', 5]])
    for (const row of ['High', 'Low', 'Close', 'Volume']) expect(cellsOf(row).length).toBe(1)
    expect(container.querySelectorAll('tbody td').length).toBe(7)
    expect(screen.getByText(NOT_AUDITABLE.reply)).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('a close-only bar, a bar with no volume and a provider with no bar', async () => {
    await checked(CLOSE_ONLY)
    expect(cellsOf('Open').map(c => [c.textContent, c.rowSpan])).toEqual([
      ['Close only (line chart).', 3], ['134.20', 1], ['The provider has no bar at this time.', 5]])
    expect(cellsOf('High').map(c => c.textContent)).toEqual(['134.80'])
    expect(cellsOf('Close').map(c => c.textContent)).toEqual(['134.55', '134.55'])
    // No volume: the cell says so, and it is not the column's line about something else.
    expect(cellsOf('Volume').map(c => [c.textContent, c.rowSpan])).toEqual([['None', 1], ['None', 1]])
  })

  it.each([
    ['still forming', TOO_EARLY, 'This bar is still forming. Check again after 10:35 ET.'],
    ['the provider did not answer', UNAVAILABLE, 'The data provider did not answer. Try again in a minute.'],
  ])('%s: the headline, what the member saw, and no reply to use', async (_name, body, headline) => {
    const { container } = await checked(body)
    expect(status()).toBe(headline)
    expect(cellsOf('Close').map(c => c.textContent)).toEqual(['134.55'])
    expect(cellsOf('Open').map(c => c.textContent)).toEqual(['134.20', 'Not read.', 'Not read.'])
    expect(screen.queryByText('Suggested reply')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Use this reply' })).toBeNull()
    expect(container.textContent).not.toContain('matches')
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Check again'])
  })

  it('prints what the server sent as text', async () => {
    const { container } = await checked({
      ...MATCH, headline: '<img src=x onerror=alert(1)>', notes: ['<script>alert(2)</script>'], reply: '<a href="/x">press</a>',
      columns: [column('seen', '<b>Member saw</b>', { ...VALUES, o: '<i>1</i>' })],
    })
    expect(container.querySelector('img, script, a, b, i')).toBeNull()
    expect(status()).toBe('<img src=x onerror=alert(1)>')
    expect(screen.getByText('<i>1</i>')).toBeTruthy()
  })
})

describe('BarCheck: Use this reply', () => {
  it('hands the reply to the reply box and sends nothing', async () => {
    const { onUseReply } = await checked(DIFFERENCE)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)                              // the check itself
    fireEvent.click(screen.getByRole('button', { name: 'Use this reply' }))
    expect(onUseReply.mock.calls).toEqual([[DIFFERENCE.reply]])
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)                              // and nothing after it
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(DIFFERENCE.reply)).toBeTruthy()                        // the answer stays where it was
  })

  it('says so when the reply box could not take it, and stops saying it when it could', async () => {
    const onUseReply = vi.fn(() => false)
    await checked(MATCH, { onUseReply })
    fireEvent.click(screen.getByRole('button', { name: 'Use this reply' }))
    expect(screen.getByRole('alert').textContent).toBe('Send or clear your internal note first.')
    onUseReply.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Use this reply' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onUseReply).toHaveBeenCalledTimes(2)
  })
})

describe('BarCheck: when the check does not answer', () => {
  it.each([
    ['20 checks in the hour', () => answers({ detail: 'Rate limit exceeded' }, 429), 'That is 20 checks this hour. Try again later.'],
    ['no network', () => Promise.reject(new TypeError('Failed to fetch')), 'The check did not finish. Nothing was changed. Try again.'],
    ['a server error', () => answers({ detail: 'Internal Server Error' }, 500), 'The check did not finish. Nothing was changed. Try again.'],
    ['a body that is no answer', () => answers({ verdict: 'match' }), 'The check did not finish. Nothing was changed. Try again.'],
    ['a body that is not JSON', () => Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('x') } }), 'The check did not finish. Nothing was changed. Try again.'],
  ])('%s: one line, and the button is there to press again', async (_name, reply, line) => {
    globalThis.fetch.mockReturnValueOnce(reply())
    const { container } = render(<BarCheck ticketId="t1" barLine={LINE} onUseReply={vi.fn()} />)
    await act(async () => { fireEvent.click(checkButton()) })
    expect(screen.getByRole('alert').textContent).toBe(line)
    expect(status()).toBe('')
    expect(container.querySelector('table')).toBeNull()
    expect(container.textContent).not.toContain('matches')
    expect(checkButton().textContent).toBe('Check this bar')
    expect(checkButton().getAttribute('aria-disabled')).toBeNull()

    globalThis.fetch.mockReturnValueOnce(answers(MATCH))
    await act(async () => { fireEvent.click(checkButton()) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(status()).toBe('This bar matches the provider.')
  })

  it.each([
    ['this account cannot run it', 403, { detail: 'This account cannot run a bar check' }, 'This account cannot run a bar check.'],
    ['not an admin', 403, { detail: 'Admin access required' }, 'Admin access required.'],
    ['the report is gone', 404, { detail: 'This report was not found' }, 'This report was not found.'],
    ['the report has no bar', 404, { detail: 'This report has no bar.' }, 'This report has no bar.'],
    ['a refusal with no sentence', 404, { detail: [{ msg: 'x' }] }, 'The check cannot run for this report. Nothing was changed.'],
    ['a refusal that is not JSON', 403, null, 'The check cannot run for this report. Nothing was changed.'],
  ])('a refusal (%s): the server\'s own sentence, and nothing to press again', async (_name, code, body, line) => {
    globalThis.fetch.mockReturnValueOnce(body === null
      ? Promise.resolve({ ok: false, status: code, json: async () => { throw new SyntaxError('x') } })
      : answers(body, code))
    const { container, rerender } = render(<BarCheck ticketId="t1" barLine={LINE} onUseReply={vi.fn()} />)
    checkButton().focus()
    await act(async () => { fireEvent.click(checkButton()) })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(line)
    expect(container.textContent).not.toMatch(/try again/i)
    expect(screen.queryByRole('button')).toBeNull()                                 // no button: a second press would get the same answer
    expect(screen.queryByText(HINT)).toBeNull()
    expect(document.activeElement).toBe(alert)                                      // the keyboard is not left on nothing
    expect(screen.getByText(LINE)).toBeTruthy()                                     // the bar stays on screen
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    // it is this report's refusal: another report has its button, and no sentence
    rerender(<BarCheck ticketId="t2" barLine="Bar: AAPL, Daily, Dec 22, 2026. Close 271.40." onUseReply={vi.fn()} />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(checkButton().textContent).toBe('Check this bar')
  })

  it('a failure that is not a refusal does not take the keyboard, and stays on its own report', async () => {
    globalThis.fetch.mockReturnValueOnce(answers({ detail: 'Internal Server Error' }, 500))
    const { rerender } = render(<BarCheck ticketId="t1" barLine={LINE} onUseReply={vi.fn()} />)
    checkButton().focus()
    await act(async () => { fireEvent.click(checkButton()) })
    expect(screen.getByRole('alert').getAttribute('tabindex')).toBeNull()
    expect(document.activeElement).toBe(checkButton())
    rerender(<BarCheck ticketId="t2" barLine="Bar: AAPL, Daily, Dec 22, 2026. Close 271.40." onUseReply={vi.fn()} />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a second check clears the first answer while it is out, and a failure leaves no old answer standing', async () => {
    const { container } = await checked(MATCH)
    globalThis.fetch.mockReturnValueOnce(answers({}, 502))
    await act(async () => { fireEvent.click(checkButton()) })
    expect(container.querySelector('table')).toBeNull()
    expect(screen.queryByText(MATCH.reply)).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('The check did not finish. Nothing was changed. Try again.')
  })
})

describe('BarCheck: one report at a time', () => {
  it('an answer is never shown on another report', async () => {
    const { rerender, container } = await checked(MATCH)
    expect(status()).toBe('This bar matches the provider.')
    rerender(<BarCheck ticketId="t2" barLine="Bar: AAPL, Daily, Dec 22, 2026. Close 271.40." onUseReply={vi.fn()} />)
    expect(status()).toBe('')
    expect(container.querySelector('table')).toBeNull()
    expect(checkButton().textContent).toBe('Check this bar')
  })

  it('an answer that arrives after the drawer moved on is dropped', async () => {
    let finish
    globalThis.fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const { rerender, container } = render(<BarCheck ticketId="t1" barLine={LINE} onUseReply={vi.fn()} />)
    fireEvent.click(checkButton())
    rerender(<BarCheck ticketId="t2" barLine="Bar: AAPL, Daily, Dec 22, 2026. Close 271.40." onUseReply={vi.fn()} />)
    await act(async () => { finish({ ok: true, status: 200, json: async () => MATCH }) })
    await waitFor(() => expect(checkButton().getAttribute('aria-disabled')).toBeNull())
    expect(status()).toBe('')
    expect(container.querySelector('table')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a check that fails after the drawer moved on says nothing on the new report', async () => {
    let fail
    globalThis.fetch.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
    const { rerender } = render(<BarCheck ticketId="t1" barLine={LINE} onUseReply={vi.fn()} />)
    fireEvent.click(checkButton())
    rerender(<BarCheck ticketId="t2" barLine="Bar: AAPL, Daily, Dec 22, 2026. Close 271.40." onUseReply={vi.fn()} />)
    await act(async () => { fail(new TypeError('Failed to fetch')) })
    await waitFor(() => expect(checkButton().getAttribute('aria-disabled')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('BarCheck: the stylesheet', () => {
  it('gives every button a finger-sized target at 1024 and narrower', () => {
    const touch = /@media \(max-width: 1024px\) \{([\s\S]*?)\n\}/.exec(CSS)[1]
    expect(touch).toMatch(/\.btn, \.btnPrimary \{ min-height: var\(--tap-min, 44px\); \}/)
  })

  it('uses only the two breakpoints and only design tokens for colour', () => {
    expect([...CSS.matchAll(/@media \(([^)]+)\)/g)].map(m => m[1])).toEqual(['max-width: 1024px', 'max-width: 640px'])
    expect(CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
    expect(CSS).not.toMatch(/--(gold|accent)/)
  })
})
