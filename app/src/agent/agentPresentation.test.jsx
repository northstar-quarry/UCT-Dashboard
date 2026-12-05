// RESPONSE PRESENTATION (2026-10-12) — one contract for every Agent answer (present.js), rendered by
// AgentResult, saved with the conversation and restored after navigation / reload. Pins:
//   · the smallest view per result shape; concise by default, depth when asked; FOCUS on what was named
//   · new tools inherit a view (a plain {text, table} or a string gets one)
//   · no empty bubbles — live (push guard) or restored (an empty stored row)
//   · every stored row type restores as its own card; older text-only rows still render
//   · saved views are bounded; nothing scrolls sideways (wrapping rows; stacked cards on a narrow panel)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { registerCapability } from './capabilities'
import { presentOf, compactView, compactViews, itemsFromTurns, wantsDetail, isView, VIEW_MAX_CHARS } from './present'
import { makeBoard } from './__fixtures__/board'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
import AgentResult from './AgentResult'
registerBuiltins()

const PROFILE = {
  text: 'NVDA — Nvidia Corp · Technology / Semiconductors\nPrice $191.40, +1.20% today\nMarket cap $4.66T · P/E 52.10 trailing, 31.00 forward\nSource: UCT fundamentals.',
  link: { href: '/research/NVDA', label: 'Open NVDA in Research' },
  present: { kind: 'metrics', title: 'NVDA — Nvidia Corp', items: [
    { label: 'Price', value: '$191.40', aka: ['price', 'quote'] },
    { label: 'Market cap', value: '$4.66T', aka: ['market cap', 'valuation'] },
    { label: 'P/E (trailing)', value: '52.10', aka: ['pe', 'p/e', 'price to earnings'] },
    { label: 'Sector', value: 'Technology / Semiconductors', aka: ['sector', 'industry'] },
  ] },
}

