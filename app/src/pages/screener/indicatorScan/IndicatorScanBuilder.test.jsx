import { StrictMode } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import IndicatorScanBuilder from './IndicatorScanBuilder'
import { parseSymbols } from './builderModel'
import { runConditions } from './indicatorScanApi'

const DEF = {
  inputs: [
    { key: 'length', label: 'Length', type: 'int', default: 14, min: 1, max: 200 },
    { key: 'mode', label: 'Mode', type: 'enum', default: 'fast', options: ['fast', 'slow'] },
  ],
  plots: [{ key: 'rsi', label: 'RSI' }, { key: 'sig', label: 'Signal' }],
}
const INDICATORS = [
  { defId: 'u_aaaaaaaaaaaa', name: 'My RSI', outputs: [{ key: 'rsi', label: 'RSI' }, { key: 'sig', label: 'Signal' }], definition: DEF },
  { defId: 'u_bbbbbbbbbbbb', name: 'Trend', outputs: [{ key: 'trend', label: 'Trend' }], definition: null },
]

const res = (status, json) => ({ ok: status < 300, status, json: async () => json })

/** A fake server: each POST /scans/run answers the next queued result; GET /run/{job} answers it `done`. */
function fakeServer({ results = [], runRefusal = null, jobRefusal = null, save = null } = {}) {
  const calls = []
  let n = 0
  const jobs = {}
  const fetcher = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, method: init.method || 'GET', body })
    if (url === '/api/user-definitions/scans/run' && init.method === 'POST') {
      if (runRefusal) return res(runRefusal.status, { detail: runRefusal.detail })
      const id = `isj_${n}`
      jobs[id] = results[n]
      n += 1
      return res(202, { job: id })
    }
    if (url.startsWith('/api/user-definitions/scans/run/')) {
      const id = url.split('/').pop()
      if (jobRefusal) return res(200, { job: id, state: 'refused', ...jobRefusal })
      return res(200, { job: id, state: 'done', universe: { source: 'symbols', label: null, requested: 3 }, result: jobs[id] })
    }
    if (url === '/api/user-definitions/scans' && init.method === 'POST') {
      return save ? res(save.status, save.body) : res(200, { scan: { scan_id: 'isc_1', ...body } })
    }
    return res(404, { detail: 'no route' })
  })
  return { fetcher, calls }
}
const api = (fetcher) => ({ fetcher, sleep: async () => {}, intervalMs: 0 })

function pickRsi() {
  fireEvent.change(screen.getByTestId('scan-indicator-select'), { target: { value: 'u_aaaaaaaaaaaa' } })
}

describe('IndicatorScanBuilder: states', () => {
  it('says it is loading, names an error with a retry, and explains the empty state', () => {
    const { rerender } = render(<IndicatorScanBuilder indicators={[]} status="loading" />)
    expect(screen.getByTestId('scan-builder-loading').textContent).toMatch(/Loading your indicators/)
    const onRetry = vi.fn()
    rerender(<IndicatorScanBuilder indicators={[]} status="error" error="The server answered 500." onRetry={onRetry} />)
    expect(screen.getByRole('alert').textContent).toMatch(/could not be loaded.*500/)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalled()
    rerender(<IndicatorScanBuilder indicators={[]} status="ready" />)
    expect(screen.getByTestId('scan-builder-empty').textContent).toMatch(/no saved indicators/)
  })
})

