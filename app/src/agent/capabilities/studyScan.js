// ── S5: a study plan's ticker list as a typed SYMBOLS output (design §3.5) ─────────────────────────────────
//
// A study plan ("run my momentum scan, rank it, drop earnings this week, top four") runs on the server
// (`study.run`, model-isolated). Its `top` step is a tickerList; the envelope carries it for the MEMBER as
// `data.outputs[<step>] = { symbols, ref }`. This module turns that into the producer shape the existing
// `produces: SYMBOLS` / `{ from, top }` chain consumes (compose.resolveRefs), so charts and watchlists are fed
// by reference: the model never sees a ticker (L7) and the plan re-runs fresh at apply.
//
// ⛔ DARK. `registerStudyScan()` is NOT called by the app's capability bootstrap: wiring it in is an arming step
// (with the study kinds, AUDIT D7), and it is offered only while the server serves `study.run`.
import { registerCapability, SYMBOLS } from '../capabilities'
import { serverDataKinds } from '../agentClient'
import { readData } from '../marketdata/client'
import { currentTurnId } from '../trace'

export const STUDY_KIND = 'study.run'

/** The last tickerList step of a plan (the one a `from` chain means), or null. */
export function outputStepOf(plan) {
  const nodes = Array.isArray(plan?.nodes) ? plan.nodes : []
  for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i]?.op === 'top') return nodes[i].id
  return null
}

/**
 * A study.run envelope -> { symbols, count, summary } (the producer shape), or throws with the member-facing reason.
 * An ASKED step (several close screen names, or none) is the question, never a guess; a refused step is its sentence.
 */
export function symbolsFromStudy(env, step) {
  if (!env || (env.status !== 'ok' && env.status !== 'partial')) {
    throw new Error(String((env?.notes || [])[0] || 'the study could not answer').replace(/\.$/, ''))
  }
  const d = env.data || {}
  if (d.answer?.ask?.text) throw new Error(String(d.answer.ask.text).replace(/[.?]$/, ''))
  const node = (d.nodes || []).find(n => n.id === step)
  if (!node) throw new Error("that study has no ticker list")
  if (node.status !== 'ok') throw new Error(String(node.detail || 'that step did not finish').replace(/\.$/, ''))
  const out = d.outputs?.[step]
  const symbols = Array.isArray(out?.symbols) ? out.symbols.filter(s => typeof s === 'string' && s) : []
  const text = Array.isArray(d.answer?.text) ? d.answer.text.join(' ') : ''
  return { symbols, count: symbols.length, summary: text || `A study produced ${symbols.length} stocks` }
}

export function registerStudyScan() {
  return registerCapability({
    name: 'study.scan',
    target: 'agent', query: true, surfaces: ['*'],
    summary: "Run a study plan over a saved screen (find, rank, filter, exclude, top) and hand its stocks to a chart or watchlist step.",
    hints: 'plan = a study plan whose last ranked step is `top`. as: name its RESULT for a later op (e.g. addCharts symbols {from, top}).',
    args: { type: 'object', properties: { plan: { type: 'object' }, as: { type: ['string', 'null'] } }, required: ['plan', 'as'], additionalProperties: false },
    available: () => (serverDataKinds() || []).includes(STUDY_KIND),
    produces: SYMBOLS,
    describeProduce: () => 'Run the study on the server — fresh when you apply',
    validateProduce: ({ plan }) => (outputStepOf(plan) ? null : 'that study has no top step to take stocks from'),
    async produce({ plan }) {
      const turnId = currentTurnId()
      if (!turnId) throw new Error("this study needs the Agent's turn, which wasn't available")
      const env = await readData(STUDY_KIND, plan, { purpose: 'answer', turnId })
      return symbolsFromStudy(env, outputStepOf(plan))
    },
  })
}