describe('1 · presentOf: the smallest view, chosen from the RESULT and the member\'s intent', () => {
  it('FOCUS: a named figure is shown alone; the full profile stays one tap away', () => {
    const v = presentOf(PROFILE, { message: "what's NVDA's market cap?" })
    expect(v).toMatchObject({ kind: 'value', value: '$4.66T', label: 'NVDA — Nvidia Corp · Market cap' })
    expect(v.details.items.map(i => i.label)).toEqual(['Price', 'Market cap', 'P/E (trailing)', 'Sector'])
    expect(v.details.text).toContain('Source: UCT fundamentals.')
    expect(v.link.href).toBe('/research/NVDA')
  })
  it('FOCUS works through a result\'s own alternate names (P/E → "pe ratio")', () => {
    expect(presentOf(PROFILE, { message: "what's AMD's PE ratio" })).toMatchObject({ kind: 'value', value: '52.10' })
  })
  it('two named figures → just those two; nothing named → all of them', () => {
    expect(presentOf(PROFILE, { message: 'price and market cap of NVDA' }).items.map(i => i.label)).toEqual(['Price', 'Market cap'])
    expect(presentOf(PROFILE, { message: 'tell me about NVDA' }).items).toHaveLength(4)
  })
  it('a request for DEPTH shows the full answer, not just the figure', () => {
    expect(wantsDetail('explain how that is calculated')).toBe(true)
    expect(wantsDetail("what's NVDA's market cap?")).toBe(false)
    const v = presentOf(PROFILE, { message: 'give me the market cap and explain it in detail' })
    expect(v.kind).toBe('metrics')
    expect(v.text).toContain('Source: UCT fundamentals.')
  })
  it('a server-built single value passes straight through', () => {
    expect(presentOf({ text: 'long methodology…', present: { kind: 'value', value: '25.6%', label: 'US · % above 50-day', note: 'As of 2026-10-09 close' } }))
      .toMatchObject({ kind: 'value', value: '25.6%', details: { text: 'long methodology…' } })
  })
  describe('a reply of several blocks states every block in its lead', () => {
    const rows = (n) => Array.from({ length: n }, (_, i) => `• AAA${i} above ${i} — active`).join('\n')
    it('rows, then a truthful negative: the negative is not under Details', () => {
      const t = `Your price alerts (6):\n${rows(6)}\n\nYou have no indicator alerts.`
      const v = presentOf(t)
      expect(v).toMatchObject({ kind: 'text', text: 'Your price alerts (6)\nYou have no indicator alerts.' })
      expect(v.details.text).toBe(t)
    })
    it('rows in both blocks: each is named', () => {
      const v = presentOf(`Your price alerts (6):\n${rows(6)}\n\nYour indicator alerts (2):\n• RSI above 70 — active\n• MACD cross — paused`)
      expect(v.text).toBe('Your price alerts (6)\nYour indicator alerts (2)')
    })
    it('a block that could not be read is said up front', () => {
      expect(presentOf(`Your price alerts (6):\n${rows(6)}\n\nI couldn't read your indicator alerts right now, so they aren't included.`).text).toMatch(/couldn't read your indicator alerts/)
    })
    it('over a table: the same lead', () => {
      const v = presentOf({ text: `Scan (6):\n${rows(6)}\n\nNo earnings dates were available.`, table: { columns: [{ key: 'a', label: 'A' }], rows: [{ a: 1 }] } })
      expect(v).toMatchObject({ kind: 'table', text: 'Scan (6)\nNo earnings dates were available.' })
    })
    it('short blocks with nothing behind them leave no empty Details', () => {
      const long = `${'A first short block that says one whole thing to the member. '.repeat(2).trim()}\n\n${'A second one, which says the other thing they asked about here. '.repeat(2).trim()}`
      const v = presentOf(long)
      expect(v.text.split('\n')).toHaveLength(2)
      expect(v.details).toBeUndefined()
    })
    it('paragraphs of prose keep the single lead', () => {
      const para = 'Breadth narrowed through the week as fewer names held above their rising averages, and the leaders that did hold were concentrated in two groups, which is a pattern worth watching. '.repeat(2).trim()
      const v = presentOf(`${para}\n\n${para}`)
      expect(v.text.split('\n')).toHaveLength(1)
      expect(v.details.text).toContain(para)
    })
    it('a list of one block is unchanged: its lead, the rows in Details', () => {
      const v = presentOf(`Your price alerts (6):\n${rows(6)}`)
      expect(v.text).toBe('Your price alerts (6):')
    })
    it('asked for depth, the whole reply is shown', () => {
      const t = `Your price alerts (6):\n${rows(6)}\n\nYou have no indicator alerts.`
      expect(presentOf(t, { message: 'show me the details of my alerts' })).toMatchObject({ text: t })
    })
    it('a refusal or an error view keeps every block too', () => {
      const v = presentOf({ text: `That didn't run:\n${rows(6)}\n\nNothing was changed.`, error: true })
      expect(v).toMatchObject({ kind: 'error', text: "That didn't run\nNothing was changed." })
    })
    it('a capability view is untouched: it chose its own lead', () => {
      const v = presentOf({ text: `Long:\n${rows(6)}\n\nNote.`, present: { kind: 'value', value: '25.6%', label: 'Float' } })
      expect(v).toMatchObject({ kind: 'value', value: '25.6%' })
    })
  })
  it('INHERITED: a tool that returns only text + a table still gets a view (lead + rows; the rest in details)', () => {
    const long = `Screen: 3,665 stocks match (Price > $10). Showing the first 2 by RS Rank.\n${'More detail. '.repeat(30)}`
    const v = presentOf({ text: long, table: { columns: [{ key: 'ticker', label: 'Symbol' }, { key: 'rs', label: 'RS' }], rows: [{ ticker: 'NVDA', rs: 99 }, { ticker: 'PLTR', rs: 98 }] } }, { message: 'strongest stocks' })
    expect(v.kind).toBe('table')
    expect(v.text).toBe('Screen: 3,665 stocks match (Price > $10). Showing the first 2 by RS Rank.')
    expect(v.details.text).toBe(long.trim())
  })
  it('INHERITED: a plain string answer → prose; a short one is shown whole', () => {
    expect(presentOf('NVDA reports on Nov 19.')).toEqual({ kind: 'text', text: 'NVDA reports on Nov 19.' })
  })
  it('an empty answer is no view at all (so no empty card)', () => {
    expect(presentOf('')).toBeNull()
    expect(presentOf({ text: '   ' })).toBeNull()
  })
  it('a malformed present falls back to the text, never a broken card', () => {
    const v = presentOf({ text: 'Fallback text.', present: { kind: 'value', value: '' } })
    expect(isView(v)).toBe(true)
  })
})

describe('2 · persistence: bounded, restorable, every row type', () => {
  it('a saved view stays under its budget (details trimmed first, never cut JSON)', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ a: `row ${i} ${'x'.repeat(60)}` }))
    const v = compactView({ kind: 'table', table: { columns: [{ key: 'a', label: 'A' }], rows }, details: { text: 'y'.repeat(5000) } })
    expect(JSON.stringify(v).length).toBeLessThanOrEqual(VIEW_MAX_CHARS)
    expect(v.trimmed || v.details?.trimmed).toBeTruthy()
    expect(compactViews([v, v, v]).every(x => JSON.stringify(x).length <= VIEW_MAX_CHARS)).toBe(true)
  })

  const T = (id, role, text, data = null) => ({ id, role, text, data, created_at: 1760000000 + id })
  it('stored rows → the right cards; empty rows → nothing; older rows → plain text', () => {
    const items = itemsFromTurns([
      T(1, 'member', 'breadth and NVDA market cap?'),
      T(2, 'agent', '', { envelope: { disposition: 'apply', reply: '', ops: [{ action: 'breadth.show' }] } }),          // blanked reply
      T(3, 'outcome', 'US · 25.6%…\n\nNVDA…', { kind: 'answered', actions: ['breadth.show', 'stock.profile'], views: [
        { kind: 'value', value: '25.6%', label: 'US · % above 50-day' }, { kind: 'value', value: '$4.66T', label: 'NVDA · Market cap' }] }),
      T(4, 'outcome', 'Switched timeframe to 15', { kind: 'applied', actions: ['chart.setTimeframe'], lines: ['Switched timeframe to 15'] }),
      T(5, 'outcome', 'Proposed: Delete the watchlist “Swing”', { kind: 'proposed', actions: ['watchlist.delete'] }),
      T(6, 'outcome', 'Asked which target.', { kind: 'clarify-target', actions: ['chart.setType'] }),
      T(7, 'outcome', "I didn't change anything: that list doesn't exist.", { kind: 'refused', actions: ['watchlist.add'] }),
      T(8, 'agent', '', { envelope: { disposition: 'clarify', question: { text: 'Which list?', choices: [] } } }),
      T(9, 'outcome', 'An older answer with no data.'),
      T(10, 'outcome', '', { kind: 'answered' }),
    ])
    expect(items.map(i => i.role)).toEqual(['member', 'agent', 'agent', 'receipt', 'proposal', 'question', 'refusal', 'question', 'agent'])
    expect(items[1].present.value).toBe('25.6%')
    expect(items[2].present.value).toBe('$4.66T')
    expect(items[3]).toMatchObject({ lines: ['Switched timeframe to 15'], restored: true })
    expect(items[4]).toMatchObject({ status: 'history', lines: ['Delete the watchlist “Swing”'] })
    expect(items[7].text).toBe('Which list?')
    expect(items.every(i => i.text || i.present || i.lines)).toBe(true)
  })
})

