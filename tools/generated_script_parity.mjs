// tools/generated_script_parity.mjs
//
// THE LONG HUNT FOR WRONG NUMBERS, BY HAND: generated Pine scripts through both Pine engines, on every core.
//
//   node tools/generated_script_parity.mjs --from 1 --count 5000 [--jobs 4] [--minutes 60] [--out findings.json]
//   node tools/generated_script_parity.mjs --seed 1234            one seed: its script, and what was found
//   node tools/generated_script_parity.mjs --census               how many corpus/committed scripts use each construct
//
// The generator, the questions and the shrinker are `app/src/components/chart/engine/__tests__/generatedParity/`; the fast
// test beside them asks a fixed set of seeds in CI. Every finding is shrunk to the smallest script that still shows it and
// printed once per shape. A finding that `openCauseOf` names (an answer waiting for a reading) is counted, not printed as new.
// Exit 1 when anything new was found. The JavaScript half is `python tools/generated_js_parity.py`.
import { fork } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const REPO = resolve(SELF, '../..')
const HUNT = join(REPO, 'app/src/components/chart/engine/__tests__/generatedParity')

async function bundle(dir) {
  const { build } = createRequire(join(REPO, 'app/package.json'))('esbuild')
  const file = join(dir, 'hunt.mjs')
  await build({
    entryPoints: [join(HUNT, 'longEntry.js')], outfile: file, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'error',
    loader: { '.css': 'empty' },
    // the build a member has: the bar-by-bar lane and drawing-only scripts are on
    define: { 'import.meta.env': '{"VITE_PINE_RUNTIME_PANE_ENABLED":"1","VITE_PINE_OBJECTS_ONLY_PANE_ENABLED":"1"}' },
  })
  return file
}

/** One seed: every question, and each kind of finding shrunk on its smallest bar set. */
export function huntSeed(h, seed) {
  const tree = h.generatePine(seed)
  const got = h.askPine(tree, h.barSetsFor(seed))
  const smallest = new Map()
  for (const f of got.findings) {
    const k = `${f.ask}|${f.engine}`
    if (!smallest.has(k) || f.set.n < smallest.get(k).set.n) smallest.set(k, f)
  }
  const found = []
  for (const f of smallest.values()) {
    const asks = f.ask === 'crash' ? undefined : [f.ask]
    const same = (t) => h.askPine(t, [f.set], { asks }).findings.find((x) => x.ask === f.ask && x.engine === f.engine)
    const small = h.shrinkTree(tree, (t) => !!same(t), { maxTries: 600 }).tree
    const last = same(small) || f
    found.push({ seed, ask: f.ask, engine: f.engine, set: f.set, source: h.printPine(small), shape: h.shapeOf(small),
      differences: last.differences, open: h.openCauseOf(small, last), tree: small })
  }
  return { bars: got.bars, tally: got.tally, found }
}

async function worker([file, from, step, end, until]) {
  const h = await import(pathToFileURL(file).href)
  h.openTheGates()
  const total = { scripts: 0, bars: 0, tally: {}, found: [] }
  for (let s = Number(from); s < Number(end) && Date.now() < Number(until); s += Number(step)) {
    const r = huntSeed(h, s)
    total.scripts += 1
    total.bars += r.bars
    for (const [k, n] of Object.entries(r.tally)) total.tally[k] = (total.tally[k] || 0) + n
    total.found.push(...r.found)
  }
  await new Promise((done) => { process.send(total, done) })
  process.disconnect()
}

