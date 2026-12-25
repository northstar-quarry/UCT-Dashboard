// UCT Agent on a page of boards, as the product runs it: the page hands its host to the provider (AgentBridge.jsx), and what
// was asked goes through the planner and the runtime on that host. For the tests of the two pages.
import { act } from '@testing-library/react'
import { registerBuiltins } from '../../../../agent/builtins'
import { getTargetKind } from '../../../../agent/capabilities'
import { planOps } from '../../../../agent/executor'
import { commitPlan, undoEntry } from '../../../../agent/runtime'

registerBuiltins()
const T = 'screenerBoard'
export default function agentOnBoard({ allowed = true, open = true } = {}) {
  const agent = { host: null }
  /** the provider's value (AgentContext) */
  agent.app = { allowed, open, navigate: () => {}, registerPage: ({ host }) => { agent.host = host; return () => {} } }
  agent.reads = () => agent.host?.screenerBoard?.snapshot() || null
  /** [name, args] pairs, as one request: what the runtime answered, or { refused }. */
  agent.does = async (...ops) => {
    const targets = new Map(getTargetKind(T).list(agent.host).map(s => [s.ref, { kind: T, snap: s }]))
    const plan = planOps(targets, ops.map(([name, args]) => ({ action: `screener.${name}`, target: T, args })))
    if (!plan.ok) return { refused: plan.refusals[0].reason }
    let res
    await act(async () => { res = await commitPlan(agent.host, plan) })
    return res
  }
  agent.undoes = async res => { let r; await act(async () => { r = await undoEntry(agent.host, res.undo) }); return r }
  agent.adds = (widget, more) => agent.does(['addWidget', { widget, screen: null, follow: null, tab_of: null, ...more }])
  agent.changes = (widget, change, other = null) => agent.does(['changeWidget', { widget, change, other }])
  return agent
}