describe('3 · the panel: live answers, restored conversations, no empty containers', () => {
  let envelopes, records, conv
  beforeEach(() => {
    envelopes = []; records = []; conv = null
    try { localStorage.clear() } catch { /* */ }
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
      if (url === '/api/agent/turn') return json({ conversationId: 'c1', envelope: envelopes.shift()(JSON.parse(init.body)), usage: {} })
      if (url === '/api/agent/record') { records.push(JSON.parse(init.body)); return json({ conversationId: 'c1' }) }
      if (String(url).startsWith('/api/agent/conversations/')) return conv ? json(conv) : json({}, 404)
      if (String(url).startsWith('/api/fundamentals-full/')) return json({ name: 'Nvidia Corp', sector: 'Technology', market_cap: 4.66e12, pe_trailing: 52.1, price: 191.4 })
      if (String(url).startsWith('/api/live-prices')) return json({})
      return json({ conversations: [] })
    })
  })
  afterEach(() => { vi.restoreAllMocks() })
  const mount = () => {
    const board = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'AAPL' })
    const r = render(<AgentPanel host={board.host} onClose={() => {}} />)
    const box = screen.getByLabelText('Message UCT Agent')
    const say = async (t) => { await waitFor(() => expect(box.disabled).toBe(false), { timeout: 6000 }); fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' }) }
    return { ...r, say }
  }
  // an EMPTY container: a bubble / result with no text, OR an Agent row (avatar + name) with no content
  const emptyBubbles = () => {
    const t = document.querySelector('[data-testid="agent-transcript"]')
    if (!t) return []
    const blank = [...t.querySelectorAll('[class*="bubble"], [data-testid="agent-result"]')].filter(el => !el.textContent.trim())
    const rows = [...t.querySelectorAll('[class*="agentRow"]')].filter(row => {
      const content = row.querySelector('[class*="bubble"], [data-testid="agent-result"], [data-testid="agent-receipt"], [data-testid="agent-proposal"], [data-testid="agent-question"]')
      return !content || !content.textContent.trim()
    })
    return [...blank, ...rows]
  }

  it('"what\'s NVDA\'s market cap?" → one figure, details on tap, the VIEW saved for the transcript', async () => {
    const { say } = mount()
    envelopes.push((b) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
      ops: [{ action: 'stock.profile', target: b.context.stockData[0].ref, args: { symbol: 'NVDA' } }] }))
    await say("what's NVDA's market cap?")
    const card = await screen.findByTestId('agent-result-value', {}, { timeout: 6000 })
    expect(card.textContent).toContain('$4.66T')
    expect(card.textContent).toContain('Market cap')
    expect(screen.getByTestId('agent-result-details').hasAttribute('open')).toBe(false)
    await waitFor(() => expect(records.some(r => r.outcomeData?.views)).toBe(true), { timeout: 6000 })
    const row = records.find(r => r.outcomeData?.views)
    expect(row.outcomeData.views[0]).toMatchObject({ kind: 'value', value: '$4.66T', v: 1 })
    expect(emptyBubbles()).toEqual([])
  })

  it('a model plan with an EMPTY reply and an answer that came back empty draws no empty bubble', async () => {
    // a query whose answer is EMPTY (a feature that returned nothing) — the push guard's case
    registerCapability({ name: 'zzz.empty', surfaces: ['charts'], target: 'market', query: true, summary: 'test: answers nothing',
      args: { type: 'object', properties: {}, required: [], additionalProperties: false }, answer: async () => '' })
    const { say } = mount()
    envelopes.push((b) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
      ops: [{ action: 'zzz.empty', target: b.context.stockData[0].ref, args: {} }] }))
    await say('anything')
    await waitFor(() => expect(records.length).toBeGreaterThan(0), { timeout: 6000 })
    expect(emptyBubbles()).toEqual([])
  })

  it('RESTORED after navigation: every card is back (value, receipt, proposal, refusal); no empty bubble', async () => {
    localStorage.setItem('uct.agent.conversation', 'c1')
    conv = { id: 'c1', turns: [
      { id: 1, role: 'member', text: "what's NVDA's market cap?", created_at: 1760000001 },
      { id: 2, role: 'agent', text: '', data: { envelope: { disposition: 'apply', ops: [{ action: 'stock.profile' }] } }, created_at: 1760000002 },
      { id: 3, role: 'outcome', text: 'NVDA — Nvidia…', data: { kind: 'answered', actions: ['stock.profile'], views: [{ kind: 'value', value: '$4.66T', label: 'NVDA — Nvidia Corp · Market cap', v: 1 }] }, created_at: 1760000003 },
      { id: 4, role: 'outcome', text: 'Switched timeframe to 15', data: { kind: 'applied', actions: ['chart.setTimeframe'], lines: ['Switched timeframe to 15'] }, created_at: 1760000004 },
      { id: 5, role: 'outcome', text: 'Proposed: Delete the watchlist “Swing”', data: { kind: 'proposed', actions: ['watchlist.delete'] }, created_at: 1760000005 },
      { id: 6, role: 'outcome', text: 'An older answer with no data.', created_at: 1760000006 },
    ] }
    mount()
    expect((await screen.findByTestId('agent-result-value', {}, { timeout: 6000 })).textContent).toContain('$4.66T')
    expect(screen.getByTestId('agent-receipt').textContent).toContain('Switched timeframe to 15')
    expect(screen.getByTestId('agent-proposal').textContent).toMatch(/earlier session/)
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()                       // a restored proposal never applies
    expect(screen.getByTestId('agent-transcript').textContent).toContain('An older answer with no data.')
    expect(emptyBubbles()).toEqual([])
  })
})

