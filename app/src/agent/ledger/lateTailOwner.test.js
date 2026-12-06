// AUDIT-1 gate (found by #4116's census flake): an owner (a useAgent) that unmounted mid-turn keeps its abandoned row; that
// turn's late tail (a receipt push, an `applied` record) lands on THAT row — never on a new row another owner opened meanwhile.
// The defect: rows are named by the trace turn id, the abandoned owner's slot pointed at its row BY ID, and a new row opened
// while that turn was still current (after the first row was dropped: a reset, clear()) took the SAME id — so the abandoned
// slot's id lookup found the NEW row. Now a slot holds its row by identity, and a turn id a slot still answers for is never
// reused for a new row.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { ledgerFor, ledgerCensus, _resetLedger } from './ledger'
import { _setLedgerTestMode } from './flag'
import { turnStart, turnEnd, _resetTurns, currentTurnId } from '../trace'

const rec = (kind) => ({ outcomeData: { kind }, telemetry: { path: 'model' } })
const L = (owner) => ledgerFor(null, owner)
const rowsBy = () => ledgerCensus().rows
const orphans = () => ledgerCensus().orphans

beforeEach(() => { _resetTurns(); _resetLedger(); _setLedgerTestMode('shadow') })
afterEach(() => { _setLedgerTestMode(null); _resetTurns() })

describe('a late tail is accounted on its own turn’s row, never on a new row', () => {
  it('unmount mid-turn, new row opens, the old tail lands → the old (abandoned) row; the new row never sees it', () => {
    const A = {}, B = {}
    turnStart('send')                                       // A's turn T (still the trace's current turn while its tail runs)
    L(A).open('send', 'add the 9 ema')
    L(A).onPush({ role: 'member' })
    const old = L(A).rowId()
    L(A).abandon()                                          // A unmounted mid-turn: closed refused/abandoned
    L(B).attach()
    L(B).open('send', 'is it above the 50?')                // B's new row, opened while T is still current
    const fresh = L(B).rowId()
    expect(fresh).not.toBe(old)                            // never the same id as a row a slot still answers for
    L(A).onPush({ role: 'receipt' })                        // A's tail lands now
    L(A).onRecord(rec('applied'))
    L(B).onPush({ role: 'agent' })
    L(B).close()
    turnEnd()
    const [r0, r1] = [rowsBy().find(r => r.id === old), rowsBy().find(r => r.id === fresh)]
    expect(r0.census.pushes.receipt).toBe(1)
    expect(r0.census.records.applied).toBe(1)
    expect(r0.census.late).toBe(2)
    expect(r0.steps.every(s => s.outcome?.outcome === 'refused' && s.outcome?.cause === 'abandoned')).toBe(true)   // as today
    expect(r1.census.pushes.receipt).toBeUndefined()
    expect(r1.census.records.applied).toBeUndefined()
    expect(r1.census.late).toBe(0)
    expect(orphans()).toBe(0)
  })

  it('the old row was DROPPED (a reset / clear) before the tail: the tail is explained (after-abandon), never on the new row', () => {
    const A = {}, B = {}
    turnStart('send')
    L(A).open('send', 'add the 9 ema')
    const old = L(A).rowId()
    L(A).abandon()
    L(A).clear()                                            // the kept rows are dropped (as a census reset or a new chat does)
    L(B).attach()
    L(B).open('send', 'is it above the 50?')
    const fresh = L(B).rowId()
    expect(fresh).not.toBe(old)
    const before = ledgerCensus().afterAbandon
    L(A).onPush({ role: 'receipt' })
    L(A).onRecord(rec('applied'))
    L(B).close()
    turnEnd()
    const r1 = rowsBy().find(r => r.id === fresh)
    expect(r1.census.pushes.receipt).toBeUndefined()
    expect(r1.census.records.applied).toBeUndefined()
    expect(ledgerCensus().afterAbandon).toBe(before + 2)    // explained, not an orphan
    expect(orphans()).toBe(0)
  })

  it('control: a normal same-row event lands on the open row, as before (and the row keeps the turn id)', () => {
    const A = {}
    turnStart('send')
    const tid = currentTurnId()
    L(A).open('send', 'add the 9 ema')
    const id = L(A).rowId()
    L(A).onPush({ role: 'receipt' })
    L(A).onRecord(rec('applied'))
    L(A).close()
    turnEnd()
    const r = rowsBy().find(x => x.id === id)
    expect(r.census.pushes.receipt).toBe(1)
    expect(r.census.records.applied).toBe(1)
    expect(r.census.late).toBe(0)
    expect(id).toBe(tid)
  })

  it('control: a closed row’s own async tail (the same turn, its owner idle) still lands on that row as late', () => {
    const A = {}
    turnStart('send')
    L(A).open('send', 'add the 9 ema')
    const id = L(A).rowId()
    L(A).close()
    L(A).onPush({ role: 'receipt' })                        // the tail of THIS request, same turn: its late event
    turnEnd()
    const r = rowsBy().find(x => x.id === id)
    expect(r.census.pushes.receipt).toBe(1)
    expect(r.census.late).toBe(1)
    expect(orphans()).toBe(0)
  })
})
