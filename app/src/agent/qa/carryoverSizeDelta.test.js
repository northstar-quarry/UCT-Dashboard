// CARRY-OVER: the request-size cost, MEASURED on the first-call ratchet's NL corpora (corpus, dev-nl1, heldout-v1, heldout-v2),
// both routers, production limit and budget, with and without carry-over (carryover.js). Ids and counts only, no request text.
//   • a multi-turn case: turn i carries what turn i-1 expected (the follow-up the carry is for);
//   • a single-turn case: it carries the PREVIOUS case's expected actions (an unrelated last turn: a subject change).
// The rail: carry-over never loses a first call's expected plan (IN with carry-over wherever IN without), and the request
// never exceeds the per-request limit. The measured deltas are printed (CARRY-DELTA lines) for the PR report.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { manifestFor, plannerV1Manifest, withOutsideBudget, MANIFEST_CONTRACT } from '../capabilities'
import { routeManifest, routingNames } from '../routing'
import { routeManifestV2 } from '../nlm1/routingV2'
import { correctTypos, lexiconFor } from '../nl/lexicon'
import { withCarryover, isNewSubject, routeWith } from '../carryover'
import { registerCatalog } from './capabilityRegression/testing/registry'

await registerCatalog()

const NL_DIR = path.join(__dirname, '..', '__fixtures__', 'nlIntent')
const NL_FILES = ['corpus.json', 'dev-nl1.json', 'heldout-v1.json', 'heldout-v2.json']
const LIMIT = MANIFEST_CONTRACT.limits.maxCapabilities

function rows() {
  const out = []
  let prevCase = []
  for (const f of NL_FILES) {
    const data = JSON.parse(fs.readFileSync(path.join(NL_DIR, f), 'utf8'))
    for (const c of data.cases) {
      const turns = Array.isArray(c.turns) ? c.turns : [c]
      let prevTurn = null
      turns.forEach((t, i) => {
        const e = t.expect || {}
        const plans = [e.ops, ...(e.alt || [])].filter(p => Array.isArray(p) && p.length).map(p => p.map(o => o.a))
        const text = t.text ?? t.say ?? t.message
        if (typeof text === 'string' && plans.length) {
          out.push({ id: `${f}:${c.id}${turns.length > 1 ? '#' + i : ''}`, text, plans, carried: i > 0 ? (prevTurn || []) : prevCase, followUp: i > 0 })
        }
        prevTurn = plans[0] || []
      })
      prevCase = prevTurn || prevCase
    }
  }
  return out
}

describe('carry-over request-size delta on the first-call corpora (measured, printed)', () => {
  it.each([['v1', routeManifest], ['v2', routeManifestV2]])('router %s: never loses an expected first call; within the limit; delta printed', (router, fn) => {
    const full = manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
    const names = routingNames(null)
    const lex = lexiconFor(null)
    const correct = (t) => (correctTypos(t, lex) || []).map(v => v.text)
    const opts = { enabled: true, recentActions: [], pendingActions: [], limit: LIMIT, budget: MANIFEST_CONTRACT.routingThreshold, names, correct }
    const bytes = (m) => JSON.stringify(m).length
    const acc = { n: 0, withCarry: 0, followUps: 0, newSubject: 0, tools: 0, bytes: 0, maxTools: 0, maxBytes: 0, lost: [], over: [], dropped: 0 }
    for (const r of rows()) {
      const base = fn(full, r.text, opts)
      const ns = isNewSubject(r.text, r.carried, { names, correct })
      const c = withCarryover(base, { available: full, carried: r.carried, newSubject: ns, limit: LIMIT, message: r.text })
      const has = (m) => { const s = new Set(m.map(x => x.name)); return r.plans.some(p => p.every(n => s.has(n))) }
      acc.n++
      if (r.followUp) acc.followUps++
      if (ns) acc.newSubject++
      if (c.carried.length) acc.withCarry++
      if (c.codes.length) acc.dropped++
      const dt = c.manifest.length - base.manifest.length, db = bytes(c.manifest) - bytes(base.manifest)
      acc.tools += dt; acc.bytes += db
      acc.maxTools = Math.max(acc.maxTools, dt); acc.maxBytes = Math.max(acc.maxBytes, db)
      if (has(base.manifest) && !has(c.manifest)) acc.lost.push(r.id)
      if (c.manifest.length > LIMIT) acc.over.push(r.id)
    }
    // eslint-disable-next-line no-console
    console.log(`CARRY-DELTA router=${router} requests=${acc.n} follow-ups=${acc.followUps} new-subject=${acc.newSubject} carried-any=${acc.withCarry} `
      + `drop-codes=${acc.dropped} tools(+mean=${(acc.tools / acc.n).toFixed(3)}, +max=${acc.maxTools}) bytes(+mean=${Math.round(acc.bytes / acc.n)}, +max=${acc.maxBytes})`)
    expect(acc.lost, 'expected first calls lost to carry-over').toEqual([])
    expect(acc.over).toEqual([])
  })
})

// ⛔ UCT_AGENT_CARRYOVER OFF (the default): useAgent's builder (carryover.routeWith) is master's composition
// `withOutsideBudget(router(...), outside, limit)` BYTE FOR BYTE on every corpus request, carried actions or not; on, it is
// not (the pin has teeth). The size-drop codes are recorded either way (always on).
describe('flag off (UCT_AGENT_CARRYOVER default): every request is master’s, byte for byte', () => {
  it.each([['v1', routeManifest], ['v2', routeManifestV2]])('router %s', (_r, router) => {
    const { pool, extras } = plannerV1Manifest(manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true }), { armed: false })
    const names = routingNames(null)
    const lex = lexiconFor(null)
    const correct = (t) => (correctTypos(t, lex) || []).map(v => v.text)
    const opts = { enabled: true, recentActions: [], pendingActions: [], limit: LIMIT, budget: MANIFEST_CONTRACT.routingThreshold, names, correct }
    const body = (r) => JSON.stringify({ capabilities: r.manifest, routing: r.routing })
    let differsOn = 0
    for (const r of rows()) {
      const master = withOutsideBudget(router(pool, r.text, opts), extras, LIMIT)
      const off = routeWith({ router, append: (x) => withOutsideBudget(x, extras, LIMIT), limit: LIMIT, on: false, carried: r.carried, available: pool })(pool, r.text, opts)
      expect(body(off), r.id).toBe(body(master))
      const on = routeWith({ router, append: (x) => withOutsideBudget(x, extras, LIMIT), limit: LIMIT, on: true, carried: r.carried, available: pool,
        newSubject: isNewSubject(r.text, r.carried, { names, correct }) })(pool, r.text, opts)
      if (body(on) !== body(master)) differsOn++
    }
    expect(differsOn, 'on, the carry does change some requests (else this pin proves nothing)').toBeGreaterThan(0)
  })
})
