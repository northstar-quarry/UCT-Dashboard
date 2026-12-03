// Research S4-3 (DRAFT): `study.catalog` — UCT's research catalog for the model. It reads `catalog.describe` (NOT
// model-isolated: its data is the server door's value-free schema with each field's model level), so it is NOT localOnly:
// the model reads it to plan a study (study.run, ./study.js). Its own module: a module that reads an isolated kind may
// register only local-only capabilities (qa/modelIsolation.test.jsx), and this one reads none. Registered only from
// study.js's registerStudyCapabilities (the `study` flag and both kinds served).
import { registerCapability } from '../capabilities'
import { readData } from '../marketdata/client'
import { currentTurnId } from '../trace'

const MAX_CATALOG_TEXT = 6000
const NO_TURN = "I couldn't run that: this needs the Agent's turn, which wasn't available."

/** "What data can you study?" — the INDEX (no ids, no match asked): the member reads exactly the datasets the server's
 *  describe lists as available (UCT_AGENT_STUDY_DATASETS with their gates open), one per line, in its words. null for a
 *  detail request (ids / match: the schema JSON below) or a payload of any other shape. */
export function datasetIndex(data, params = {}) {
  if (params.ids || params.match || !Array.isArray(data?.datasets)) return null
  const rows = data.datasets.filter(d => d && typeof d.id === 'string' && d.available === true)
  if (!rows.length) return 'UCT studies have no dataset switched on right now.'
  return ['UCT can study these datasets:', ...rows.map(d => `• ${typeof d.title === 'string' && d.title ? d.title : d.id} (${d.id})`)].join('\n')
}

/** study.catalog: the door's describe projection, as compact JSON text (value-free: schema and model levels only). */
export async function answerCatalog(args) {
  const turnId = currentTurnId()
  if (!turnId) return NO_TURN
  const params = {
    ...(Array.isArray(args?.ids) ? { ids: args.ids.filter(x => typeof x === 'string').slice(0, 12) } : {}),
    ...(typeof args?.match === 'string' && args.match.trim() ? { match: args.match.trim().slice(0, 80) } : {}),
  }
  const env = await readData('catalog.describe', params, { purpose: 'answer', turnId })
  if (!env || env.status !== 'ok' || !env.data) return "UCT's research catalog isn't available right now."
  const index = datasetIndex(env.data, params)
  if (index) return { text: index }
  const text = JSON.stringify(env.data)
  return { text: `UCT research catalog: ${text.length > MAX_CATALOG_TEXT ? `${text.slice(0, MAX_CATALOG_TEXT)}…` : text}` }
}

/** Registers study.catalog; returns its unregister function. Only study.js calls it (after its own gate). */
export function registerStudyCatalog() {
  return registerCapability({
    name: 'study.catalog',            // a LITERAL: the capability census reads it
    surfaces: ['charts', 'terminal'],
    target: 'market', query: true,
    summary: "UCT's research catalog: the datasets and fields a study can read (fundamentals, prices, breadth, …), each with its model level. Read it before planning study.run.",
    hints: 'target = the stockData ref. ids = dataset ids to describe in full (null = the index); match = a word to look up (null = none). Returns the schema only, never a value.',
    args: {
      type: 'object',
      properties: { ids: { type: ['array', 'null'], items: { type: 'string' } }, match: { type: ['string', 'null'] } },
      required: ['ids', 'match'], additionalProperties: false,
    },
    answer: (_snap, args) => answerCatalog(args),
  })
}
