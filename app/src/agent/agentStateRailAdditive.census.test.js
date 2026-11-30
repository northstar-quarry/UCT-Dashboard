// ⛔ ADD-ONLY × A CLASS NOUN — THE CENSUS (AUDIT finding ii, owner 11-29: the indicator-styling wrong-write, across EVERY family).
// From the REGISTRY (never a hand list), the state-rail census's method: every registered capability planned by the REAL
// planner over the Charts state fixture; every plan whose effect OVERWRITES or REPLACES existing state is put to the rail with:
//   G1      a noun named in an ADDITIVE clause, then a pointer      "add a new RSI and change it"           (the wrong-write shape)
//   SAME    the noun and the change in the additive clause itself     "add a chart with a red RSI"
//   EXPL    additive words + the class named in the CHANGE clause    "add AAPL, and change the indicators"   (signed: allowed)
//   NONADD  no additive word, the class named                         "change the indicators"                  (allowed)
// × the instance PRE-EXISTING / CREATED BY THIS REQUEST (its effect id in `createdNow`: what this request's own commits made).
// Each row prints `ADDONLY-CENSUS {json}`; the contract below is the fix's (G1 on a pre-existing object never permitted; on
// the object this request created always; EXPL / NONADD unchanged). A control capability registered here, "tomorrow's", must
// be picked up by the census with no edit of this file.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { registerBuiltins } from './builtins'
import { stateFixture, drawingIds, SCAN } from './__fixtures__/stateBoard'
import { allCapabilityNames, getCapability, registerCapability } from './capabilities'
import { planOps, collectTargets } from './executor'
import { stateEffects, stateRailRefusal } from './stateRail'

vi.stubEnv('VITE_INDICATOR_TEMPLATES_ENABLED', '1')
registerBuiltins()
// the CONTROL: a capability added tomorrow that restyles an indicator (indicatorStyle.set's own contract under a new name)
const TOMORROW = 'zzTomorrow.restyle'
registerCapability({ ...getCapability('indicatorStyle.set'), name: TOMORROW })

const BY_NAME = () => ({
  widget: ['wl', 'sc', 'c1'], drawing: drawingIds(), tab: ['wt1', 'main', '1'], list: ['wl1', 'wl2'], layout: ['12', 'Swing', '11'],
  board: ['Swing board', 'Board 1'], template: ['Dark', 'Momentum'], instance: ['inst:rsi:1', 'ovl:0'], name: ['New one', 'Swing', 'Tech'],
  headline: ['ev1'], collection: ['Earnings'], note: ['new note'], text: ['Note'], color: ['red', null], value: [20, 'red', SCAN, 3],
  property: ['color', 'lineWidth'], symbol: ['SPY'], key: ['period', 'scan'], price: [105], level: [0.618], output: [null],
  point: [1], date: ['2026-01-05'], visible: [true], opacity: [null], width: [2, null], style: [null],
})
// an array of OBJECTS: ONE item built from the item schema itself (each property's first candidate)
const itemOf = (schema) => Object.fromEntries(Object.keys(schema?.properties || {}).map(k => [k, candidates(schema.properties[k], k)[0]]))
function candidates(prop, key = '') {
  const types = [].concat(prop?.type || [])
  if (Array.isArray(prop?.enum)) return [...prop.enum, ...(types.includes('null') && !prop.enum.includes(null) ? [null] : [])]
  const out = [...(BY_NAME()[key] || [])]
  if (types.includes('string')) out.push('red', 'Tech', 'inst:rsi:1', ...drawingIds())
  if (types.includes('integer') || types.includes('number')) out.push(1, 20, 105)
  if (types.includes('boolean')) out.push(true, false)
  if (types.includes('array')) out.push(prop.items?.type === 'object' ? [itemOf(prop.items)] : ['AAPL'], [])
  if (types.includes('object')) out.push({})
  if (types.includes('null')) out.push(null)
  return out.length ? [...new Set(out)] : [null]
}
function* argSets(cap) {
  const keys = Object.keys(cap.args?.properties || {})
  const lists = keys.map(k => candidates(cap.args.properties[k], k))
  const longest = Math.max(1, ...lists.map(l => l.length))
  for (let d = 0; d < longest; d++) for (let s = 0; s < 3; s++) yield Object.fromEntries(keys.map((k, i) => [k, lists[i][(d + s * i) % lists[i].length]]))
  // then the product, walked in order (capped): every argument meets every other's candidates
  const size = lists.reduce((n, l) => n * l.length, 1)
  const idx = keys.map(() => 0)
  for (let n = 0; n < Math.min(size, 1500); n++) {
    yield Object.fromEntries(keys.map((k, i) => [k, lists[i][idx[i]]]))
    for (let i = 0; i < keys.length && ++idx[i] >= lists[i].length; i++) idx[i] = 0
  }
}
const ENV = { mcGroups: [], boundDrawingIds: new Set(), boundAlerts: [], positionQuotes: { SPY: 105 } }

