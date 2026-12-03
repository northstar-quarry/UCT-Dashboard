// M1 PR3 — RAIL: three PR3 test files (and, M1 PR2b, its two `on` files under __census__/) set the ledger mode themselves
// (on / off / shadow, through the flag's test seam), which
// PR1's shadow census (census.config.mjs + shadowSetup.js) forces to shadow by design — so under the census, and ONLY there,
// they skip (AUDIT 11-29, option B). This rail keeps that skip from ever reaching the normal run:
//   * each of the listed files has exactly ONE describe.skipIf, its condition exactly `!!process.env.UCT_TEST_LEDGER`, and
//     every case of the file inside that describe;
//   * no other skip / only / todo / runIf / skipIf anywhere in them;
//   * no other test file under app/src/agent uses the census skip;
//   * with UCT_TEST_LEDGER unset (the normal run), the exact condition is false — the listed files run.
// AST, never a grep (acorn + acorn-jsx, the readDataTurnId.test.js pattern); a self-test proves each check catches its case.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const AGENT = path.resolve(HERE, '..')
// paths relative to this folder, '/'-separated (M1 PR2b adds its two `on` files: the same class, AUDIT 11-29 option B)
export const CENSUS_SKIPPED = ['accountingPanel.test.jsx', 'accountingTakenBack.test.jsx', 'accountingTwoPanels.test.jsx',
  '__census__/enforceT3On.test.jsx', '__census__/instantDeclineOn.test.jsx', '__census__/t1Choice.test.jsx',
  '__census__/on2T1Interaction.test.jsx',
  '__census__/readerItemsOn.test.jsx',     // (M1 fix A, 11-30: an `on` file of the same class)
  // criterion F (11-30): the `on` pins of the simple-request fix (the same class: they set the ledger mode themselves)
  'onSingleClause.test.jsx',
  // implicit chart target (12-01): the family pins under shadow AND on (the same class: they set the ledger mode themselves)
  'implicitTargetFamily.test.jsx']
const SKIP_KEY = '!!process.env.UCT_TEST_LEDGER'
const parse = (src) => Parser.extend(jsx()).parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true })

function walk(node, visit, anc = []) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(n => walk(n, visit, anc)); return }
  if (typeof node.type === 'string') visit(node, anc)
  const next = typeof node.type === 'string' ? [...anc, node] : anc
  for (const [k, v] of Object.entries(node)) if (k !== 'loc' && v && typeof v === 'object') walk(v, visit, next)
}
const TEST_FNS = new Set(['describe', 'it', 'test', 'suite'])
const MODIFIERS = new Set(['skip', 'skipIf', 'only', 'todo', 'runIf', 'fails', 'concurrent', 'sequential', 'each'])
// `describe.skipIf(x)` → { base: 'describe', mods: ['skipIf'], arg: x }; `it.each(...)` → mods ['each']; plain → []
function testCallOf(call) {
  let c = call.callee
  const mods = []
  if (c?.type === 'CallExpression') { // describe.skipIf(x)(title, fn)
    const inner = c
    c = inner.callee
    if (c?.type === 'MemberExpression' && c.object?.type === 'Identifier' && TEST_FNS.has(c.object.name)) {
      return { base: c.object.name, mods: [c.property?.name], arg: inner.arguments[0] || null, call }
    }
    return null
  }
  while (c?.type === 'MemberExpression') { mods.unshift(c.property?.name); c = c.object }
  if (c?.type === 'Identifier' && TEST_FNS.has(c.name)) return { base: c.name, mods, arg: null, call }
  return null
}

