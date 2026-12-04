// The Options Flow widget parses and normalises an answer once (2026-12-02, zero-network item 6): optionsFlowParsed.js
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rowsOf, parsedOnce, forgetText, TEXT_KEEP, SYMBOL_COLS, SYMBOL_COLS_QUERY, fetchFlow, __resetOptionsFlowParsedForTests,
  PRINTS_LIMIT, printsRoute, printsUrl, printsToRows, fetchPrints } from './optionsFlowParsed'
import { parseCSV } from '../../optionsFlow/flowCompute'

beforeEach(() => { __resetOptionsFlowParsedForTests() })

describe('OP1 rowsOf: one normalise per answer object', () => {
  it('the same object: once, and the same rows array; a new object: once more', () => {
    const normalise = vi.fn((d) => d.rows.map((r) => ({ id: r })))
    const a = { kind: 'csv', rows: [1, 2] }
    const first = rowsOf(a, normalise)
    expect(rowsOf(a, normalise)).toBe(first)
    expect(rowsOf(a, normalise)).toBe(first)
    expect(normalise).toHaveBeenCalledTimes(1)
    const b = { kind: 'csv', rows: [1, 2] }                      // equal content, another object (a new answer)
    expect(rowsOf(b, normalise)).not.toBe(first)
    expect(normalise).toHaveBeenCalledTimes(2)
    expect(rowsOf(a, normalise)).toBe(first)                     // back on the first: still not normalised again
    expect(normalise).toHaveBeenCalledTimes(2)
  })
  it('each object answers its own rows; nothing and a non-object answer no rows', () => {
    const normalise = (d) => d.rows.map((r) => r.toUpperCase())
    const nvda = { rows: ['nvda'] }
    const amd = { rows: ['amd'] }
    expect(rowsOf(nvda, normalise)).toEqual(['NVDA'])
    expect(rowsOf(amd, normalise)).toEqual(['AMD'])
    expect(rowsOf(nvda, normalise)).toEqual(['NVDA'])
    expect(rowsOf(null, normalise)).toEqual([])
    expect(rowsOf(undefined, normalise)).toEqual([])
    expect(rowsOf({ rows: [] }, () => null)).toEqual([])
  })
})

describe('OP2 parsedOnce: an unchanged poll parses nothing', () => {
  const U = (s) => `/api/flow/ticker/${s}?source=stocks&days=1`
  it('the same text of the same URL: one parse, the same object; a changed text: parsed again', () => {
    const parse = vi.fn((t) => ({ kind: 'csv', rows: t.split('\n') }))
    const first = parsedOnce(U('NVDA'), 'h\n1', parse)
    expect(parsedOnce(U('NVDA'), 'h\n1', parse)).toBe(first)
    expect(parse).toHaveBeenCalledTimes(1)
    const next = parsedOnce(U('NVDA'), 'h\n1\n2', parse)
    expect(next).not.toBe(first)
    expect(next.rows).toEqual(['h', '1', '2'])
    expect(parse).toHaveBeenCalledTimes(2)
    expect(parsedOnce(U('NVDA'), 'h\n1', parse)).not.toBe(first)   // only the LAST text of a URL is kept
    expect(parse).toHaveBeenCalledTimes(3)
  })
  it('the same text under another URL is another symbol: parsed for itself, never shared', () => {
    const parse = vi.fn((t) => ({ rows: [t] }))
    const nvda = parsedOnce(U('NVDA'), 'same', parse)
    const amd = parsedOnce(U('AMD'), 'same', parse)
    expect(amd).not.toBe(nvda)
    expect(parse).toHaveBeenCalledTimes(2)
  })
  it('keeps the last text of TEXT_KEEP URLs, the least recently used out first', () => {
    const parse = vi.fn((t) => ({ t }))
    for (let i = 0; i < TEXT_KEEP; i++) parsedOnce(U(`S${i}`), 'x', parse)
    parsedOnce(U('S0'), 'x', parse)                               // used: now the most recent
    parsedOnce(U('NEW'), 'x', parse)                              // one past the cap: S1 goes
    const n = parse.mock.calls.length
    parsedOnce(U('S0'), 'x', parse)
    expect(parse).toHaveBeenCalledTimes(n)
    parsedOnce(U('S1'), 'x', parse)
    expect(parse).toHaveBeenCalledTimes(n + 1)
  })
})