// a noun that names a NEW thing of the class (the added clause), and the class as said in a change clause
const ADDED = { indicator: 'RSI', drawing: 'trendline', drawingBoard: 'drawing board', watchlist: 'watchlist', widget: 'widget', layout: 'layout', template: 'template', newsLibrary: 'headline collection' }
const NOUN = { indicator: 'indicators', drawing: 'drawings', drawingBoard: 'drawing board', watchlist: 'watchlist', widget: 'widget', layout: 'layout', template: 'template', newsLibrary: 'saved headline' }
const WORDS = {
  G1: (st) => `add a new ${ADDED[st]} and change it`,
  SAME: (st) => `add a chart with a red ${ADDED[st]}`,
  EXPL: (st) => `add AAPL, and change the ${NOUN[st]}`,
  NONADD: (st) => `change the ${NOUN[st]}`,
}
const permitted = (plan, words, createdNow) => stateRailRefusal(plan, { words, createdNow }) == null

function census() {
  const rows = []
  for (const name of allCapabilityNames().sort()) {
    const cap = getCapability(name)
    if (cap.query) continue
    const { host } = stateFixture()
    let targets
    try { targets = collectTargets(host, [cap.target]) } catch { continue }
    for (const ref of [...targets.keys()].slice(0, 2)) {
      for (const args of argSets(cap)) {
        let plan
        try { plan = planOps(collectTargets(host, [cap.target]), [{ action: name, target: ref, args }], ENV, { surface: 'charts' }) } catch { continue }
        if (!plan?.ok) continue
        const eff = stateEffects(plan).filter(e => (e.type === 'overwrite' || e.type === 'replace') && e.via !== 'save')
        if (!eff.length || eff.length > 1) continue                         // one effect per row: its own verdicts
        const e = eff[0]
        const key = `${name}|${e.state}:${e.type}`
        if (rows.some(r => r.key === key)) continue
        const created = e.id ? new Set([e.id]) : null
        rows.push({
          key, name, state: e.state, type: e.type, hasId: !!e.id,
          G1_pre: permitted(plan, WORDS.G1(e.state), null),
          G1_created: created ? permitted(plan, WORDS.G1(e.state), created) : 'n/a (no id)',
          SAME_pre: permitted(plan, WORDS.SAME(e.state), null),
          EXPL_pre: permitted(plan, WORDS.EXPL(e.state), null),
          NONADD_pre: permitted(plan, WORDS.NONADD(e.state), null),
          plan,
        })
      }
    }
  }
  return rows
}

let rows = []
beforeAll(() => {
  globalThis.fetch = async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
  rows = census()
  for (const r of rows) console.log(`ADDONLY-CENSUS ${JSON.stringify({ ...r, plan: undefined })}`)   // eslint-disable-line no-console
}, 120000)

describe('add-only × a class noun: the census, from the registry', () => {
  it('finds every overwriting / replacing capability — including the control registered "tomorrow"', () => {
    expect(rows.length).toBeGreaterThan(5)
    expect(rows.map(r => r.name)).toContain(TOMORROW)
    expect(rows.find(r => r.name === TOMORROW)?.state).toBe('indicator')
  })
  it('G1 (a noun from an ADDITIVE clause, then a pointer) never licenses a change to a PRE-EXISTING object', () => {
    expect(rows.filter(r => r.G1_pre).map(r => r.key)).toEqual([])
  })
  it('nor does the noun INSIDE the additive clause ("add a chart with a red RSI")', () => {
    expect(rows.filter(r => r.SAME_pre).map(r => r.key)).toEqual([])
  })
  it('the object THIS request created may be changed (its exact id), whatever the words', () => {
    expect(rows.filter(r => r.hasId && r.G1_created !== true).map(r => r.key)).toEqual([])
  })
  it('unchanged: the change clause that names the class itself, with and without additive words', () => {
    expect(rows.filter(r => !r.EXPL_pre).map(r => r.key)).toEqual([])
    expect(rows.filter(r => !r.NONADD_pre).map(r => r.key)).toEqual([])
  })
})
