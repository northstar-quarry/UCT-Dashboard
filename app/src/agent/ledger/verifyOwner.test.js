// M1 PR4 · "ledger: pass owner view to ext verifier callbacks" (carried for PR1, rev 6 per-instance rows): every registered
// ext callback gets the CALLER's view LAST (`self`). Two panels (two owners) with open rows: a callback's self.current() and
// self.assign() hit the CALLER's slot — also from a closure called later, outside any view (commitPlan's hooks) — and a
// callback that ignores the extra argument behaves as before.
import { it, expect, beforeEach, afterEach } from 'vitest'
import { _setLedgerTestMode } from './flag'
import { ledgerFor, ledgerCensus, _resetLedger, registerVerifier, registerAccounting } from './ledger'
import { VERIFIER } from './verify'

beforeEach(() => { _resetLedger(); _setLedgerTestMode('shadow') })
afterEach(() => { registerVerifier(VERIFIER); registerAccounting(null); _setLedgerTestMode(null); _resetLedger() })

const A = { name: 'panel A' }
const B = { name: 'panel B' }
const rowOf = (owner) => ledgerCensus().rows.find(r => r.id === ledgerFor(null, owner).rowId())

function twoPanels() {
  const la = ledgerFor(null, A)
  la.open('send', 'first and second')
  const ids = la.seed([{ kind: 'write', span: { start: 0, end: 5 }, spanSource: 'compound' }, { kind: 'write', span: { start: 10, end: 16 }, spanSource: 'compound' }])
  la.enter(ids[1])
  const lb = ledgerFor(null, B)
  lb.open('send', 'other')
  const bIds = lb.seed([{ kind: 'write', span: { start: 0, end: 5 }, spanSource: 'compound' }])
  lb.enter(bIds[0])
  return { la, lb, ids, bIds }
}

it('commitHooks(row, self): a kept closure reads and writes ITS panel\'s row, not the other panel\'s or the default owner\'s', () => {
  const { la, lb, ids, bIds } = twoPanels()
  let kept = null
  registerVerifier({ commitHooks: (row, self) => { kept = { row: row.id, self }; return undefined } })
  la.commitHooks()                                   // panel A commits
  expect(kept.row).toBe(la.rowId())
  // later, OUTSIDE any view (as commitPlan calls its hooks), panel B in the middle of its own step
  lb.enter(bIds[0])
  expect(kept.self.current()).toBe(ids[1])          // A's entered step — not B's, not the default owner's (null)
  expect(ledgerFor(null).current()).toBe(null)       // (what a default-owner lookup would have read)
  kept.self.assign(ids[0], 'verify-mismatch')
  la.close(); lb.close()
  const a = ledgerCensus().rows.find(r => r.entry === 'send' && r.steps.length === 2)
  const b = ledgerCensus().rows.find(r => r.entry === 'send' && r.steps.length === 1)
  expect(a.steps[0].outcome).toMatchObject({ outcome: 'refused', cause: 'verify-mismatch' })
  expect(b.steps[0].outcome?.cause).not.toBe('verify-mismatch')
})

it('verify(row, host, self) / late(row, event, self) / the accounting hooks: self is the caller\'s view', () => {
  const { la, lb, ids } = twoPanels()
  const seen = {}
  registerVerifier({ verify: (row, host, self) => { seen.verify = [row.id, self.current()]; return [] }, late: (row, event, self) => { seen.late = !!self; return null } })
  registerAccounting({ canRun: (row, step, self) => { seen.canRun = [row.id, self.current()]; return null }, accounting: (row, self) => { seen.accounting = [row.id, self.current()]; return null } })
  la.canRun(ids[1])
  la.accounting()
  expect(la.verify({})).toBe(null)
  expect(seen.canRun).toEqual([la.rowId(), ids[1]])
  expect(seen.accounting).toEqual([la.rowId(), ids[1]])
  expect(seen.verify).toEqual([la.rowId(), ids[1]])
  const aId = la.rowId()
  la.close(); lb.close()
  ledgerFor(null, A).late(aId, { kind: 'save-late', ok: true })
  expect(seen.late).toBe(true)
})

it('a callback that ignores the extra argument behaves as before (the PR4 verifier, one panel)', () => {
  const la = ledgerFor(null, A)
  la.open('send', 'x')
  registerVerifier({ commitHooks: (row) => ({ onLanded: () => {}, onPlan: () => {}, rowSeen: row.id }) })
  const h = la.commitHooks()
  expect(h.rowSeen).toBe(la.rowId())
  la.close()
  expect(rowOf(A)).toBe(undefined)                  // closed: no open row left for A
})