describe('OP3 the widget goes through both', () => {
  it('OptionsFlowWidget.jsx normalises through rowsOf and parses through parsedOnce, and nowhere else', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(__dirname, 'OptionsFlowWidget.jsx'), 'utf8').replace(/\/\/.*$/gm, '')
    expect(src.includes('rowsOf(data, normaliseAnswer)')).toBe(true)
    expect(src.match(/parseCSV\(/g)?.length, 'parseCSV is called outside parsedOnce').toBe(1)
    expect(/parsedOnce\(url, text, \(t\) => \(\{ kind: 'csv', rows: parseCSV\(t\) \}\)\)/.test(src)).toBe(true)
    expect(src.match(/\.map\(normCsv\)/g)?.length).toBe(1)
    expect(src.match(/\.map\(normAlert\)/g)?.length).toBe(1)
  })
})

describe('OP4 the symbol-scope read asks only the columns its rows read', () => {
  it('every name is one of the server columns (api/flow_db.COLUMNS), none twice', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const py = fs.readFileSync(path.resolve(__dirname, '../../../../../api/flow_db.py'), 'utf8')
    const block = py.match(/^COLUMNS = \[([\s\S]*?)\]/m)
    expect(block, 'api/flow_db.py no longer declares COLUMNS = [...]').toBeTruthy()
    const server = [...block[1].matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1])
    expect(server.length).toBeGreaterThan(15)
    expect(SYMBOL_COLS.filter((c) => !server.includes(c)), 'a column the server would answer 400 for').toEqual([])
    expect(new Set(SYMBOL_COLS).size).toBe(SYMBOL_COLS.length)
    expect(SYMBOL_COLS.length).toBeLessThan(server.length)
    expect(SYMBOL_COLS_QUERY).toBe(`&cols=${SYMBOL_COLS.join(',')}`)
  })
  it('a projected answer parses to every field the widget rows read (normCsv)', () => {
    const line = { CreatedDate: '12/02/2026', CreatedTime: '10:31:05', Symbol: 'NVDA', Type: 'SWEEP', Side: 'A', CallPut: 'CALL',
      Strike: '150', Spot: '148.2', Premium: '1250000', ExpirationDate: '12/19/2026', Dte: '17', ER: 'F', Sector: 'Technology' }
    const text = `${SYMBOL_COLS.join(',')}\n${SYMBOL_COLS.map((c) => line[c]).join(',')}\n`
    const [row] = parseCSV(text)
    expect(row).toMatchObject({ ticker: 'NVDA', cp: 'CALL', side: 'A', premium: '1250000', date: '12/02/2026', time: '10:31:05',
      strike: '150', expiry: '12/19/2026', dte: '17', spot: '148.2', type: 'SWEEP', sector: 'Technology', er: 'F' })
    // the widget file reads no other field of a parsed row
    return import('node:fs').then((fs) => import('node:path').then((path) => {
      const src = fs.readFileSync(path.resolve(__dirname, 'OptionsFlowWidget.jsx'), 'utf8')
      const body = src.slice(src.indexOf('function normCsv('), src.indexOf('// Unified fetcher'))
      const read = [...new Set([...body.matchAll(/\br\.([a-z]+)\b/g)].map((m) => m[1]))].sort()
      expect(read).toEqual(['cp', 'date', 'dte', 'er', 'expiry', 'premium', 'sector', 'side', 'spot', 'strike', 'ticker', 'time', 'type'])
      expect(src.includes('?source=stocks&days=1${SYMBOL_COLS_QUERY}')).toBe(true)
    }))
  })
  it('a 400 to the projected read falls back to the full read; anything else is returned as it is', async () => {
    const U = '/api/flow/ticker/NVDA?source=stocks&days=1' + SYMBOL_COLS_QUERY
    const seen = []
    const refuse = async (u) => { seen.push(u); return u.includes('cols=') ? { status: 400, ok: false } : { status: 200, ok: true, full: true } }
    expect(await fetchFlow(U, refuse)).toMatchObject({ status: 200, full: true })
    expect(seen).toEqual([U, '/api/flow/ticker/NVDA?source=stocks&days=1'])
    // CONTROL (a page that was never refused): a 200 is one request; a 500 is not retried; a 400 to a URL without cols is not retried
    __resetOptionsFlowParsedForTests()
    const calls = []
    const ok = async (u) => { calls.push(u); return { status: 200, ok: true } }
    await fetchFlow(U, ok)
    expect(calls).toEqual([U])
    const down = vi.fn(async () => ({ status: 500, ok: false }))
    expect((await fetchFlow(U, down)).status).toBe(500)
    expect(down).toHaveBeenCalledTimes(1)
    const bad = vi.fn(async () => ({ status: 400, ok: false }))
    expect((await fetchFlow('/api/live/massive/recent?limit=120', bad)).status).toBe(400)
    expect(bad).toHaveBeenCalledTimes(1)
  })
})