describe('4 · responsive: the panel never scrolls sideways; a wide table scrolls in its own box', () => {
  const css = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/agent/AgentResult.module.css'), 'utf8').replace(/\r\n/g, '\n')
  const panelCss = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/agent/AgentPanel.module.css'), 'utf8').replace(/\r\n/g, '\n')
  const bare = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '')
  // the selectors of every rule whose block matches `decl`
  const rulesWith = (t, decl) => [...bare(t).matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(m => decl.test(m[2])).map(m => m[1].trim().replace(/\s+/g, ' '))
  it('the transcript is the size container; .rows never scrolls (no max-height box, overflow hidden)', () => {
    expect(css).toMatch(/\.rows \{[^}]*overflow: hidden/)
    // ACCEPTANCE 2026-10-12: no scroll box nested inside the transcript — rows preview + "Show all"
    expect(css).not.toMatch(/\.rows \{[^}]*max-height/)
    expect(css).toMatch(/@container agentlist \(max-width: 420px\)/)
    expect(panelCss).toMatch(/container: agentlist \/ inline-size/)
  })
  // ⭐ OWNER 2026-12-05 (verbatim): "Yes, I approve horizontal scrolling within individual wide tables, with the ticker or
  // primary identifying column pinned. The entire Agent panel itself should not scroll horizontally. Keep the table
  // scrolling contained within its own component." REPLACES the 10-12 "never scroll horizontally" for the table only.
  it('ONLY the table\'s own scroll box scrolls sideways; the panel, the transcript and .rows never do', () => {
    expect(rulesWith(css, /overflow(-x|-y)?:\s*(auto|scroll)/)).toEqual(['.scroll'])
    expect(css).toMatch(/\.scroll \{[^}]*overflow-x: auto;[^}]*overflow-y: hidden/)
    // the transcript scrolls DOWN only; nothing in the panel's stylesheet scrolls sideways; the panel scrolls on no axis
    expect(panelCss).toMatch(/\.list \{[^}]*overflow-y: auto;[^}]*overflow-x: hidden/)
    expect(rulesWith(panelCss, /overflow-x:\s*(auto|scroll)|overflow:\s*(auto|scroll)/)).toEqual([])
    expect(rulesWith(panelCss, /overflow(-x|-y)?:\s*(auto|scroll)/)).not.toContain('.panel')
    // the identifying (first) column is pinned while the rest scroll
    expect(css).toMatch(/\.scroll \.table th:first-child, \.scroll \.table td:first-child \{[^}]*position: sticky;[^}]*left: 0/)
  })
  // ⭐ OWNER 2026-12-05 (verbatim): "Tickers, prices, percentages, sample sizes and other numerical values should never break
  // awkwardly across lines." REPLACES the 10-12 pin "rows wrap (no nowrap cells)": exactly these rules are nowrap; only a
  // free-text column (and a stacked card below the panel's true minimum) wraps, at word boundaries; nothing breaks mid-token.
  it('exactly these elements are nowrap; text columns and stacked cells wrap at word boundaries; nothing breaks mid-token', () => {
    expect(rulesWith(css, /white-space:\s*nowrap/)).toEqual([
      '.compare .pair dt, .compare .pairNote',
      '.compare .pair dd',
      '.table th, .table td',
      '.cited .meta',
    ])                                 // ('.keep' left with the span: a kept phrase holds by U+00A0 now, see §6)
    expect(css).toMatch(/\.table td\.text \{[^}]*white-space: normal;[^}]*overflow-wrap: break-word/)
    expect(css).not.toMatch(/overflow-wrap:\s*anywhere/)
    expect(css).not.toMatch(/word-break:\s*break-all/)
  })
  it('a table stacks into one card per row ONLY below the panel\'s true minimum (320px panel = a 280px transcript)', () => {
    expect(css).toMatch(/@container agentlist \(max-width: 279px\) \{\s*\.many \.table thead/)
    expect(css).toMatch(/\.many \.table td \{[^}]*white-space: normal;[^}]*overflow-wrap: break-word/)
  })
  it('a wide table renders every cell with its column label, for the stacked narrow layout', () => {
    render(<AgentResult view={{ kind: 'table', table: { columns: [{ key: 'a', label: 'Symbol' }, { key: 'b', label: 'Price' }, { key: 'c', label: 'RS Rank' }], rows: [{ a: 'SUPERLONGTICKERNAME', b: '$1,234,567.89', c: '99' }] } }} />)
    const cells = [...document.querySelectorAll('td')]
    expect(cells.map(c => c.getAttribute('data-label'))).toEqual(['Symbol', 'Price', 'RS Rank'])
    expect(screen.getByTestId('agent-result-table').className).toMatch(/many/)
  })
})

