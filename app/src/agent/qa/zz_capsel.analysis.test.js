// CAPABILITY-SELECTION INVESTIGATION (2026-12-07), offline and free. NOT FOR COMMIT.
// It routes every labelled request exactly as the first-call ratchet does (charts ctx, production limit and budget,
// lexicon typo readings, the registered catalog) through v1 and v2, then writes a per-request JSON for analysis.
// It never reads sealed-v3.json.
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'vitest'   // runs only when CAPSEL_OUT is set (an analysis, not a gate)
import { manifestFor, MANIFEST_CONTRACT, plannerV1Manifest, withOutsideBudget, isOutsideBudget } from '../capabilities'
import { routeManifest, routingNames, groupOfAction, GROUPS } from '../routing'
import { routeManifestV2 } from '../nlm1/routingV2'
import { correctTypos, lexiconFor } from '../nl/lexicon'
import dev from '../nlm1/dev/paraphrases.json'
import { WIDGET_HELD_OUT, LIST_HELD_OUT } from '../agentExecHeldOut.test.js'
import { WIDGET_TUNE, LIST_TUNE, WIDGET_TUNE2, JOURNAL_TUNE } from '../agentExecTune.js'
import { NAME_HELD_OUT, DOOR_HELD_OUT, JOURNAL_HELD_OUT } from '../agentExecHeldOut2.test.js'
import { SEARCH_HELD_OUT, SEARCH_CLEAR_HELD_OUT } from '../agentExecHeldOut7.test.js'
import { registerCatalog } from './capabilityRegression/testing/registry'
import { WIDGET_REGISTRY } from '../../widgets/registry'

await registerCatalog()
const OUT = process.env.CAPSEL_OUT
const NL_DIR = path.join(__dirname, '..', '__fixtures__', 'nlIntent')
const NL_FILES = ['corpus.json', 'dev-nl1.json', 'heldout-v1.json', 'heldout-v2.json']

function requests() {
  const rows = []
  dev.cases.forEach((c, i) => rows.push({ id: `nlm1-dev[${i}]`, set: 'nlm1-dev', text: c.text, recentActions: c.recentActions, after: c.after, plans: c.needs ? [c.needs] : null }))
  for (const f of NL_FILES) {
    const data = JSON.parse(fs.readFileSync(path.join(NL_DIR, f), 'utf8'))
    for (const c of data.cases) {
      const turns = Array.isArray(c.turns) ? c.turns : [c]
      turns.forEach((t, i) => {
        const e = t.expect || {}
        const plans = [e.ops, ...(e.alt || [])].filter(p => Array.isArray(p) && p.length).map(p => p.map(o => o.a))
        rows.push({ id: `${f}:${c.id}${turns.length > 1 ? '#' + i : ''}`, set: f, cat: c.cat || null, text: t.text ?? t.say ?? t.message, plans: plans.length ? plans : null })
      })
    }
  }
  const ex = (name, cases, action) => cases.forEach((c, i) => rows.push({ id: `${name}[${i}]`, set: name, text: c.text, plans: [[action]] }))
  ex('agentExec widget held-out', WIDGET_HELD_OUT, 'widget.setOption'); ex('agentExec widget tune', WIDGET_TUNE, 'widget.setOption')
  ex('agentExec widget tune2', WIDGET_TUNE2, 'widget.setOption'); ex('agentExec list held-out', LIST_HELD_OUT, 'chart.setSetting')
  ex('agentExec list tune', LIST_TUNE, 'chart.setSetting'); ex('agentExec name held-out2', NAME_HELD_OUT, 'widget.setOption')
  ex('agentExec door held-out2', DOOR_HELD_OUT, 'widget.setOption'); ex('agentExec journal held-out2', JOURNAL_HELD_OUT, 'widget.sendToJournal')
  ex('agentExec journal tune2', JOURNAL_TUNE, 'widget.sendToJournal'); ex('agentExec search held-out7', [...SEARCH_HELD_OUT, ...SEARCH_CLEAR_HELD_OUT], 'widget.setOption')
  if (process.env.CAPSEL_COVERAGE) {
    const cov = JSON.parse(fs.readFileSync(process.env.CAPSEL_COVERAGE, 'utf8'))
    for (const c of cov.cases) rows.push({ id: `coverage:${c.id}`, set: 'coverage-groups', cat: c.group, text: c.text, plans: [c.expect.ops.map(o => o.a)] })
  }
  return rows.filter(r => r.plans && typeof r.text === 'string')
}