function census() {
  const dir = join(REPO, 'corpus/committed')
  const uses = {
    ternary: /\?[^\n]*:(?!=)/, if: /^\s*(\w+\s*:?=\s*)?if\b/m, reassign: /:=/, udf: /^\w+\s*\([^)\n]*\)\s*=>/m, histFixed: /\w\[\s*\d+\s*\]/,
    histDynamic: /\w\[\s*[a-zA-Z_][^\]]*\]/, var: /\bvar\b/, varip: /\bvarip\b/, switch: /\bswitch\b/, for: /^\s*for\b/m, while: /^\s*while\b/m,
    tuple: /^\s*\[[^\]]+\]\s*=/m, compound: /[+\-*/]=/, modulo: /%/, ifValue: /=\s*if\b/, security: /\bsecurity\s*\(/, array: /\barray\.(push|unshift|set)\b/,
    label: /\blabel\.new\s*\(/, line: /\bline\.new\s*\(/, box: /\bbox\.new\s*\(/, table: /\btable\.new\s*\(/, tostring: /\btostring\s*\(/, nz: /\bnz\s*\(/,
    'v3/v4 bare security': /@version\s*=\s*[34][\s\S]*(?<![.\w])security\s*\(/, 'ta.rsi': /(?<!\w)rsi\s*\(/, 'ta.macd': /(?<!\w)macd\s*\(/,
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.pine'))
  const n = Object.fromEntries(Object.keys(uses).map((k) => [k, 0]))
  for (const f of files) {
    const code = readFileSync(join(dir, f), 'utf8').replace(/\/\/(?!@version).*$/gm, '').replace(/"[^"\n]*"|'[^'\n]*'/g, '""')
    for (const [k, rx] of Object.entries(uses)) if (rx.test(code)) n[k] += 1
  }
  console.log(`${files.length} scripts`)
  for (const [k, v] of Object.entries(n).sort((a, b) => b[1] - a[1])) console.log(`${String(v).padStart(4)}  ${k}`)
}

async function main(argv) {
  const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback }
  if (argv.includes('--census')) { census(); return 0 }
  const dir = mkdtempSync(join(tmpdir(), 'generated-parity-'))
  try {
    const file = await bundle(dir)
    if (opt('seed')) {
      const h = await import(pathToFileURL(file).href)
      h.openTheGates()
      console.log(h.printPine(h.generatePine(Number(opt('seed')))))
      const r = huntSeed(h, Number(opt('seed')))
      for (const f of r.found) console.log(`${f.ask} ${f.engine} ${JSON.stringify(f.set)}${f.open ? ` (open: ${f.open})` : ''}\n${f.source}${JSON.stringify(f.differences)}\n`)
      console.log(`${r.bars} values compared; ${JSON.stringify(r.tally)}`)
      return r.found.some((f) => !f.open) ? 1 : 0
    }
    const from = Number(opt('from', 1))
    const count = Number(opt('count', 1000))
    const jobs = Number(opt('jobs', Math.max(1, availableParallelism() - 1)))
    const until = Date.now() + Number(opt('minutes', 600)) * 60000
    const parts = await Promise.all(Array.from({ length: jobs }, (_, i) => new Promise((ok, no) => {
      const p = fork(SELF, ['--worker', file, from + i, jobs, from + count, until])
      let said = null
      p.on('message', (m) => { said = m })
      p.on('exit', (code) => (said ? ok(said) : no(new Error(`a worker ended with ${code} and no answer`))))
    })))
    const all = { scripts: 0, bars: 0, tally: {}, found: [] }
    for (const p of parts) {
      all.scripts += p.scripts; all.bars += p.bars; all.found.push(...p.found)
      for (const [k, n] of Object.entries(p.tally)) all.tally[k] = (all.tally[k] || 0) + n
    }
    if (opt('out')) writeFileSync(opt('out'), JSON.stringify(all, null, 1))
    const shapes = new Map()
    for (const f of all.found) if (!f.open) { const k = `${f.ask}|${f.engine}|${f.shape}`; shapes.set(k, [...(shapes.get(k) || []), f]) }
    for (const list of [...shapes.values()].sort((a, b) => b.length - a.length)) {
      const f = list[0]
      console.log(`\n${list.length} x ${f.ask} ${f.engine}, seed ${f.seed}, ${JSON.stringify(f.set)}\n${f.source}${JSON.stringify(f.differences).slice(0, 400)}`)
    }
    const open = {}
    for (const f of all.found) if (f.open) open[f.open] = (open[f.open] || 0) + 1
    console.log(`\n${all.scripts} scripts, ${all.bars} values compared, ${shapes.size} new shape(s); open causes seen: ${JSON.stringify(open)}\n${JSON.stringify(all.tally)}`)
    return shapes.size ? 1 : 0
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  if (process.argv[2] === '--worker') await worker(process.argv.slice(3))
  else process.exitCode = await main(process.argv.slice(2))
}
