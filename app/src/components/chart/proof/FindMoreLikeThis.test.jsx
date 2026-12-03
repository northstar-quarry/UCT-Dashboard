// app/src/components/chart/proof/FindMoreLikeThis.test.jsx
//
// G15 panel: closed until opened (nothing fetched before); opened, it lists each output with its mark, the newest
// nightly list of a marked signal (hits with the server backtest's rate BESIDE its base rate, "too few" by count),
// the skipped symbols by reason (never a hit), and a refusal by name. Marking posts `{output, on}`.
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import FindMoreLikeThis, { horizonText, skippedText } from './FindMoreLikeThis'

const DEF = 'u_0123456789ab'

const LIST = {
  state: 'done', session: '2026-11-27', evaluated: 5000, hit_count: 2, skipped_count: 3, not_reached: 0, capped: 0,
  skipped: {
    'data-late': { count: 2, word: 'data late', why: 'the newest daily bar on this server is 2026-11-24' },
    'data-behind': { count: 1, word: 'last session not in yet', why: 'not arrived' },
  },
  hits: [
    { sym: 'AAA', t: '2026-11-27', close: 160, context: { min_signals: 30, bars: 1260, horizons: [
      { h: 5, signals: 44, too_few: false, rose: 61.4, base_rose: 52.2 },
      { h: 20, signals: 12, too_few: true, rose: null, base_rose: null }] } },
    { sym: 'BBB', t: '2026-11-27', close: 151 },
  ],
}

function server(initial) {
  const calls = []
  let state = initial
  const fetcher = async (url, opts = {}) => {
    calls.push({ url, opts })
    if (opts.method === 'POST') {
      const body = JSON.parse(opts.body)
      if (body.output === 'nope') return { ok: false, status: 409, json: async () => ({ detail: { reason: 'gone', why: 'this indicator has no output' } }) }
      state = { ...state, outputs: state.outputs.map((o) => (o.output === body.output ? { ...o, marked: body.on } : o)) }
    }
    return { ok: true, status: 200, json: async () => state }
  }
  return { fetcher, calls }
}

function open(container) {
  const d = container.querySelector('[data-find-more]')
  d.open = true
  fireEvent(d, new Event('toggle'))
}