// ── 5 · NARROW PANEL (owner live findings 2026-12-05). Every ticker, number and value below is invented. ──────────
describe('5 · narrow panel: one line per figure, a wide table scrolls in its own box, no silent cuts', () => {
  const cols = (n) => Array.from({ length: n }, (_, i) => ({ key: `c${i}`, label: i ? `Col ${i}` : 'Symbol' }))
  const row = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, i ? `${i}.00%` : 'ABCD']))
  const tableOf = (n, r = 2) => ({ columns: cols(n), rows: Array.from({ length: r }, () => row(n)) })

  // jsdom lays nothing out: the scroll box's room and the table's width are stated here (the CSS half is §4)
  let restore = []
  const lay = ({ room, tableW }) => {
    const def = (prop, get) => {
      const old = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get })
      restore.push(() => (old ? Object.defineProperty(HTMLElement.prototype, prop, old) : delete HTMLElement.prototype[prop]))
    }
    const isBox = (el) => !!el.querySelector?.(':scope > table')
    def('clientWidth', function () { return isBox(this) ? room : 0 })
    def('scrollWidth', function () { return isBox(this) ? Math.max(room, tableW) : 0 })
  }
  afterEach(() => { restore.reverse().forEach(f => f()); restore = [] })

  it('a table that FITS: a plain box (no dead Tab stop, no region that claims to scroll)', () => {
    lay({ room: 300, tableW: 280 })
    render(<AgentResult view={{ kind: 'table', table: tableOf(4) }} />)
    const box = screen.getByRole('table').parentElement
    expect(box.getAttribute('role')).toBeNull()
    expect(box.getAttribute('tabindex')).toBeNull()
  })
  it('a WIDER table scrolls inside its own box: a named, keyboard-reachable region (SidewaysScroll), inside .rows', () => {
    lay({ room: 300, tableW: 520 })
    render(<AgentResult view={{ kind: 'table', table: tableOf(6) }} />)
    const region = screen.getByRole('region', { name: 'Results' })
    expect(region.getAttribute('tabindex')).toBe('0')
    expect(region.querySelector(':scope > table')).not.toBeNull()
    expect(region.parentElement.getAttribute('data-testid')).toBe('agent-result-table')
  })
  it('number cells are marked numeric (right-aligned); a long free-text column may wrap; headings carry their full label', () => {
    const t = { columns: [{ key: 's', label: 'Symbol' }, { key: 'm', label: 'Measure' }, { key: 'v', label: 'Median return' }],
      rows: [{ s: 'ABCD', m: 'All sessions over the whole window', v: '+1.23%' }, { s: 'WXYZ', m: '20-session forward return', v: '-0.45%' }] }
    render(<AgentResult view={{ kind: 'table', table: t }} />)
    const tds = [...document.querySelectorAll('tbody tr:first-child td')]
    expect(tds.map(td => td.className.includes('num'))).toEqual([false, false, true])
    expect(tds.map(td => td.className.includes('text'))).toEqual([false, true, false])
    expect([...document.querySelectorAll('th')].map(th => th.getAttribute('title'))).toEqual(['Symbol', 'Measure', 'Median return'])
  })
  it('NO SILENT COLUMN DROP: past 8 columns a "+N columns" control shows the rest in place', () => {
    const v = presentOf({ text: 'Rows.', table: tableOf(11) })
    expect(v.table.columns).toHaveLength(11)
    render(<AgentResult view={v} />)
    expect(document.querySelectorAll('th')).toHaveLength(8)
    fireEvent.click(screen.getByTestId('agent-cols-more'))
    expect(screen.queryByTestId('agent-cols-more')).toBeNull()
    expect(document.querySelectorAll('th')).toHaveLength(11)
  })
  it('a result wider than the columns kept says how many are not shown (never a quiet drop)', () => {
    const v = presentOf({ text: 'Rows.', table: tableOf(30) })
    expect(v.table.columns).toHaveLength(24)
    expect(v.table.omitted).toBe(6)
    render(<AgentResult view={v} />)
    expect(screen.getByTestId('agent-cols-omitted').textContent).toMatch(/6 more columns/)
  })
  it('a LEAD too long for the card ends on a whole sentence; the full text is one tap away', () => {
    const first = 'Screen: 1,234 stocks match (Criterion one at least 10 · Criterion two at least 20 · Criterion three below 30). '
    const line = `${first}${'Showing the first 10 by a ranked measure, highest first. '.repeat(3)}Latest completed session: a date. ${'A coverage note about the result. '.repeat(3)}`
    const v = presentOf({ text: line, table: tableOf(3) })
    expect(v.text.length).toBeLessThanOrEqual(352)
    expect(v.text).toMatch(/\.$/)
    expect(line.startsWith(v.text)).toBe(true)
    expect(v.details.text).toBe(line.trim())
  })
  it('a single sentence too long for the lead is cut at a WORD boundary with "…" (never mid-word); the full text under Details', () => {
    const words = Array.from({ length: 90 }, (_, i) => `word${i}`).join(' ')
    const v = presentOf({ text: words, table: tableOf(3) })
    expect(v.text.endsWith('…')).toBe(true)
    const kept = v.text.slice(0, -1)
    expect(words.startsWith(kept)).toBe(true)
    expect(words[kept.length]).toBe(' ')
    expect(v.details.text).toBe(words)
  })
  it('a field past its bound ends on a word with "…", and its full value is under Details ("In full")', () => {
    const title = `ABCD — ${Array.from({ length: 40 }, (_, i) => `part${i}`).join(' ')}`
    const v = presentOf({ text: 'x', present: { kind: 'metrics', title, items: [{ label: 'Alpha', value: '1.00' }, { label: 'Beta', value: '2.00' }] } })
    expect(v.title.endsWith('…')).toBe(true)
    expect(v.title.length).toBeLessThanOrEqual(120)
    expect(title[v.title.length - 1]).toBe(' ')
    expect(v.details.clipped).toEqual([title])
    render(<AgentResult view={v} />)
    expect(screen.getByTestId('agent-details-clipped').textContent).toContain(title)
  })
  it('a comparison tile cut by its ellipsis keeps its full label and note as a tooltip', () => {
    render(<AgentResult view={{ kind: 'comparison', items: [{ label: 'A rather long first label', value: '1.00', note: 'a long note under it' }, { label: 'B', value: '2.00' }] }} />)
    const dt = document.querySelector('dt')
    expect(dt.getAttribute('title')).toBe('A rather long first label')
    expect(document.querySelector('dd span').getAttribute('title')).toBe('a long note under it')
  })
})

