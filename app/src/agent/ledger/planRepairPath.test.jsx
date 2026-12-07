// Plan repair (12-06, DESIGN-PLAN-REPAIR-1206.md): a model plan the server sent back through its ONE repair round
// (usage.repaired === 'server') is marked on the request's ledger row as the path 'repair' — an attribute of the row, never a
// second step or a second outcome. A plan that was not repaired carries no such mark.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from '../builtins'
import { setupPanel, ONE } from '../testing/panelHarness'
import { ledgerCensus, _resetLedger } from './ledger.js'
import { _clearAccountingSide } from './accountingRun.js'
import { _setLedgerTestMode } from './flag.js'
import { PATH_TAGS } from './types.js'
import SCHEMA from './row.schema.json'

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
vi.mock('./flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
registerBuiltins()

let p
beforeEach(() => { p = setupPanel(); _resetLedger(); _clearAccountingSide(); _setLedgerTestMode('shadow') })
afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })

const OP = { action: 'chart.setType', target: 'c', args: { type: 'line' } }

describe('plan repair on the ledger row', () => {
  it('a server-repaired plan marks its row with the path "repair", once, beside "model"', async () => {
    const { say } = p.mount(...ONE())
    p.st.usage = { repaired: 'server', repair_cause: ['a3_unknown_target'] }
    p.st.envelopes.push(p.env('apply', [OP]))
    await say('make it a line chart please, the one I have open')
    const rows = ledgerCensus().rows
    expect(rows).toHaveLength(1)
    expect(rows[0].paths).toContain('model')
    expect(rows[0].paths.filter(x => x === 'repair')).toEqual(['repair'])
    expect(rows[0].steps.length).toBeGreaterThan(0)
  }, 60000)

  it('control: a plan that was not repaired (or a browser repair field) carries no repair mark', async () => {
    const { say } = p.mount(...ONE())
    p.st.usage = { repaired: 'browser' }
    p.st.envelopes.push(p.env('apply', [OP]))
    await say('make it a line chart please, the one I have open')
    expect(ledgerCensus().rows[0].paths).not.toContain('repair')
  }, 60000)

  it('the tag is one of the closed path tags, in the exported row schema too', () => {
    expect(PATH_TAGS).toContain('repair')
    expect(SCHEMA.$defs.path.enum).toEqual([...PATH_TAGS])
  })
})