describe('IndicatorScanBuilder: the builder', () => {
  it('shows the indicator settings as typed controls (the chart settings generator)', () => {
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} />)
    pickRsi()
    const length = screen.getByLabelText('Length')
    expect(length.getAttribute('type')).toBe('number')
    expect(length.value).toBe('14')
    const mode = screen.getByLabelText('Mode')
    expect(mode.tagName).toBe('SELECT')
    fireEvent.change(length, { target: { value: '21' } })
    fireEvent.blur(length)
    expect(screen.getByText(/2\. Settings · 1 changed/)).toBeTruthy()
  })

  it('clamps a number setting to its declared range on commit', () => {
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} />)
    pickRsi()
    const length = screen.getByLabelText('Length')
    fireEvent.change(length, { target: { value: '999' } })
    fireEvent.keyDown(length, { key: 'Enter' })
    expect(screen.getByLabelText('Length').value).toBe('200')
  })

  it('edits conditions per output and offers AND / OR once there are two', () => {
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} />)
    pickRsi()
    expect(screen.getAllByTestId('scan-condition')).toHaveLength(1)
    expect(screen.queryByRole('radiogroup', { name: 'Combine the conditions' })).toBeNull()
    fireEvent.click(screen.getByTestId('scan-add-condition'))
    expect(screen.getAllByTestId('scan-condition')).toHaveLength(2)
    expect(screen.getByRole('radiogroup', { name: 'Combine the conditions' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Condition 2 rule'), { target: { value: 'cross' } })
    expect(screen.getByLabelText('Condition 2 other output')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Condition 2 rule'), { target: { value: 'state' } })
    expect(screen.getByLabelText('Condition 2 state')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove condition 2' }))
    expect(screen.getAllByTestId('scan-condition')).toHaveLength(1)
  })

  it('names what is missing instead of sending a run', async () => {
    const { fetcher } = fakeServer()
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} api={api(fetcher)} />)
    pickRsi()
    fireEvent.click(screen.getByTestId('scan-run'))
    expect((await screen.findAllByRole('alert'))[0].textContent).toMatch(/Enter a number/)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('parses typed symbols', () => {
    expect(parseSymbols(' nvda, aapl\nNVDA msft;')).toEqual(['NVDA', 'AAPL', 'MSFT'])
  })
})

describe('IndicatorScanBuilder: run flow and refusals', () => {
  it('runs one condition at my settings over the screener rows and shows hits, misses and named refusals', async () => {
    const { fetcher, calls } = fakeServer({ results: [{ results: {
      AAA: { state: 'hit', value: 72.5, t: '2026-12-11' },
      BBB: { state: 'miss', value: 40, t: '2026-12-11' },
      CCC: { state: 'refused', reason: 'data-late', why: 'the newest closed bar is 2026-12-09; 2026-12-11 is missing' },
      DDD: { state: 'refused', reason: 'not-reached', why: 'the run budget ended before DDD was reached' },
    } }] })
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA', 'BBB', 'CCC', 'DDD']} api={api(fetcher)} />)
    pickRsi()
    const length = screen.getByLabelText('Length')
    fireEvent.change(length, { target: { value: '21' } })
    fireEvent.blur(length)
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '70' } })
    fireEvent.click(screen.getByTestId('scan-run'))
    const results = await screen.findByTestId('scan-results')
    const run = calls.find((c) => c.method === 'POST')
    expect(run.body).toEqual({ def_id: 'u_aaaaaaaaaaaa', output: 'rsi', test: { kind: 'level', condition: 'above', threshold: 70 },
      symbols: ['AAA', 'BBB', 'CCC', 'DDD'], params: { length: 21 } })
    expect(within(results).getByTestId('scan-summary').textContent).toMatch(/1 hit · 1 miss · 2 refused · of 4 symbols/)
    expect(within(results).getByTestId('scan-hits').textContent).toMatch(/AAA\s*RSI 72\.50/)
    // refusals are shown by name, with the server's own sentence, never hidden
    const late = results.querySelector('[data-refusal="data-late"]')
    expect(late.textContent).toMatch(/Data is late/)
    expect(late.textContent).toMatch(/data-late/)
    expect(late.textContent).toMatch(/2026-12-09/)
    expect(late.textContent).toMatch(/CCC/)
    expect(results.querySelector('[data-refusal="not-reached"]').textContent).toMatch(/DDD/)
    // misses are counted and one press away
    expect(screen.queryByTestId('scan-misses')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Show the 1 misses/ }))
    expect(screen.getByTestId('scan-misses').textContent).toBe('BBB')
    await waitFor(() => expect(document.activeElement && document.activeElement.id).toBe('indicator-scan-results-h'))
  })

  // ⛔ (2026-12-29) THE DEV BUILD MOUNTS TWICE. The "still on screen" flag was only ever cleared, so under StrictMode
  // (main.jsx, every local build) it was false from the second mount on: the run was cancelled before its first poll
  // and the builder showed "Running…" for good. A run under a double mount reaches its results.
  it('⛔ a run under the dev build\'s double mount is polled and shown, not silently cancelled', async () => {
    const { fetcher, calls } = fakeServer({ results: [{ results: { AAA: { state: 'hit', value: 72.5, t: '2026-12-11' } } }] })
    render(<StrictMode><IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} api={api(fetcher)} /></StrictMode>)
    pickRsi()
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '70' } })
    fireEvent.click(screen.getByTestId('scan-run'))
    const results = await screen.findByTestId('scan-results')
    expect(within(results).getByTestId('scan-hits').textContent).toMatch(/AAA/)
    expect(calls.some((c) => c.method === 'GET' && c.url.startsWith('/api/user-definitions/scans/run/'))).toBe(true)
  })

  it('runs two conditions one after another and combines them with AND', async () => {
    const { fetcher, calls } = fakeServer({ results: [
      { results: { AAA: { state: 'hit', value: 75 }, BBB: { state: 'hit', value: 80 }, CCC: { state: 'hit', value: 90 } } },
      { results: { AAA: { state: 'hit', value: 1 }, BBB: { state: 'miss', value: 0 }, CCC: { state: 'refused', reason: 'no-value', why: 'no value on the newest bar' } } },
    ] })
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA', 'BBB', 'CCC']} api={api(fetcher)} />)
    pickRsi()
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '70' } })
    fireEvent.click(screen.getByTestId('scan-add-condition'))
    fireEvent.change(screen.getByLabelText('Condition 2 output'), { target: { value: 'sig' } })
    fireEvent.change(screen.getByLabelText('Condition 2 rule'), { target: { value: 'signal' } })
    fireEvent.click(screen.getByTestId('scan-run'))
    const results = await screen.findByTestId('scan-results')
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body.test)).toEqual([
      { kind: 'level', condition: 'above', threshold: 70 }, { kind: 'signal', policy: 'is_true' },
    ])
    expect(within(results).getByTestId('scan-summary').textContent).toMatch(/1 hit · 1 miss · 1 refused · of 3 symbols/)
    const noValue = results.querySelector('[data-refusal="no-value"]')
    expect(noValue.textContent).toMatch(/CCC/)
    expect(noValue.querySelector('li').getAttribute('title')).toMatch(/Condition 2: no value/)
    // each hit's values are named by their output: a number for a level, yes / no for a signal
    expect(within(results).getByTestId('scan-hit-values').textContent).toBe('RSI 75.00· Signal yes')
    // a two-condition scan saves with both conditions and its AND
    expect(screen.getByTestId('scan-save-joined').textContent).toMatch(/all 2 conditions, joined by AND/)
    fireEvent.click(screen.getByTestId('scan-save'))
    await screen.findByText(/runs every night at 03:10 ET/)
    const saved = calls.find((c) => c.url === '/api/user-definitions/scans')
    expect(saved.body).toEqual({ def_id: 'u_aaaaaaaaaaaa', op: 'and', conditions: [
      { output: 'rsi', test: { kind: 'level', condition: 'above', threshold: 70 } },
      { output: 'sig', test: { kind: 'signal', policy: 'is_true' } }] })
  })

  it('OR: a hit on either condition is a hit', async () => {
    const { fetcher } = fakeServer({ results: [
      { results: { AAA: { state: 'miss' }, BBB: { state: 'miss' } } },
      { results: { AAA: { state: 'hit', value: 1 }, BBB: { state: 'miss' } } },
    ] })
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA', 'BBB']} api={api(fetcher)} />)
    pickRsi()
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '70' } })
    fireEvent.click(screen.getByTestId('scan-add-condition'))
    fireEvent.change(screen.getByLabelText('Condition 2 value'), { target: { value: '10' } })
    fireEvent.click(screen.getByLabelText('Any condition (OR)'))
    fireEvent.click(screen.getByTestId('scan-run'))
    const results = await screen.findByTestId('scan-results')
    expect(within(results).getByTestId('scan-summary').textContent).toMatch(/1 hit · 1 miss · 0 refused/)
    // the same output read twice is named once
    expect(within(results).getByTestId('scan-hit-values').textContent).toBe('RSI 1.00')
  })

  it('opens a saved several-condition scan with its conditions and its OR', () => {
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} initial={{
      def_id: 'u_aaaaaaaaaaaa', output: 'rsi', test: { kind: 'level', condition: 'above', threshold: 70 }, params: {},
      op: 'or', conditions: [{ output: 'rsi', test: { kind: 'level', condition: 'above', threshold: 70 } },
        { output: 'sig', test: { kind: 'signal', policy: 'becomes_true' } }] }} />)
    expect(screen.getAllByTestId('scan-condition')).toHaveLength(2)
    expect(screen.getByLabelText('Condition 2 test').value).toBe('becomes_true')
    expect(screen.getByLabelText('Any condition (OR)').checked).toBe(true)
  })

  it('shows a whole-run refusal by its gate and the server sentence', async () => {
    const { fetcher } = fakeServer({ runRefusal: { status: 400, detail: { gate: 'condition',
      why: "'sig' is a yes/no (1 or 0 on every bar), so above 70 can never be true." } } })
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} api={api(fetcher)} />)
    pickRsi()
    fireEvent.change(screen.getByLabelText('Condition 1 output'), { target: { value: 'sig' } })
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '70' } })
    fireEvent.click(screen.getByTestId('scan-run'))
    const box = await screen.findByTestId('scan-run-refused')
    expect(box.textContent).toMatch(/The rule cannot be asked of this output/)
    expect(box.textContent).toMatch(/condition/)
    expect(box.textContent).toMatch(/can never be true/)
    expect(screen.queryByTestId('scan-results')).toBeNull()
  })

  it('names a job the server refused after it started (busy, or the engine)', async () => {
    const { fetcher } = fakeServer({ jobRefusal: { gate: 'not-computable', detail: "today's engine withholds this version" } })
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} api={api(fetcher)} />)
    pickRsi()
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '1' } })
    fireEvent.click(screen.getByTestId('scan-run'))
    const box = await screen.findByTestId('scan-run-refused')
    expect(box.textContent).toMatch(/cannot run on the server/)
    expect(box.textContent).toMatch(/withholds this version/)
  })

  it('runs over one of my lists by its id', async () => {
    const { fetcher, calls } = fakeServer({ results: [{ results: { AAA: { state: 'hit', value: 1 } } }] })
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={[]}
      lists={[{ value: 'wl:7', label: 'Leaders' }]} api={api(fetcher)} />)
    pickRsi()
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '1' } })
    fireEvent.click(screen.getByTestId('scan-run'))
    await screen.findByTestId('scan-results')
    expect(calls[0].body.list_id).toBe('wl:7')
    expect(calls[0].body.symbols).toBeUndefined()
  })
})