// ⭐ REAL-UI CHECK 2026-12-05 (C:/w/PRESENT-VERIFY-2026-12-05): in prose, dates broke across lines ("Oct 23," / "2026")
// at 320 to 560px. A date, "n = 1,234" and a figure with its unit each hold together. AUDIT-1 ruling 2026-12-05 (option
// A) REPLACES the nowrap-span contract: the spaces INSIDE a kept phrase render as U+00A0 and nothing else changes, with
// no wrapping element (a span split the text node and broke getByText readers of answer lines). Copy gives plain spaces.
const NB = '\u00A0'
const SIX = 'From Feb 8, 2008 to Oct 23, 2026 (n = 1,234), a median of +1.11 pp; since Mar 2020 and 2026-11-24.'
// the input with ONLY the in-phrase spaces turned into U+00A0, written out by hand (not computed by the code under test)
const SIX_KEPT = `From Feb${NB}8,${NB}2008 to Oct${NB}23,${NB}2026 (n${NB}=${NB}1,234), a median of +1.11${NB}pp; since Mar${NB}2020 and 2026-11-24.`
const KEPT = ['Feb 8, 2008', 'Oct 23, 2026', 'n = 1,234', '+1.11 pp', 'Mar 2020']
// every U+00A0 in `out` must sit inside one of the kept phrases (located in the plain-space copy of the text)
const strayNbsp = (out, kept) => {
  const plain = out.replace(/\u00A0/g, ' ')
  const inside = new Set()
  for (const k of kept) for (let at = plain.indexOf(k); at >= 0; at = plain.indexOf(k, at + 1)) for (let i = at; i < at + k.length; i++) inside.add(i)
  return [...out].map((c, i) => (c === NB && !inside.has(i) ? i : -1)).filter(i => i >= 0)
}
describe('6 · prose: a date, a sample size or a figure with its unit never breaks across lines', () => {
  it('(a) renders the input with only the in-phrase spaces turned into U+00A0, character for character, in prose, lists and study lines', () => {
    render(<AgentResult view={{ kind: 'study', interpretation: [SIX], facts: [SIX], caveats: [SIX] }} />)
    for (const id of ['agent-study-interpretation', 'agent-study-facts', 'agent-study-caveats']) {
      const el = screen.getByTestId(id)
      expect(el.textContent).toBe(SIX_KEPT)
      expect(el.textContent.replace(/\u00A0/g, ' ')).toBe(SIX)        // the words are the input's, exactly
      expect(el.querySelectorAll('span')).toHaveLength(0)                // no wrapping element: one text node per line
      expect(screen.getAllByText(SIX).length).toBeGreaterThan(0)         // a getByText reader still finds the line
    }
  })
  it('(b) no U+00A0 anywhere outside a kept phrase, and every kept phrase holds one per inner space', () => {
    render(<AgentResult view={{ kind: 'study', interpretation: [SIX] }} />)
    const out = screen.getByTestId('agent-study-interpretation').textContent
    expect(strayNbsp(out, KEPT)).toEqual([])
    expect(out.split(NB)).toHaveLength(1 + KEPT.reduce((n, k) => n + k.split(' ').length - 1, 0))
    // the words between phrases keep their ordinary spaces
    for (const w of ['From ', ' to ', ' a median of ', ' since ', ' and ']) expect(out).toContain(w)
  })
  it('(c) an ISO date and other space-free text are untouched; text with no kept phrase renders exactly as given', () => {
    const iso = 'NVDA next reports on 2026-11-19, after the close.'
    render(<AgentResult view={{ kind: 'text', text: iso }} />)
    expect(screen.getByTestId('agent-result').textContent).toBe(iso)
    expect(screen.getByText(iso)).toBeTruthy()
  })
  it('plain prose answers get the same', () => {
    render(<AgentResult view={{ kind: 'text', text: 'Filed Apr 30, 2025.' }} />)
    expect(screen.getByTestId('agent-result').textContent).toBe(`Filed Apr${NB}30,${NB}2025.`)
    expect(document.querySelector('[class*="keep"]')).toBeNull()
  })
  it('the copy path: copying a selection of an answer gives plain spaces (text and HTML)', () => {
    render(<AgentResult view={{ kind: 'text', text: SIX }} />)
    const root = screen.getByTestId('agent-result')
    const range = document.createRange()
    range.selectNodeContents(root)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(range)
    const data = {}
    const clipboardData = { setData: (t, v) => { data[t] = v }, getData: (t) => data[t] }
    fireEvent.copy(root, { clipboardData })
    window.getSelection().removeAllRanges()
    expect(data['text/plain']).toBe(SIX)
    expect(data['text/plain']).not.toMatch(/\u00A0/)
    expect(data['text/html']).toContain('Oct 23, 2026')
    expect(data['text/html']).not.toMatch(/\u00A0|&nbsp;/)
  })
})