describe('OP5 the short answer (the prints route)', () => {
  const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => body })
  it('the URL names the symbol, the order and every active filter, and never a range', () => {
    expect(printsUrl('nvda')).toBe(`/api/flow/ticker/NVDA/prints?source=stocks&limit=${PRINTS_LIMIT}&sort=recent`)
    expect(printsUrl('BRK.B', { lead: 'biggest', filters: { minPrem: 500000, cp: 'P', type: 'SWEEP', dir: 'BEAR' } }))
      .toBe(`/api/flow/ticker/BRK.B/prints?source=stocks&limit=${PRINTS_LIMIT}&sort=premium&min_premium=500000&cp=P&type=SWEEP&dir=BEAR`)
    expect(printsUrl('AMD', { lead: 'sentiment', filters: { minPrem: 0, cp: 'all', type: 'all', dir: 'all' } }))
      .toBe(`/api/flow/ticker/AMD/prints?source=stocks&limit=${PRINTS_LIMIT}&sort=recent`)
    expect(printsUrl('AMD', { filters: { cp: 'C' } })).not.toBe(printsUrl('NVDA', { filters: { cp: 'C' } }))
    expect(/days=/.test(printsUrl('AMD', { lead: 'biggest', filters: { minPrem: 1 } }))).toBe(false)
  })
  it('the route columns are the server ones, and its rows become the fields the widget rows read', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const py = fs.readFileSync(path.resolve(__dirname, '../../../../../api/flow_ticker_prints.py'), 'utf8')
    const block = py.match(/^PRINT_COLUMNS = \[([\s\S]*?)\]/m)
    expect(block, 'api/flow_ticker_prints.py no longer declares PRINT_COLUMNS').toBeTruthy()
    const columns = [...block[1].matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1])
    expect([...columns].sort()).toEqual([...SYMBOL_COLS].sort())
    const rows = printsToRows({ columns, rows: [columns.map((c) => `v-${c}`)] })
    expect(Object.keys(rows[0]).sort()).toEqual(['cp', 'date', 'dte', 'er', 'expiry', 'premium', 'sector', 'side', 'spot', 'strike', 'ticker', 'time', 'type'])
    expect(rows[0]).toMatchObject({ ticker: 'v-Symbol', cp: 'v-CallPut', premium: 'v-Premium', date: 'v-CreatedDate', expiry: 'v-ExpirationDate' })
    expect(printsToRows(null)).toEqual([])
    expect(printsToRows({ columns: ['Symbol', 'Unknown'], rows: [['NVDA', 'x']] })).toEqual([{ ticker: 'NVDA' }])
  })
  it('a JSON answer is the short answer and says the route exists', async () => {
    const body = { columns: ['Symbol', 'Premium'], rows: [['NVDA', '1200000']], totals: { bull: 5, bear: 7 } }
    const out = await fetchPrints(printsUrl('NVDA'), async () => json(body))
    expect(out).toEqual({ kind: 'prints', rows: [{ ticker: 'NVDA', premium: '1200000' }], totals: { bull: 5, bear: 7 } })
    expect(printsRoute.get()).toBe('yes')
    expect((await fetchPrints(printsUrl('NVDA'), async () => json({ columns: [], rows: [] }))).totals).toBeNull()
  })
  it('a server without the route answers null ONCE and tells the widget; a failure of the route itself throws', async () => {
    const told = vi.fn()
    printsRoute.subscribe(told)
    expect(printsRoute.get()).toBe('unknown')
    expect(await fetchPrints(printsUrl('NVDA'), async () => ({ ok: false, status: 404, headers: { get: () => 'application/json' } }))).toBeNull()
    expect(printsRoute.get()).toBe('no')
    expect(told).toHaveBeenCalledTimes(1)
    __resetOptionsFlowParsedForTests()
    // a 200 that is not JSON (a page shell answering an unknown path) is also "no route"
    expect(await fetchPrints(printsUrl('NVDA'), async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' } }))).toBeNull()
    expect(printsRoute.get()).toBe('no')
    __resetOptionsFlowParsedForTests()
    // CONTROL: the route exists and is failing (503 past its budget, 500): an error, and the route is not written off
    for (const status of [503, 500, 401]) {
      await expect(fetchPrints(printsUrl('NVDA'), async () => ({ ok: false, status, headers: { get: () => 'application/json' } }))).rejects.toThrow(`flow ${status}`)
      expect(printsRoute.get()).toBe('unknown')
    }
  })
  it('the widget reads the short answer unless the route said no, and takes the split from its totals', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(__dirname, 'OptionsFlowWidget.jsx'), 'utf8').replace(/\/\/.*$/gm, '')
    expect(src.includes("const viaPrints = scope === 'symbol' && !!symForScope && printsMode !== 'no'")).toBe(true)
    expect(src.includes('if (viaPrints) return null')).toBe(true)
    expect(src.includes('const { data, error, isLoading } = viaPrints ? short : full')).toBe(true)
    expect(src.includes("if (data?.kind === 'prints' && data.totals) { bull = data.totals.bull; bear = data.totals.bear }")).toBe(true)
  })
})

