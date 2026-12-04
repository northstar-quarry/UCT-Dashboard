/**
 * Scanner "As of" → "Replay this day" (owner 12-03): from a past-day result, one press stops every linked chart at
 * the screened day's close (the workspace's replay cutoff), so the member can walk the list and see where each
 * stock was that day. The button reads "Replaying" (Selected tone) while that replay is on; Back to today ends it too.
 */
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { vi, describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest'

const tableProps = []
vi.mock('../../Watchlists', () => ({
  default: (p) => { tableProps.push(p); return <div data-testid="table">{p.pickSubHeader}</div> },
}))

import HistoryScanResults from './HistoryScanResults'
import { WorkspaceContext } from '../WorkspaceContext'

const SPEC = { filters: [{ key: 'adr_pct', op: 'gte', min: 4 }] }
const realFetch = globalThis.fetch
beforeAll(() => {
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ job: 'j1', state: 'done', result: {
    requested: '2020-10-21', session: '2020-10-21', universe: 2911, total: 1, entry: '2020-10-22', entry_rule: 'next_session_close',
    rows: [{ ticker: 'AAA', price: 10 }],
  } }) }))
})
afterAll(() => { globalThis.fetch = realFetch })
afterEach(() => { cleanup(); tableProps.length = 0 })

function Host({ onToday, calls, initialCutoff = null }) {
  const [replayCutoff, setCutoff] = useState(initialCutoff)
  const value = useMemo(() => ({
    groupSyms: {}, setGroupSym: () => {}, groupTfs: {}, replayCutoff,
    startReplayAt: (iso) => { calls.push(['start', iso]); setCutoff(iso) },
    exitReplay: () => { calls.push(['exit']); setCutoff(null) },
  }), [replayCutoff, calls])
  return (
    <WorkspaceContext.Provider value={value}>
      <HistoryScanResults scanKey="s" scanName="Scan" spec={SPEC} date="2020-10-21" metaByKey={{}} color="A" onToday={onToday} />
    </WorkspaceContext.Provider>
  )
}

describe('Replay this day', () => {
  it('R1 sets the linked charts\u2019 replay cutoff to the screened day, then exits it', async () => {
    const calls = []
    render(<Host calls={calls} onToday={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Replay this day' }))
    expect(calls).toEqual([['start', '2020-10-21']])
    const on = await screen.findByRole('button', { name: 'Replaying' })
    expect(on.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(on)
    expect(calls.at(-1)).toEqual(['exit'])
    expect(await screen.findByRole('button', { name: 'Replay this day' })).toBeTruthy()
  })

  it('R2 Back to today ends a replay this banner started', async () => {
    const calls = []
    const onToday = vi.fn()
    render(<Host calls={calls} onToday={onToday} initialCutoff="2020-10-21" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Back to today' }))
    expect(calls).toEqual([['exit']])
    expect(onToday).toHaveBeenCalledTimes(1)
  })

  it('R3 CONTROL a replay on another day is left alone by Back to today', async () => {
    const calls = []
    const onToday = vi.fn()
    render(<Host calls={calls} onToday={onToday} initialCutoff="2019-03-01" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Replay this day' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Back to today' }))
    expect(calls).toEqual([])
    expect(onToday).toHaveBeenCalledTimes(1)
  })
})
