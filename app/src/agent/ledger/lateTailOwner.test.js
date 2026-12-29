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

describe('a turn id a slot still answers for is never reused (AUDIT-1: forced reuse condition)', () => {
  it('reset while an abandoned slot still holds the turn id: the new row gets a DIFFERENT id', () => {
    const A = {}, B = {}
    turnStart('send')
    const tid = currentTurnId()
    L(A).open('send', 'add the 9 ema')
    expect(L(A).rowId()).toBe(tid)                          // the row is named by the turn
    L(A).abandon()                                          // A's slot now answers for tid
    _resetLedger()                                          // the census reset: kept rows dropped, the abandoned slot kept
    _setLedgerTestMode('shadow')
    expect(ledgerCensus().rows.some(r => r.id === tid)).toBe(false)   // no HELD row has tid: only the slot does
    L(B).attach()
    L(B).open('send', 'is it above the 50?')
    expect(currentTurnId()).toBe(tid)                      // the reuse condition: the same turn is still current
    expect(L(B).rowId()).not.toBe(tid)
    L(B).close()                                            // (no row left open at the test's end: the census counts that)
    turnEnd()
  })

  it('a dropped CLOSED row’s own tail (same turn): the new row gets a DIFFERENT id; the tail is explained, never on the new row, never an orphan', () => {
    const A = {}, B = {}
    turnStart('send')
    const tid = currentTurnId()
    L(A).open('send', 'add the 9 ema')
    L(A).close()                                            // closed; A's slot still accepts this turn's async tail (tailOf)
    L(B).clear()                                            // the kept rows are dropped (another panel's clear): A's slot stays
    expect(ledgerCensus().rows.some(r => r.id === tid)).toBe(false)
    L(B).open('send', 'is it above the 50?')
    const bId = L(B).rowId()
    expect(bId).not.toBe(tid)
    const before = ledgerCensus().afterAbandon
    L(A).onPush({ role: 'receipt' })                        // A's own tail lands while B's row is open (AUDIT-1: emitted)
    L(A).onRecord(rec('applied'))
    L(B).close()
    turnEnd()
    const b = ledgerCensus().rows.find(r => r.id === bId)
    expect(b.census.pushes.receipt).toBeUndefined()        // NEVER on the new row
    expect(b.census.records.applied).toBeUndefined()
    expect(ledgerCensus().afterAbandon).toBe(before + 2)    // EXPLAINED (its row was dropped), never an orphan (AUDIT-2)
    expect(ledgerCensus().orphans).toBe(0)
  })

  it('another owner’s clear() drops a row that is still OPEN: a third owner’s new row never takes its id, and that row’s own events stay on it', () => {
    const A = {}, B = {}, C = {}
    turnStart('send')
    const tid = currentTurnId()
    L(A).open('send', 'add the 9 ema')                      // A's row, still open, named tid
    L(B).clear()                                            // B (another panel) clears: A's open row leaves the kept rows
    L(C).open('send', 'is it above the 50?')                // C opens while tid is current
    const cId = L(C).rowId()
    expect(cId).not.toBe(tid)                              // never a second row named tid
    L(A).abandon()                                          // A unmounts; its row (dropped from the kept rows) is not held
    L(A).onPush({ role: 'receipt' })                        // A's tail: explained (after-abandon), never C's row
    L(C).close()
    turnEnd()
    const c = ledgerCensus().rows.find(r => r.id === cId)
    expect(c.census.pushes.receipt).toBeUndefined()
    expect(c.census.late).toBe(0)
    expect(ledgerCensus().orphans).toBe(0)
  })
})
