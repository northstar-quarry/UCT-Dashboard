/**
 * Scanner "As of" → "Replay this day" (owner 12-03): from a past-day result, one press stops every linked chart at
 * the screened day's close (the workspace's replay cutoff), so the member can walk the list and see where each
 * stock was that day. The button reads "Replaying" (Selected tone) while that replay is on; Back to today ends it too.
 */
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { vi, describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest'

const tableProps = []
vi.mock('../../Watchlists', async () => {
  const { useChartsSym } = await import('../ChartsSymContext')
  return {
    default: function Table(p) {
      tableProps.push(p)
      const { setSym } = useChartsSym()
      return <div data-testid="table">{p.pickSubHeader}<button type="button" onClick={() => setSym('BBB')}>row BBB</button></div>
    },
  }
})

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

// `origin`: the day the workspace's replay STARTED at (ChartsWorkspace replayOrigin); `stepTo` (when given) is where the
// step bar has moved the charts since (the shown day), as the workspace reports it
function Host({ onToday, calls, initialCutoff = null, origin = undefined, stepTo = null }) {
  const [replayCutoff, setCutoff] = useState(initialCutoff)
  const [replayOrigin, setOrigin] = useState(origin)
  const value = useMemo(() => ({
    groupSyms: {}, setGroupSym: (c, s) => calls.push(['sym', c, s]), groupTfs: {}, replayCutoff: replayCutoff && stepTo ? stepTo : replayCutoff, replayOrigin,
    startReplayAt: (iso) => { calls.push(['start', iso]); setCutoff(iso); setOrigin(iso) },
    exitReplay: () => { calls.push(['exit']); setCutoff(null); setOrigin(null) },
  }), [replayCutoff, replayOrigin, stepTo, calls])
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

  // (owner 12-08) the scanner STAYS on its own day while the step bar moves the charts: the chip keys on the day the
  // replay STARTED at, so stepping never flips it to "Replay this day" (whose press would restart the replay) — it keeps
  // reading "Replaying", and a press (or Back to today) still ends the replay it started
  it('R4 the charts stepped to another day: the chip still reads Replaying and still ends that replay', async () => {
    const calls = []
    const onToday = vi.fn()
    render(<Host calls={calls} onToday={onToday} initialCutoff="2020-10-21" origin="2020-10-21" stepTo="2020-10-27" />)
    const on = await screen.findByRole('button', { name: 'Replaying' })
    expect(on.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(on)
    expect(calls).toEqual([['exit']])
    expect(await screen.findByRole('button', { name: 'Replay this day' })).toBeTruthy()
  })

  it('R5 CONTROL a replay STARTED at another day that stepped onto this one is not this chip’s', async () => {
    const calls = []
    const onToday = vi.fn()
    render(<Host calls={calls} onToday={onToday} initialCutoff="2019-03-01" origin="2019-03-01" stepTo="2020-10-21" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Replay this day' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Back to today' }))
    expect(calls).toEqual([])
  })

  // (owner 12-09) walking the list during a replay: every pick opens at the SCANNED day, so steps taken on one ticker
  // don't carry to the next, and after the scanner moves to another day the next pick replays from the new day
  it('R6 stepped Oct 21 -> Oct 27, then the next stock: the replay goes back to Oct 21', async () => {
    const calls = []
    render(<Host calls={calls} onToday={() => {}} initialCutoff="2020-10-21" origin="2020-10-21" stepTo="2020-10-27" />)
    await screen.findByRole('button', { name: 'Replaying' })
    fireEvent.click(screen.getByRole('button', { name: 'row BBB' }))
    expect(calls).toEqual([['sym', 'A', 'BBB'], ['start', '2020-10-21']])
  })

  it('R7 the scanner moved to a new day while an older replay is on: the next stock opens at the new day', async () => {
    const calls = []
    render(<Host calls={calls} onToday={() => {}} initialCutoff="2024-11-15" origin="2024-11-15" stepTo="2024-11-27" />)
    await screen.findByRole('button', { name: 'Replay this day' })
    fireEvent.click(screen.getByRole('button', { name: 'row BBB' }))
    expect(calls).toEqual([['sym', 'A', 'BBB'], ['start', '2020-10-21']])
  })

  it('R8 CONTROL no replay on: a pick only changes the ticker', async () => {
    const calls = []
    render(<Host calls={calls} onToday={() => {}} />)
    await screen.findByRole('button', { name: 'Replay this day' })
    fireEvent.click(screen.getByRole('button', { name: 'row BBB' }))
    expect(calls).toEqual([['sym', 'A', 'BBB']])
  })

  it('R9 CONTROL already at the scanned day, not stepped: no restart', async () => {
    const calls = []
    render(<Host calls={calls} onToday={() => {}} initialCutoff="2020-10-21" origin="2020-10-21" />)
    await screen.findByRole('button', { name: 'Replaying' })
    fireEvent.click(screen.getByRole('button', { name: 'row BBB' }))
    expect(calls).toEqual([['sym', 'A', 'BBB']])
  })
})