const bytesOf = (m) => m.reduce((a, c) => a + JSON.stringify(c).length, 0)

it.skipIf(!process.env.CAPSEL_OUT)('capsel analysis dump', () => {
  const full = manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
  const { pool, extras } = plannerV1Manifest(full, { armed: true })
  const names = process.env.CAPSEL_NAMES === 'all-widgets' ? { ...routingNames(null), widgetTypes: Object.keys(WIDGET_REGISTRY) } : routingNames(null)
  const lex = lexiconFor(null)
  const correct = (t) => (correctTypos(t, lex) || []).map(v => v.text)
  const L = MANIFEST_CONTRACT.limits.maxCapabilities, B = MANIFEST_CONTRACT.routingThreshold
  const opts = (r, { withCorrect = true, unbudgeted = false } = {}) => ({ enabled: true, recentActions: r.recentActions || [], pendingActions: [],
    limit: unbudgeted ? Infinity : L, budget: unbudgeted ? Infinity : B, names, ...(withCorrect ? { correct } : {}), ...(r.after ? { after: r.after } : {}) })
  const catalog = new Set(full.map(c => c.name))
  const out = []
  for (const r of requests()) {
    const rec = { id: r.id, set: r.set, cat: r.cat || null, text: r.text, plans: r.plans }
    for (const [router, fn] of [['v1', routeManifest], ['v2', routeManifestV2]]) {
      // production shape: the budgeted pool routed, then the armed outside-budget extras appended (withOutsideBudget)
      const x = fn(pool, r.text, opts(r))
      const prod = withOutsideBudget(x, extras, L)
      const have = new Set(prod.manifest.map(c => c.name))
      const unb = fn(pool, r.text, opts(r, { unbudgeted: true }))
      const haveUnb = new Set(unb.manifest.map(c => c.name))
      const noCorr = fn(pool, r.text, opts(r, { withCorrect: false }))
      const haveNoCorr = new Set(noCorr.manifest.map(c => c.name))
      const best = r.plans.map(p => ({ p, miss: p.filter(n => !have.has(n)) })).sort((a, b) => a.miss.length - b.miss.length)[0]
      const causes = best.miss.map(n => {
        if (!catalog.has(n)) return { a: n, cause: 'not-in-catalog' }
        const c = full.find(y => y.name === n)
        if (isOutsideBudget(c)) return { a: n, cause: (x.manifest.length + extras.length > L) ? 'appended-set-drop' : 'appended-set-other' }
        if (haveNoCorr.has(n)) return { a: n, cause: 'correction-narrowing', g: groupOfAction(n) }
        if (haveUnb.has(n)) return { a: n, cause: (x.overBudget || []).includes(groupOfAction(n)) ? 'budget-cut-logged' : 'budget-cut-silent', g: groupOfAction(n) }
        return { a: n, cause: 'group-miss', g: groupOfAction(n) }
      })
      rec[router] = {
        in: best.miss.length === 0, causes, selected: prod.routing ? prod.routing.selected : ['FULL'], overBudget: x.overBudget || [],
        tools: prod.manifest.length, bytes: bytesOf(prod.manifest), names: prod.manifest.map(c => c.name),
        expectedGroups: [...new Set(r.plans.flat().map(groupOfAction))],
      }
    }
    out.push(rec)
  }
  const caps = full.map(c => ({ name: c.name, domain: c.domain, group: groupOfAction(c.name), summary: c.summary, hints: c.hints || '', bytes: JSON.stringify(c).length, outside: isOutsideBudget(c) }))
  const groups = GROUPS.map(g => ({ id: g.id, title: g.title, always: !!g.always, addOnly: !!g.addOnly, wordsOnly: !!g.wordsOnly, words: (g.words || []).map(String), vocab: (g.vocab || []).map(String) }))
  fs.writeFileSync(OUT, JSON.stringify({ limit: L, budget: B, fullTools: full.length, fullBytes: bytesOf(full), poolTools: pool.length, extras: extras.map(c => c.name), caps, groups, requests: out }))
}, 600000)
