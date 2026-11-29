// M1 PR1 — a panel that UNMOUNTS (or a test that ends) mid-turn (AUDIT 11-29): the row is closed as abandoned — never left open —
// what the still-running turn says afterwards lands on that row as late events (never an orphan), and a NEW panel's request is a
// row of its own that the old turn can neither close nor attribute to. Deterministic: the model's answer is HELD until the
// panel is gone. Off: the same transcript and request bodies as master's code path (nothing of the ledger runs).
import { describe, it, expect, afterEach } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { setupPanel, ONE } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger, ledgerFor } from '../ledger'
import { schemaProblems } from '../validate'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0)) }

async function run(mode) {
  _resetLedger(); _setLedgerTestMode(mode)
  const p = setupPanel()
  const inner = globalThis.fetch
  let release = null
  let asked = 0
  const held = new Promise((r) => { release = r })
  globalThis.fetch = async (url, init) => {
    if (url === '/api/agent/turn') { asked += 1; await held; return inner(url, init) }
    return inner(url, init)
  }
  p.st.envelopes.push(p.env('answer', [], 'It shows QQQ.'))
  p.mount(...ONE('QQQ'))
  const box = screen.getByLabelText('Message UCT Agent')
  fireEvent.change(box, { target: { value: 'could you tell me something about this chart please' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await settle()
  const sentBefore = asked
  const mid = ledgerCensus()
  cleanup()                                              // the panel unmounts while its request waits on the model
  const after = ledgerCensus()
  release()                                              // the turn goes on without its panel
  await settle()
  const late = ledgerCensus()
  // a NEW panel, a new request: its own row, closed normally
  const { say } = p.mount(...ONE('SPY'))
  await say('switch to weekly')
  await p.idle()
  const fresh = ledgerCensus()
  return { sentBefore, mid, after, late, fresh, calls: p.st.calls.filter(c => c[0] === 'POST' && String(c[1]).startsWith('/api/agent/')).length }
}

describe('abandoned: never left open, never an orphan, never another panel\'s row', () => {
  it('shadow: the row is closed refused/abandoned at unmount; the late turn lands on it; the next panel has its own row', async () => {
    const off = await run('off')
    cleanup()
    const sh = await run('shadow')
    expect(off.fresh.rows).toEqual([])
    expect(sh.calls).toBe(off.calls)                     // the same requests as with the ledger off
    expect(sh.sentBefore).toBe(1)
    expect(sh.mid.open).toBe(true)                       // the request was running when the panel went
    expect(sh.after.open).toBe(false)                    // …and its row is closed the moment it went
    const [row] = sh.after.rows
    expect(row.closed).toBe(true)
    expect(row.steps.every(s => s.outcome)).toBe(true)
    expect(row.steps.some(s => s.outcome.cause === 'abandoned')).toBe(true)
    expect(sh.after.abandonedRows).toBe(1)
    expect(sh.late.orphans).toBe(0)
    expect(sh.fresh.orphans).toBe(0)
    expect(sh.fresh.rows).toHaveLength(2)                // the abandoned row + the new panel's
    const [a, b] = sh.fresh.rows
    expect(b.id).not.toBe(a.id)                          // never the old turn's id, even while trace still holds it
    expect(b.closed).toBe(true)
    expect(b.steps[0].outcome).toMatchObject({ outcome: 'done' })
    expect(sh.fresh.open).toBe(false)
    for (const r of sh.fresh.rows) expect(schemaProblems(r)).toEqual([])
  }, 60000)
})

describe('a system line at mount is a closed row of its own (entry notice), never an orphan', () => {
  it('the interrupted-change notice', async () => {
    for (const mode of ['off', 'shadow']) {
      _resetLedger(); _setLedgerTestMode(mode)
      const p = setupPanel()
      localStorage.setItem('uct.agent.inflight', JSON.stringify({ sig: 'x', lines: ['Switched timeframe to Weekly'], at: Date.now() }))
      p.mount(...ONE('QQQ'))
      await settle()
      expect(p.transcript()).toMatch(/interrupted before it finished/)
      const c = ledgerCensus()
      if (mode === 'off') expect(c.rows).toEqual([])
      else {
        expect(c.orphans).toBe(0)
        expect(c.rows).toHaveLength(1)
        expect(c.rows[0]).toMatchObject({ entry: 'notice', closed: true, steps: [{ outcome: { outcome: 'refused' } }] })
        expect(schemaProblems(c.rows[0])).toEqual([])
      }
      cleanup(); _setLedgerTestMode(null)
    }
  }, 30000)
})

// (follow-up, AUDIT) the census counts open rows AFTER the unmount (shadowSetup: the next beforeEach / afterAll). A panel that
// unmounted mid-turn is NOT counted (H27 closed its row); a row nothing ever closes IS — the positive control.
describe('open rows are counted after the unmount, and a real never-closed row is still caught', () => {
  it('unmounted mid-turn → not open; a row with no owner to close it → open (counted)', async () => {
    _resetLedger(); _setLedgerTestMode('shadow')
    const p = setupPanel()
    const inner = globalThis.fetch
    globalThis.fetch = async (url, init) => (url === '/api/agent/turn' ? new Promise(() => {}) : inner(url, init))   // never answers
    p.mount(...ONE('QQQ'))
    const box = screen.getByLabelText('Message UCT Agent')
    fireEvent.change(box, { target: { value: 'could you tell me something about this chart please' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await settle()
    expect(ledgerCensus().open).toBe(true)                // before the unmount: the turn is running
    cleanup()
    expect(ledgerCensus().open).toBe(false)               // after it: closed as abandoned — the census does not count it
    // the positive control: a row opened where no panel can close or abandon it (the default owner) stays open → counted
    ledgerFor(null).open('send', 'a request nothing closes')
    cleanup()
    expect(ledgerCensus().open).toBe(true)
  }, 30000)
})
