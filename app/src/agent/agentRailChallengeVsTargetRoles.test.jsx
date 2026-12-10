// ORDER PIN (#4416 merge with target-roles; the AUDITs review this ordering). On v1's model path, in useAgent.js:
//   1. master's TARGET vs REFERENCE block   `if (targetRolesOn()) { … R1 refuse / R2-R3-D ask … return }`
//   2. this branch's R1 ticker challenge     `if (tgtTicker?.ask && … && (challengeKept || await challenge('ticker', …))) { /* confirmed */ } else`
//   3. the ticker rail's own ask             `if (tgtTicker?.ask) { … clarify-target-ticker … return }`
// A turn where target roles ASK and the ticker rail would CHALLENGE shows the target-roles question after ONE model turn: no
// challenge reroute, no ticker ask. (Swap 1 and 2 and the challenge spends the reroute first: two model turns.)
// The turn: FOUR (SPY QQQ NVDA TSLA); turn 1 "make the SPY chart weekly" (instant path: a receipt on SPY); turn 2 "I meant QQQ"
// with the plan QQQ weekly + SPY back to daily — the words name QQQ, the plan also writes SPY (another symbol, the previous turn's
// chart): the ticker rail asks and R1 challenges it. The envelope DECLARES SPY as the reference (option 3): target roles ask (D).
// The unnamed-target rail (which would challenge this plan FIRST — SPY is not named) is neutralised in this file only, so the
// ticker challenge is the one under test; every other rail is live.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

vi.mock('./deixis', async (orig) => ({ ...(await orig()), screenUnnamedTargets: () => null }))
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const { registerBuiltins } = await import('./builtins')
const { setupPanel, FOUR } = await import('./testing/panelHarness')
const agentClient = await import('./agentClient')
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const chOf = (b, sym) => b.context.charts.find(c => c.label.includes(`(${sym})`)).ref
const tfOps = (b, sym, tf) => [{ action: 'chart.setTimeframe', target: chOf(b, sym), args: { timeframe: tf } }]
const corr = (b) => [...tfOps(b, 'QQQ', 'W'), ...tfOps(b, 'SPY', 'D')]
const TICKER_FINDING = /names a ticker as the chart to change/

async function play({ roles, declare }) {
  agentClient._resetAgentConfig()
  if (roles) vi.spyOn(agentClient, 'serverTargetRoles').mockImplementation(() => true)
  vi.spyOn(agentClient, 'serverRailRepair').mockImplementation(() => true)
  const p = setupPanel()
  const { say } = p.mount(...FOUR())
  const t0 = p.turns()
  await say('make the SPY chart weekly')
  const before = p.turns()
  if (before !== t0) throw new Error('turn 1 was expected on the instant path (no model call)')
  const env2 = (b) => ({ ...p.env('apply', corr(b)), ...(declare ? { roles: { reference: chOf(b, 'SPY') } } : {}) })
  p.st.envelopes.push(env2)
  p.st.envelopes.push(env2)                                                             // (what a challenge reroute would consume)
  const out = await say('I meant QQQ')
  const repairs = p.st.calls.filter(c => c[1] === '/api/agent/turn').slice(before).map(c => c[2]?.repair?.errors || null)
  return { turns: p.turns() - before, repairs, out: String(out), said: [...screen.queryAllByTestId('agent-question').map(q => q.textContent), String(out)].join(' ') }
}

describe('ORDER: target roles (1) before the R1 ticker challenge (2) before the ticker ask (3)', () => {
  it('control (roles OFF): this turn IS taken by the R1 ticker challenge — a reroute carrying the ticker finding', async () => {
    const r = await play({ roles: false, declare: true })
    expect(r.turns).toBe(2)
    expect(String(r.repairs[1])).toMatch(TICKER_FINDING)
  }, 60000)
  it('roles ON + declared reference SPY: the target-roles question, ONE model turn (no challenge), no ticker ask, nothing ran', async () => {
    const r = await play({ roles: true, declare: true })
    expect(r.said).toContain('as the chart to follow')
    expect(r.turns).toBe(1)
    expect(r.repairs.every(x => x === null)).toBe(true)
    expect(r.said).not.toMatch(/Switched timeframe/)
  }, 60000)
})