// ⭐ REAL-UI CHECK 2026-12-05 (C:/w/PRESENT-VERIFY-2026-12-05): at 320-380px a long pinned measure name took half the box,
// leaving one or two value columns before scrolling. A free-text FIRST column is clamped to two lines in a narrow panel,
// with an ellipsis and its full text as a tooltip; a figure is never clamped.
describe('7 · narrow panel: a long pinned first column is clamped, figures never', () => {
  const css = fs.readFileSync(path.join(__dirname, 'AgentResult.module.css'), 'utf8')
  it('a free-text first cell carries its full text as a title, inside a clamp span; other cells do not', () => {
    const table = { columns: [{ key: 'm', label: 'Measure' }, { key: 'n', label: 'N' }, { key: 'p', label: '% positive' }],
      rows: [{ m: 'Close: return over the next 10 sessions', n: '1,234', p: '62%' }, { m: 'All sessions, Jan 2, 2004 to Jan 2, 2026', n: '4,321', p: '51%' }] }
    render(<AgentResult view={{ kind: 'table', table }} />)
    const first = [...document.querySelectorAll('tbody td:first-child')]
    expect(first.map(td => td.getAttribute('title'))).toEqual(['Close: return over the next 10 sessions', 'All sessions, Jan 2, 2004 to Jan 2, 2026'])
    expect(first.every(td => td.querySelector('span[class*="clamp"]')?.textContent === td.getAttribute('title'))).toBe(true)
    expect([...document.querySelectorAll('tbody td:not(:first-child)')].some(td => td.hasAttribute('title') || td.querySelector('span[class*="clamp"]'))).toBe(false)
  })
  it('a short first column (a ticker) is not clamped', () => {
    const table = { columns: [{ key: 't', label: 'Symbol' }, { key: 'p', label: 'Price' }, { key: 'c', label: 'Chg' }], rows: [{ t: 'ABCD', p: '$1.23', c: '1.2%' }] }
    render(<AgentResult view={{ kind: 'table', table }} />)
    expect(document.querySelector('tbody td:first-child').querySelector('span[class*="clamp"]')).toBeNull()
  })
  it('the clamp applies only in a narrow panel (a transcript under 360px), two lines, never on a figure', () => {
    expect(css).toMatch(/@container agentlist \(min-width: 280px\) and \(max-width: 359px\) \{[^@]*\.scroll \.table td\.text:first-child \.clamp \{[^}]*-webkit-line-clamp: 2;[^}]*overflow: hidden/)
    expect(css).toMatch(/@container agentlist \(min-width: 280px\) and \(max-width: 359px\) \{[^@]*\.scroll \.table td\.text:first-child \{[^}]*max-width: \d+ch/)
    expect(css).not.toMatch(/\.num[^{]*\{[^}]*text-overflow/)
  })
  // AUDIT on #3988: card mode (a transcript under 280px) still wraps the table in .scroll, and the clamp rule (0,4,1)
  // beat the card rule ".many .table td { max-width: none }" (0,3,1), cutting each card's title line to 11ch. The clamp
  // block is bounded BELOW by the card breakpoint, so it can never apply in card mode
  it('the clamp can never apply in card mode (under a 280px transcript)', () => {
    const blocks = [...css.matchAll(/@container agentlist ([^{]+)\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)]
    const clamp = blocks.filter(m => /td\.text:first-child/.test(m[2]))
    expect(clamp).toHaveLength(1)
    expect(clamp[0][1].trim()).toBe('(min-width: 280px) and (max-width: 359px)')
    const card = blocks.find(m => /\.many \.table thead/.test(m[2]))
    expect(card[1].trim()).toBe('(max-width: 279px)')
  })
})