describe('IndicatorScanBuilder: save and columns', () => {
  it('saves one condition at my settings and offers the saved list', async () => {
    const { fetcher, calls } = fakeServer()
    const onSaved = vi.fn()
    const onShowSaved = vi.fn()
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} api={api(fetcher)}
      onSaved={onSaved} onShowSaved={onShowSaved} />)
    pickRsi()
    fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'slow' } })
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '30' } })
    fireEvent.change(screen.getByLabelText('Condition 1 test'), { target: { value: 'cross_below' } })
    fireEvent.change(screen.getByLabelText('Name (optional)'), { target: { value: 'Oversold' } })
    fireEvent.click(screen.getByTestId('scan-save'))
    await screen.findByText(/runs every night at 03:10 ET/)
    expect(calls[0]).toMatchObject({ url: '/api/user-definitions/scans', method: 'POST', body: {
      def_id: 'u_aaaaaaaaaaaa', output: 'rsi', test: { kind: 'level', condition: 'cross_below', threshold: 30 },
      params: { mode: 'slow' }, name: 'Oversold' } })
    expect(onSaved).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'See saved scans' }))
    expect(onShowSaved).toHaveBeenCalled()
  })

  it('shows a save refusal by name (too many saved scans)', async () => {
    const { fetcher } = fakeServer({ save: { status: 400, body: { detail: { gate: 'too-many',
      why: 'at most 10 indicator scans are kept per member; delete one to save another' } } } })
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} api={api(fetcher)} />)
    pickRsi()
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '30' } })
    fireEvent.click(screen.getByTestId('scan-save'))
    const box = await screen.findByTestId('scan-save-refused')
    expect(box.textContent).toMatch(/Too many saved scans/)
    expect(box.textContent).toMatch(/at most 10/)
  })

  it('adds a value column and a yes/no column at my settings', () => {
    const onAddColumn = vi.fn(() => ({ ok: true }))
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']} onAddColumn={onAddColumn} />)
    pickRsi()
    const length = screen.getByLabelText('Length')
    fireEvent.change(length, { target: { value: '9' } })
    fireEvent.blur(length)
    fireEvent.click(screen.getByTestId('scan-add-value-column'))
    expect(onAddColumn).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'value', defId: 'u_aaaaaaaaaaaa', output: 'rsi', params: { length: 9 } }))
    expect(screen.getByText('Added to the screener columns.')).toBeTruthy()
    // a condition column needs a complete rule
    expect(screen.getByTestId('scan-add-condition-column').disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: '70' } })
    fireEvent.click(screen.getByTestId('scan-add-condition-column'))
    expect(onAddColumn).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'condition', output: 'rsi',
      test: { kind: 'level', condition: 'above', threshold: 70 }, params: { length: 9 } }))
  })

  it('names a column the table has no room for', () => {
    render(<IndicatorScanBuilder indicators={INDICATORS} status="ready" resultSymbols={['AAA']}
      onAddColumn={() => ({ ok: false, why: 'At most 8 indicator columns.' })} />)
    pickRsi()
    fireEvent.click(screen.getByTestId('scan-add-value-column'))
    expect(screen.getByText('At most 8 indicator columns.')).toBeTruthy()
  })
})

describe('runConditions', () => {
  it('reports a run that never finishes as timed out, by name', async () => {
    let t = 0
    const fetcher = vi.fn(async (url, init = {}) => (init.method === 'POST'
      ? res(202, { job: 'isj_x' }) : res(200, { job: 'isj_x', state: 'running' })))
    const got = await runConditions([{ defId: 'u', output: 'o', test: { kind: 'signal', policy: 'is_true' } }],
      { kind: 'symbols', symbols: ['A'] }, { fetcher, sleep: async () => { t += 1000 }, now: () => t, timeoutMs: 3000 })
    expect(got).toMatchObject({ ok: false, index: 0, gate: 'timeout' })
  })

  it('names an unreachable server', async () => {
    const got = await runConditions([{ defId: 'u', output: 'o', test: {} }], { kind: 'symbols', symbols: ['A'] },
      { fetcher: async () => { throw new TypeError('fetch failed') } })
    expect(got).toMatchObject({ ok: false, gate: 'network' })
    expect(got.why).toMatch(/could not be reached/)
  })
})