/** Violations ('' = none) of the census-skip contract in one of the three files' source. */
export function censusSkipViolations(src) {
  const out = []
  const ast = parse(src)
  const calls = []
  walk(ast, (n, anc) => {
    if (n.type !== 'CallExpression') return
    const parent = anc[anc.length - 1]
    if (parent?.type === 'CallExpression' && parent.callee === n) return   // the inner `describe.skipIf(x)` of `describe.skipIf(x)(…)`
    const t = testCallOf(n)
    if (t) calls.push({ ...t, anc })
  })
  const skips = calls.filter(t => t.mods.includes('skipIf'))
  if (skips.length !== 1) out.push(`expected exactly ONE describe.skipIf, found ${skips.length}`)
  const sk = skips[0]
  if (sk) {
    if (sk.base !== 'describe') out.push(`the census skip is on ${sk.base}, not describe`)
    const cond = sk.arg ? src.slice(sk.arg.start, sk.arg.end) : ''
    if (cond !== SKIP_KEY) out.push(`the skip condition is \`${cond}\`, not exactly \`${SKIP_KEY}\``)
    if (!/skipped under the shadow census/.test(String(sk.call.arguments[0]?.value || ''))) out.push('the census describe does not state its reason in its title')
  }
  for (const t of calls) {
    const bad = t.mods.filter(m => m && m !== 'each' && !(t === sk && m === 'skipIf'))
    if (bad.length) out.push(`${t.base}.${bad.join('.')} at line ${t.call.loc.start.line}: only the one census skipIf is allowed`)
  }
  // every case of the file is inside the census describe (so the skip covers exactly them — and they are all there)
  const cases = calls.filter(t => (t.base === 'it' || t.base === 'test'))
  if (!cases.length) out.push('no test case in the file')
  for (const t of cases) if (sk && !t.anc.includes(sk.call)) out.push(`a case at line ${t.call.loc.start.line} is outside the census describe`)
  return out
}

describe('the shadow-census skip of three PR3 test files (AUDIT 11-29, option B)', () => {
  it('each of the three files skips under the census only, and only through the one exact condition', () => {
    const got = Object.fromEntries(CENSUS_SKIPPED.map(f => [f, censusSkipViolations(fs.readFileSync(path.join(HERE, f), 'utf8'))]))
    expect(got).toEqual(Object.fromEntries(CENSUS_SKIPPED.map(f => [f, []])))
  })
  it('no other test file under app/src/agent uses the census skip', () => {
    const others = []
    const visit = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') visit(p); continue }
        const rel = path.relative(HERE, p).split(path.sep).join('/')
        if (!/\.test\.[jt]sx?$/.test(e.name) || CENSUS_SKIPPED.includes(rel) || rel === 'accountingCensusSkip.test.js') continue
        const s = fs.readFileSync(p, 'utf8')
        if (/skipIf\s*\(\s*!!\s*process\.env\.UCT_TEST_LEDGER/.test(s)) others.push(path.relative(AGENT, p))
      }
    }
    visit(AGENT)
    expect(others).toEqual([])
  })
  it('in the normal run (UCT_TEST_LEDGER unset) the exact condition is false: the three files run', () => {
    if (process.env.UCT_TEST_LEDGER) return          // the census run itself: nothing to assert here
    expect(!!process.env.UCT_TEST_LEDGER).toBe(false)
  })
  it('self-test: the rail catches a skip that reaches the normal run', () => {
    const ok = "import { describe, it } from 'vitest'\ndescribe.skipIf(!!process.env.UCT_TEST_LEDGER)('x (skipped under the shadow census: why)', () => { it('a', () => {}) })\n"
    expect(censusSkipViolations(ok)).toEqual([])
    const mutate = {
      always: ok.replace('!!process.env.UCT_TEST_LEDGER', 'true'),
      plainSkip: ok.replace('describe.skipIf(!!process.env.UCT_TEST_LEDGER)', 'describe.skip'),
      wider: ok.replace('!!process.env.UCT_TEST_LEDGER', '!!process.env.UCT_TEST_LEDGER || !!process.env.CI'),
      extraItSkip: ok.replace("it('a', () => {})", "it('a', () => {}); it.skip('b', () => {})"),
      caseOutside: `${ok}it('c', () => {})\n`,
      nestedSkip: ok.replace("it('a', () => {})", "describe.skip('n', () => { it('a', () => {}) })"),
    }
    for (const [name, src] of Object.entries(mutate)) expect(censusSkipViolations(src).length, name).toBeGreaterThan(0)
  })
})