describe('OP6 review of #3734', () => {
  const U = (s) => `/api/flow/ticker/${s}?source=stocks&days=1`
  it('N1 at most two texts are kept, and a URL the widget left keeps none', async () => {
    expect(TEXT_KEEP).toBe(2)
    const parse = vi.fn((t) => ({ t }))
    const first = parsedOnce(U('NVDA'), 'x', parse)
    forgetText(U('AMD'))                                          // another URL: NVDA's text stays
    expect(parsedOnce(U('NVDA'), 'x', parse)).toBe(first)
    expect(parse).toHaveBeenCalledTimes(1)
    forgetText(U('NVDA'))                                         // the widget left NVDA
    expect(parsedOnce(U('NVDA'), 'x', parse)).not.toBe(first)
    expect(parse).toHaveBeenCalledTimes(2)
    forgetText(null)
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(__dirname, 'OptionsFlowWidget.jsx'), 'utf8')
    expect(src.includes('useEffect(() => () => { forgetText(swrKey) }, [swrKey])')).toBe(true)
  })
  it('N2 after one 400 to the column list, every later read is ONE request, without it', async () => {
    const P = U('NVDA') + SYMBOL_COLS_QUERY
    const seen = []
    const refuse = async (u) => { seen.push(u); return u.includes('cols=') ? { status: 400, ok: false } : { status: 200, ok: true } }
    await fetchFlow(P, refuse)
    expect(seen).toEqual([P, U('NVDA')])                          // the first poll: asked, refused, asked in full
    seen.length = 0
    await fetchFlow(P, refuse)
    await fetchFlow(U('AMD') + SYMBOL_COLS_QUERY, refuse)
    expect(seen).toEqual([U('NVDA'), U('AMD')])                   // later polls: one request each
    // CONTROL: a page that was never refused keeps asking for the columns
    __resetOptionsFlowParsedForTests()
    const calls = []
    await fetchFlow(P, async (u) => { calls.push(u); return { status: 200, ok: true } })
    await fetchFlow(P, async (u) => { calls.push(u); return { status: 200, ok: true } })
    expect(calls).toEqual([P, P])
  })
})