describe('G15 FindMoreLikeThis panel', () => {
  it('renders nothing for a house indicator, and fetches nothing until opened', () => {
    const { container: house } = render(<FindMoreLikeThis defId="rsi" />)
    expect(house.querySelector('[data-find-more]')).toBeNull()
    const { fetcher, calls } = server({ enabled: true, outputs: [], lists: {} })
    render(<FindMoreLikeThis defId={DEF} fetcher={fetcher} />)
    expect(calls).toHaveLength(0)
  })

  it('shows the list: hits with their rate beside the base rate, and the skipped symbols by reason', async () => {
    const { fetcher } = server({ enabled: true, outputs: [{ output: 'value', title: 'Breakout', marked: true }], lists: { value: LIST } })
    const { container } = render(<FindMoreLikeThis defId={DEF} fetcher={fetcher} />)
    open(container)
    await waitFor(() => expect(container.querySelector('[data-find-more-hit="AAA"]')).not.toBeNull())
    expect(screen.getByText(/Fired on the 2026-11-27 close on 2 of 5,000 symbols/)).toBeTruthy()
    const ctx = container.querySelector('[data-find-more-hit="AAA"] [data-find-more-context]').textContent
    expect(ctx).toContain('5 bars: 61% rose (every bar: 52%)')
    expect(ctx).toContain('20 bars: too few signals (12 of 30 needed)')
    expect(container.querySelector('[data-find-more-hit="BBB"] [data-find-more-context]')).toBeNull()
    const skipped = container.querySelector('[data-find-more-skipped]').textContent
    expect(skipped).toBe('Skipped 3 (no hit claimed for them): 2 data late, 1 last session not in yet.')
  })

  it('a refused list is said by name, never an empty list', async () => {
    const refused = { state: 'refused', reason: 'not-a-signal', why: 'value is a number, not a yes/no signal', hits: [] }
    const { fetcher } = server({ enabled: true, outputs: [{ output: 'value', marked: true }], lists: { value: refused } })
    const { container } = render(<FindMoreLikeThis defId={DEF} fetcher={fetcher} />)
    open(container)
    await waitFor(() => expect(container.querySelector('[data-find-more-refused]')).not.toBeNull())
    expect(container.querySelector('[data-find-more-refused]').textContent).toBe('Not run: value is a number, not a yes/no signal.')
    expect(container.querySelector('[data-find-more-list]')).toBeNull()
  })

  it('marking posts {output, on} and shows the pending state', async () => {
    const { fetcher, calls } = server({ enabled: true, outputs: [{ output: 'value', marked: false }], lists: {} })
    const { container } = render(<FindMoreLikeThis defId={DEF} fetcher={fetcher} />)
    open(container)
    await waitFor(() => expect(container.querySelector('[data-find-more-toggle="value"]')).not.toBeNull())
    fireEvent.click(container.querySelector('[data-find-more-toggle="value"]'))
    await waitFor(() => expect(container.querySelector('[data-find-more-pending]')).not.toBeNull())
    const post = calls.find((c) => c.opts.method === 'POST')
    expect(post.url).toBe(`/api/user-definitions/${DEF}/find-more`)
    expect(JSON.parse(post.opts.body)).toEqual({ output: 'value', on: true })
  })

  // ⛔ (TERM-033, 2026-12-02) an accepted mark whose answer cannot be read is said, never drawn as "nothing marked"
  it('a marking the server took but whose answer cannot be read keeps the panel and says so (CONTROL: a readable answer)', async () => {
    const state = { enabled: true, outputs: [{ output: 'value', title: 'Breakout', marked: false }], lists: {} }
    const fetcher = async (url, opts = {}) => (opts.method === 'POST'
      ? { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <') } }
      : { ok: true, status: 200, json: async () => state })
    const { container } = render(<FindMoreLikeThis defId={DEF} fetcher={fetcher} />)
    open(container)
    await waitFor(() => expect(container.querySelector('[data-find-more-toggle="value"]')).not.toBeNull())
    fireEvent.click(container.querySelector('[data-find-more-toggle="value"]'))
    await waitFor(() => expect(container.querySelector('[data-find-more-error]')).not.toBeNull())
    expect(container.querySelector('[data-find-more-error]').textContent).toMatch(/its answer could not be read/)
    expect(container.querySelector('[data-find-more-toggle="value"]'), 'the outputs are still drawn').not.toBeNull()
    // CONTROL: the same press with a readable answer shows no error
    const { fetcher: ok } = server({ enabled: true, outputs: [{ output: 'value', marked: false }], lists: {} })
    const { container: c2 } = render(<FindMoreLikeThis defId={DEF} fetcher={ok} />)
    open(c2)
    await waitFor(() => expect(c2.querySelector('[data-find-more-toggle="value"]')).not.toBeNull())
    fireEvent.click(c2.querySelector('[data-find-more-toggle="value"]'))
    await waitFor(() => expect(c2.querySelector('[data-find-more-pending]')).not.toBeNull())
    expect(c2.querySelector('[data-find-more-error]')).toBeNull()
  })

  it('the words: a rate never without its base rate, and no sentence for nothing skipped', () => {
    expect(horizonText({ h: 5, signals: 40, too_few: false, rose: 70, base_rose: null }, 30)).toBe('5 bars: too few signals (40 of 30 needed)')
    expect(horizonText({ h: 5, signals: 40, too_few: false, rose: 70, base_rose: 50 }, 30)).toBe('5 bars: 70% rose (every bar: 50%)')
    expect(skippedText({ skipped: {}, skipped_count: 0 })).toBeNull()
  })
})
