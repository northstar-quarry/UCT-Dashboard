// M1 PR3 × PR1 rev 6 (rows owned per useAgent instance): two panels mounted on one board. A multi-step request typed in
// the FIRST panel is accounted on the first panel's row only — its block in the first panel, nothing in the second; the
// second panel's own request later gets its own row and block. (The PR3 helpers are handed the instance's owner.)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import process from 'node:process'
import { cleanup, render, fireEvent, waitFor, within } from '@testing-library/react'
import { registerBuiltins } from '../builtins'
import { setupPanel, ONE } from '../testing/panelHarness'
import { AuthContext } from '../../context/AuthContext'
import AgentPanel from '../AgentPanel'
import { ledgerCensus, _resetLedger } from './ledger.js'
import { _clearAccountingSide } from './accountingRun.js'
import { _setLedgerTestMode } from './flag.js'

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// S9: `on` is unreachable in the product (PR1's flag accepts off | shadow); lifted here through the flag's test seam only
vi.mock('./flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
registerBuiltins()

let p
beforeEach(() => { p = setupPanel(); _resetLedger(); _clearAccountingSide(); _setLedgerTestMode('on') })
afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })

const panelBlocks = (root) => within(root).queryAllByTestId('agent-accounting').map(n => n.textContent)
async function sayIn(root, text) {
  const idle = () => waitFor(() => { if (within(root).queryByTestId('agent-typing')) throw new Error('busy') }, { timeout: 10000 })
  await idle()
  const box = within(root).getByLabelText('Message UCT Agent')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await idle()
}

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('two panels mounted (PR1 rev 6 owners) (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
  it('a request in one panel is accounted on that panel only', async () => {
    const { h } = p.mount(...ONE())
    const first = document.body.firstElementChild
    const { container: second } = render(<AuthContext.Provider value={{ user: { id: 1, role: 'admin' } }}><AgentPanel host={h} onClose={() => {}} /></AuthContext.Provider>)
    expect(first).not.toBe(second)

    await sayIn(first, 'Put RSI under price and make it a little taller')
    expect(panelBlocks(first)).toEqual(['All 2 steps done.Done: “Put RSI under price”.Done: “make it a little taller”.'])
    expect(panelBlocks(second)).toEqual([])
    const afterFirst = ledgerCensus().rows
    expect(afterFirst).toHaveLength(1)
    expect(afterFirst[0].steps.map(s => s.outcome?.outcome)).toEqual(['done', 'done'])

    // the second panel's own request: its own row, its own block — the first panel's block is untouched
    await sayIn(second, 'add MACD in a separate pane and make it a little taller')
    expect(panelBlocks(first)).toHaveLength(1)
    expect(panelBlocks(second)).toHaveLength(1)
    expect(ledgerCensus().rows).toHaveLength(2)
    expect(ledgerCensus().orphans).toBe(0)
  }, 90000)
})
