import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import ComingSoon from './ComingSoon'

function renderPage() {
  return render(<MemoryRouter><ComingSoon /></MemoryRouter>)
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, already: false }) })
  ))
})

// The page reads "now" through Date.now() only, so a test stands at a moment by
// replacing it; the real one comes back after every test, with the env value.
const realDateNow = Date.now
const standAt = (iso) => { Date.now = () => new Date(iso).getTime() }

afterEach(() => {
  Date.now = realDateNow
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// A launch date is a build-time value (VITE_LAUNCH_DATE). None is set by default.
const setLaunchDate = (value) => vi.stubEnv('VITE_LAUNCH_DATE', value)

// Everything a visitor can read, without the footer (its copyright year is not a launch date).
function visibleText(container) {
  const copy = container.cloneNode(true)
  copy.querySelector('footer').remove()
  return copy.textContent
}

// A month with a day number ("Jan 1", "January 1"), or a year.
const A_DATE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b20\d\d\b/i

// How far along the curve the "you are here" seam sits (0..1): the solid line
// is drawn as one dash of that length.
function seamOf(container) {
  const travelled = [...container.querySelectorAll('svg[viewBox="0 0 1600 800"] path')]
    .find((path) => path.style.strokeDasharray)
  return Number.parseFloat(travelled.style.strokeDasharray)
}

describe('ComingSoon', () => {
  it('leads with COMING SOON', () => {
    renderPage()
    // The two lines are separate spans for the stagger; aria-label carries the
    // readable name.
    expect(screen.getByRole('heading', { name: /coming soon/i })).toBeInTheDocument()
  })

  it('shows the locked tagline and the product name', () => {
    renderPage()
    expect(screen.getByText('Navigate the market, effectively.')).toBeInTheDocument()
    expect(screen.getByText('UCT Intelligence')).toBeInTheDocument()
  })

  describe('brand', () => {
    it('signs the page with the real mark, not a stand-in glyph', () => {
      const { container } = renderPage()
      expect(screen.getByRole('img', { name: /uncharted territory/i })).toBeInTheDocument()
      // ⊕ (U+2295) stood in for the logo here for two months. If it ever comes
      // back, that is a regression and not a placeholder anyone chose.
      expect(container.textContent).not.toMatch(/⊕/)
    })

    it('carries the compass rose the chart is read against', () => {
      const { container } = renderPage()
      // Decorative, so it has no accessible name to query by — assert on the
      // artifact instead: a second, larger copy of the mark on the page.
      // Selected by role, not document order — the rose is painted into the
      // background before the header, so index order is the reverse of reading
      // order and would silently swap these two.
      const marks = container.querySelectorAll('svg[viewBox="0 0 100 100"]')
      expect(marks).toHaveLength(2)
      const lockup = container.querySelector('svg[viewBox="0 0 100 100"][role="img"]')
      const rose = container.querySelector('svg[viewBox="0 0 100 100"][aria-hidden="true"]')
      expect(lockup).toBeTruthy()
      expect(rose).toBeTruthy()

      // The two say the mark in different registers, and that difference is the
      // design: the lockup is the real logo, the rose is its gold restatement.
      // Scoped to each svg — the curve behind them carries gradients of its own.
      expect(lockup.querySelectorAll('linearGradient')).toHaveLength(0)
      expect(lockup.querySelector('path').getAttribute('stroke')).toMatch(/#E23E23|#67DB44/i)
      expect(rose.querySelectorAll('linearGradient')).toHaveLength(2)
    })
  })

  // 2026-12-20 (owner): Apple's organization enrollment reads this page as the company website and
  // rejects one with "minimal content", so the footer names the legal entity, links Help, Terms and
  // Privacy, and says in plain facts what the product is. Mutation proof: drop "LLC" from the copyright
  // line, or the Help link, or the about paragraph -> RED.
  it('names the legal entity, says what the product is, and links help and the legal pages', () => {
    const { container } = renderPage()
    const foot = container.querySelector('footer')
    expect(foot.textContent).toMatch(/© \d{4} Uncharted Territory LLC/)
    expect(foot.querySelector('a[href="/help"]')).toHaveTextContent('Help')
    expect(foot.querySelector('a[href="/terms"]')).toHaveTextContent('Terms')
    expect(foot.querySelector('a[href="/privacy"]')).toHaveTextContent('Privacy')
    const about = foot.querySelector('[data-cs-about]')
    expect(about.textContent).toMatch(/market research and education platform/)
    expect(about.textContent).toMatch(/not investment advice/)
    // House style: zero em dashes; and no prices on the holding page.
    expect(about.textContent).not.toMatch(/\u2014|\$/)
  })

  it('keeps a route to log in for existing members', () => {
    renderPage()
    expect(screen.getByRole('link', { name: /log in/i })).toHaveAttribute('href', '/login')
  })

  it('offers no way to create an account', () => {
    const { container } = renderPage()
    const hrefs = [...container.querySelectorAll('a')].map(a => a.getAttribute('href'))
    expect(hrefs).not.toContain('/signup')
    expect(hrefs).not.toContain('/subscribe')
    expect(hrefs).not.toContain('/pricing')
    expect(screen.queryByText(/free trial/i)).not.toBeInTheDocument()
  })

  it('posts the email to the waitlist and confirms', async () => {
    renderPage()
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'trader@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: /notify me/i }))

    await waitFor(() => {
      expect(screen.getByText(/you're on the list/i)).toBeInTheDocument()
    })

    expect(fetch).toHaveBeenCalledWith('/api/waitlist', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'trader@example.com' }),
    }))
  })

  it('reports a distinct message for an address already on the list', async () => {
    vi.stubGlobal('fetch', vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, already: true }) })
    ))
    renderPage()
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'trader@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: /notify me/i }))

    await waitFor(() => {
      expect(screen.getByText(/already on the list/i)).toBeInTheDocument()
    })
  })

  it('surfaces a server error instead of a false confirmation', async () => {
    vi.stubGlobal('fetch', vi.fn(() =>
      Promise.resolve({ ok: false, json: () => Promise.resolve({ detail: 'Could not save that.' }) })
    ))
    renderPage()
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'trader@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: /notify me/i }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Could not save that.')
    })
    expect(screen.queryByText(/you're on the list/i)).not.toBeInTheDocument()
  })

  it('survives a network failure without claiming success', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    renderPage()
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'trader@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: /notify me/i }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/no connection/i)
    })
  })

  it('does not submit an empty email', () => {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: /notify me/i }))
    // Not "fetch was never called" — the analytics tracker also posts through
    // fetch (jsdom has no sendBeacon), so assert on the waitlist call itself.
    const waitlistCalls = fetch.mock.calls.filter(([url]) => url === '/api/waitlist')
    expect(waitlistCalls).toHaveLength(0)
    expect(screen.getByRole('alert')).toHaveTextContent(/enter an email/i)
  })

  // 2026-12-29 (owner): "show no date until I pick one". The launch moved off Jan 1 with no new day chosen,
  // so the page has NO default date: no clock, no date label, no "doors open" line, whatever day it is.
  // Mutation proof: give launchDate() the old Jan 1 fallback back -> every test in this block is RED.
  describe('with no launch date (the default)', () => {
    // Before the old Jan 1 date, on it, and after it: the old default would show a clock on the first,
    // "Doors open today." on the second and "Opening imminently." on the third.
    const MOMENTS = [
      ['before the old date', '2026-12-30T15:00:00Z'],
      ['on the old date', '2027-01-01T17:00:00Z'],
      ['days after the old date', '2027-01-05T17:00:00Z'],
    ]

    it.each(MOMENTS)('shows no clock and no date, %s', (_name, now) => {
      standAt(now)
      const { container } = renderPage()
      // No clock.
      expect(screen.queryByLabelText(/time until launch/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/^days?$/i)).not.toBeInTheDocument()
      expect(screen.queryByText('hrs')).not.toBeInTheDocument()
      expect(screen.queryByText('min')).not.toBeInTheDocument()
      // Neither of the two lines that stand in for a clock once a date has passed.
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      const text = visibleText(container)
      expect(text).not.toMatch(/doors open|opening imminently|today|tomorrow/i)
      // No date anywhere, the end of the curve included.
      expect(text).not.toMatch(A_DATE)
    })

    it('says so in plain words where the clock was, and promises no time', () => {
      const { container } = renderPage()
      const line = container.querySelector('[data-cs-no-date]')
      expect(line).toHaveTextContent(/^Launch date To be announced$/)
      // In the clock's place: after the two links, before the waitlist form.
      const room = screen.getByRole('link', { name: /live trading room/i })
      const form = container.querySelector('form')
      expect(room.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(line.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('labels the end of the curve "Launch", with no day and no "doors open"', () => {
      renderPage()
      expect(screen.getByText('Launch')).toBeInTheDocument()
      expect(screen.queryByText('Doors open')).not.toBeInTheDocument()
    })

    it('keeps the seam in one fixed place, whatever day it is', () => {
      const seams = MOMENTS.map(([, now]) => {
        standAt(now)
        const { container, unmount } = renderPage()
        const seam = seamOf(container)
        unmount()
        return seam
      })
      expect(seams[0]).toBeCloseTo(0.65, 6)
      expect(seams[1]).toBe(seams[0])
      expect(seams[2]).toBe(seams[0])
    })

    it('keeps everything else: headline, waitlist, founder access, footer', () => {
      const { container } = renderPage()
      expect(screen.getByRole('heading', { name: /coming soon/i })).toBeInTheDocument()
      expect(screen.getByText('Navigate the market, effectively.')).toBeInTheDocument()
      expect(screen.getByLabelText(/email address/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /notify me/i })).toBeInTheDocument()
      expect(screen.getByRole('heading', { name: /founder access/i })).toBeInTheDocument()
      const foot = container.querySelector('footer')
      expect(foot.textContent).toMatch(/© \d{4} Uncharted Territory LLC/)
      expect(foot.querySelector('a[href="/terms"]')).toHaveTextContent('Terms')
      expect(foot.querySelector('a[href="/privacy"]')).toHaveTextContent('Privacy')
    })
  })

  // A value the page cannot read as one exact moment is "no date". It used to fall back to Jan 1.
  // Plain words and a bare day parse in some browsers (to 2001, or to midnight UTC, the evening before
  // in New York); a time with no offset is a different moment in every visitor's time zone.
  describe('with an unreadable launch date', () => {
    it.each([
      ['empty', ''],
      ['blank', '   '],
      ['a word', 'soon'],
      ['a day in words', 'Feb 12'],
      ['a day in words with a year', 'February 12, 2027'],
      ['a day with no time', '2027-02-12'],
      ['a time with no offset', '2027-02-12T09:00:00'],
      ['a day that does not exist', '2027-13-45T09:00:00-05:00'],
    ])('treats %s as no date', (_name, value) => {
      setLaunchDate(value)
      standAt('2026-12-30T15:00:00Z')
      const { container } = renderPage()
      expect(container.querySelector('[data-cs-no-date]')).toHaveTextContent(/launch date to be announced/i)
      expect(screen.queryByLabelText(/time until launch/i)).not.toBeInTheDocument()
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(screen.getByText('Launch')).toBeInTheDocument()
      expect(visibleText(container)).not.toMatch(A_DATE)
    })
  })

  // The control: one variable brings the clock, the date label and the moving seam back, unchanged.
  describe('with a launch date set', () => {
    // Mon Mar 15 2027, 9am in New York (daylight time, so -04:00) = 13:00 UTC.
    const LAUNCH = '2027-03-15T09:00:00-04:00'

    it('counts down to it', () => {
      setLaunchDate(LAUNCH)
      standAt('2027-03-12T10:29:00Z') // 3 days, 2 hours and 31 minutes before
      const { container } = renderPage()
      const clock = screen.getByLabelText(/time until launch/i)
      expect(clock).toHaveTextContent(/^3days02hrs31min$/)
      expect(container.querySelector('[data-cs-no-date]')).toBeNull()
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('says "day", not "days", on the last day', () => {
      setLaunchDate(LAUNCH)
      standAt('2027-03-14T10:29:00Z')
      renderPage()
      expect(screen.getByLabelText(/time until launch/i)).toHaveTextContent(/^1day02hrs31min$/)
    })

    it('labels the end of the curve with the day, in New York time', () => {
      setLaunchDate(LAUNCH)
      standAt('2027-03-12T10:29:00Z')
      renderPage()
      expect(screen.getByText('MAR 15')).toBeInTheDocument()
      expect(screen.getByText('Doors open')).toBeInTheDocument()
      expect(screen.queryByText('Launch')).not.toBeInTheDocument()
    })

    it('reads a UTC moment too (Z), and names the New York day', () => {
      setLaunchDate('2027-03-16T02:00:00Z') // still Mar 15 in New York
      standAt('2027-03-12T10:29:00Z')
      renderPage()
      expect(screen.getByText('MAR 15')).toBeInTheDocument()
    })

    it('moves the seam along the curve as the day comes closer', () => {
      setLaunchDate(LAUNCH)
      const seamAt = (now) => {
        standAt(now)
        const { container, unmount } = renderPage()
        const seam = seamOf(container)
        unmount()
        return seam
      }
      const early = seamAt('2026-09-01T12:00:00Z')
      const late = seamAt('2027-03-01T12:00:00Z')
      expect(early).toBeGreaterThanOrEqual(0.56)
      expect(late).toBeGreaterThan(early)
      expect(late).toBeLessThanOrEqual(0.74)
    })
  })

  it('links published work as proof, not just a claim', () => {
    renderPage()
    const proof = document.querySelector('a[href^="https://unchartedterritoryy.substack.com"]')
    expect(proof).toBeInTheDocument()
    expect(proof).toHaveAttribute('target', '_blank')
    expect(proof).toHaveAttribute('rel', expect.stringContaining('noopener'))
    // Names what is actually published there — the Morning Wire stages as a
    // draft, so pointing people at it would send them somewhere it isn't.
    expect(proof.textContent).toMatch(/sunday scans/i)
    expect(proof.textContent).not.toMatch(/morning wire/i)
  })

  it('points a live-trading-room visitor at the room page', () => {
    renderPage()
    const room = screen.getByRole('link', { name: /looking for the live trading room\? uncharted territory/i })
    // A full page load, not a client route: /live-trading-room is a static page
    // the server answers, so the SPA router must not intercept it.
    expect(room).toHaveAttribute('href', '/live-trading-room')
    expect(room).not.toHaveAttribute('target')
    // Above the waitlist and the clock's slot, so it is in the first screen on a phone.
    const form = document.querySelector('form')
    expect(room.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  describe('once a launch date that was set has passed', () => {
    // The flags are a deliberate human action, so the page has to hold this
    // state gracefully for however long it takes someone to flip them.
    // Only with a date SET: with none there is no moment to pass (see above).
    beforeEach(() => { setLaunchDate('2027-03-15T09:00:00-04:00') })

    it('says doors open today, not an empty countdown, on launch day', () => {
      // 2027-03-15 12:00 in New York: the same day as the 09:00 target, past it.
      standAt('2027-03-15T16:00:00Z')
      const { container } = renderPage()
      expect(screen.getByRole('status')).toHaveTextContent(/doors open today/i)
      expect(screen.queryByText(/^days?$/i)).not.toBeInTheDocument()
      expect(container.querySelector('[data-cs-no-date]')).toBeNull()
    })

    it('does not still claim "today" days later', () => {
      standAt('2027-03-19T16:00:00Z')
      renderPage()
      expect(screen.getByRole('status')).toHaveTextContent(/opening imminently/i)
    })

    it('keeps capturing emails after the date passes', () => {
      standAt('2027-03-19T16:00:00Z')
      renderPage()
      expect(screen.getByLabelText(/email address/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /notify me/i })).toBeInTheDocument()
    })
  })

  it('never says "opening bell" — the doors open before the 9:30 bell', () => {
    const { container } = renderPage()
    expect(container.textContent).not.toMatch(/opening bell/i)
  })

  it('makes no performance claims', () => {
    const { container } = renderPage()
    // No win rate, accuracy or backtest number belongs on this page until the
    // signal ledger has earned one. If a performance claim ever lands here,
    // this fails first.
    expect(container.textContent).not.toMatch(/win rate|% accurate|accuracy|backtest/i)
  })

  describe('founder access', () => {
    it('offers every contact route', () => {
      renderPage()
      const hrefs = [...document.querySelectorAll('a')].map(a => a.getAttribute('href'))
      expect(hrefs).toEqual(expect.arrayContaining([
        'https://x.com/TSDR_Trading',
        'https://x.com/Braczyy',
        'mailto:patrick@uctintelligence.com',
        'tel:+16127300632',
      ]))
    })

    it('states the rate lock', () => {
      renderPage()
      expect(screen.getByRole('heading', { name: /founder access/i })).toBeInTheDocument()
      expect(screen.getByText(/locked for as long as you stay/i)).toBeInTheDocument()
    })

    it('opens external profiles safely', () => {
      renderPage()
      const x = document.querySelector('a[href="https://x.com/TSDR_Trading"]')
      expect(x).toHaveAttribute('target', '_blank')
      expect(x).toHaveAttribute('rel', expect.stringContaining('noopener'))
    })

    it('keeps mail and tel links in-place, not new tabs', () => {
      renderPage()
      expect(document.querySelector('a[href^="mailto:"]')).not.toHaveAttribute('target')
      expect(document.querySelector('a[href^="tel:"]')).not.toHaveAttribute('target')
    })
  })
})
