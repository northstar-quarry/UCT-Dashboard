// M1 PR4 × rev 6: an ABANDONED row (its panel unmounted mid-turn) is never verified — it is closed at unmount, so the late
// turn's own verify() finds no open row of its owner and re-reads nothing — and a NOTICE row (the mount-time interrupted-
// change line: no member action, no step claimed done) has nothing to verify.
import { it, expect, afterEach } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { setupPanel } from '../testing/panelHarness'
import { _setLedgerTestMode } from './flag'
import { ledgerCensus, _resetLedger } from './ledger'
import { _lastVerify, _resetVerify, _verifyBuffers } from './verify'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger(); _resetVerify() })

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0)) }
const chart = (id) => ({ id, type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N', opts: {} })
const withLayout = () => { const w = [chart('c')]; return [w, { 'N:c': 'SPY' }, { layouts: { entries: [{ id: 1, name: 'Main', kind: 'yours', scope: 'user' }], active: 1, boards: { 1: w } } }] }

it('an abandoned row (the panel unmounted while its save was out) is not verified, and the late turn verifies nothing', async () => {
  _resetLedger(); _resetVerify(); _setLedgerTestMode('shadow')
  const p = setupPanel()
  let answer = null
  p.st.persist = () => new Promise((r) => { answer = r })            // the save is held open
  const m = p.mount(...withLayout())
  const box = screen.getByLabelText('Message UCT Agent')
  fireEvent.change(box, { target: { value: 'make this weekly' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await settle()
  expect(answer, 'the change committed and its save is out').toBeTypeOf('function')
  expect(m.board.state.widgets[0].opts.tf).toBe('W')
  expect(ledgerCensus().open).toBe(true)
  cleanup()                                                          // the panel goes mid-turn
  const row = ledgerCensus().rows.at(-1)
  expect(row.closed).toBe(true)
  answer({ ok: true })                                               // the turn finishes without its panel
  await settle()
  const after = ledgerCensus().rows.find(r => r.id === row.id)
  expect(after.steps.every(s => !s.verify), 'no step of the abandoned row carries a verification').toBe(true)
  expect(_lastVerify()?.row ?? null).not.toBe(row.id)                // never re-read for that row
  expect(_lastVerify()).toBe(null)
  expect(ledgerCensus().orphans).toBe(0)
  expect(_verifyBuffers().size).toBeLessThanOrEqual(8)               // its landings are bounded, never re-read
}, 30000)

it('a notice row (the mount-time interrupted-change line) has nothing to verify', async () => {
  _resetLedger(); _resetVerify(); _setLedgerTestMode('shadow')
  const p = setupPanel()
  localStorage.setItem('uct.agent.inflight', JSON.stringify({ sig: 'x', lines: ['Switched timeframe to Weekly'], at: Date.now() }))
  p.mount(...withLayout())
  await settle()
  const notice = ledgerCensus().rows.filter(r => r.entry === 'notice')
  expect(notice.length).toBe(1)
  expect(notice[0].steps.some(s => s.outcome?.outcome === 'done' && s.outcome.cause === 'applied')).toBe(false)
  expect(notice[0].steps.every(s => !s.verify)).toBe(true)
  expect(_lastVerify()).toBe(null)                                   // verify never ran for it
}, 30000)
