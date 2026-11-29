// M1 PR1 — the entry points at the HOOK (AUDIT P1 / P2 / P5): what each property of the object useAgent returns gives back
// is pinned, with the ledger OFF and in SHADOW; a second request in the same tick is refused by the lock exactly as on master
// (no extra tick before the lock opens: P1) and, in shadow, is one busy row.
import { describe, it, expect, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import { setupPanel, ONE } from '../../testing/panelHarness'
import { makeBoard } from '../../__fixtures__/board'
import { registerBuiltins } from '../../builtins'
import useAgent from '../../useAgent'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger, registerVerifier } from '../ledger'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })
registerBuiltins()

function hook() {
  const p = setupPanel()
  const [widgets, syms] = ONE('QQQ')
  const board = makeBoard(widgets, syms)
  const h = { ...board.host, persist: async () => ({ ok: true }) }
  const { result } = renderHook(() => useAgent({ host: h }))
  return { p, result }
}
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0)) })

async function returns(mode) {
  _resetLedger(); _setLedgerTestMode(mode)
  const { result } = hook()
  const r = {}
  await act(async () => {
    r.undo = await result.current.undo('no-such-entry')
    r.approve = await result.current.approve()
    r.dismiss = result.current.dismiss()
    r.chooseTarget = await result.current.chooseTarget('c', 'Chart (QQQ)')
    r.choosePending = await result.current.chooseTarget('pending:continue', 'Yes')
    r.openChart = await result.current.openChart(null)
    r.prompt = result.current.prompt(null)
    r.openDoor = result.current.openDoor('x')
    r.canUndo = result.current.canUndo('x')
    r.send = await result.current.send('')
  })
  await settle()
  const t = (v) => (v === undefined ? 'undefined' : JSON.stringify(v))
  return { values: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, t(v)])), rows: ledgerCensus().rows }
}

describe('P2 / P5 — every entry point returns exactly what master returns, off and shadow', () => {
  it('pinned values; identical in both modes', async () => {
    const off = await returns('off')
    cleanup()
    const sh = await returns('shadow')
    const MASTER = { undo: 'undefined', approve: 'undefined', dismiss: 'undefined', chooseTarget: 'undefined', choosePending: 'undefined', openChart: 'undefined', prompt: 'false', openDoor: 'false', canUndo: 'false', send: 'undefined' }
    expect(off.values).toEqual(MASTER)
    expect(sh.values).toEqual(MASTER)
    expect(off.rows).toEqual([])
    // shadow: one row per member action (the empty send makes none; canUndo is a predicate)
    expect(sh.rows.map(r => r.entry)).toEqual(['undo', 'approve', 'dismiss', 'choice', 'choice', 'openChart', 'door', 'door'])
  }, 30000)
})

async function sameTick(mode, { verifier = null } = {}) {
  _resetLedger(); _setLedgerTestMode(mode)
  registerVerifier(verifier)
  const { p, result } = hook()
  let a, b, d
  await act(async () => {
    a = result.current.send('switch to weekly')
    b = result.current.send('switch to monthly')          // the same tick: the lock is held
    d = result.current.dismiss()                          // master's dismiss is not exclusive: a no-op while locked
    await a; await b
  })
  await settle()
  const members = result.current.items.filter(x => x.role === 'member').map(x => x.text)
  registerVerifier(null)
  return { b: await b, d, members, records: p.st.calls.filter(c => c[1] === '/api/agent/record').length, rows: ledgerCensus().rows }
}

describe('P1 — the lock: a second request in the same tick is refused exactly as on master', () => {
  it('off and shadow alike; shadow adds one busy row per dropped action', async () => {
    const off = await sameTick('off')
    cleanup()
    const sh = await sameTick('shadow')
    expect(off.b).toBeUndefined(); expect(sh.b).toBeUndefined()
    expect(off.d).toBeUndefined(); expect(sh.d).toBeUndefined()
    expect(sh.members).toEqual(off.members)
    expect(off.members).toEqual(['switch to weekly'])
    expect(sh.records).toBe(off.records)
    expect(sh.rows.map(r => r.entry).sort()).toEqual(['busy', 'busy', 'send'])
    expect(sh.rows.filter(r => r.entry === 'busy').every(r => r.steps[0].outcome.cause === 'busy')).toBe(true)
  }, 30000)
})

describe('P1 in shadow with a verifier that answers plainly (AUDIT rev 3): no tick, the lock behaves exactly as off', () => {
  it('a plain-array verifier is called, recorded, and the same-tick second send is refused as on master', async () => {
    const off = await sameTick('off')
    cleanup()
    let calls = 0
    const sh = await sameTick('shadow', { verifier: { verify: () => { calls += 1; return [] } } })
    expect(calls).toBeGreaterThan(0)
    expect(sh.b).toBeUndefined()
    expect(sh.members).toEqual(off.members)
    expect(sh.records).toBe(off.records)
    expect(sh.rows.map(r => r.entry).sort()).toEqual(['busy', 'busy', 'send'])
  }, 30000)
  it('a verifier is never called while off', async () => {
    let calls = 0
    await sameTick('off', { verifier: { verify: () => { calls += 1; return [] }, late: () => { calls += 1 } } })
    expect(calls).toBe(0)
  }, 30000)
})
