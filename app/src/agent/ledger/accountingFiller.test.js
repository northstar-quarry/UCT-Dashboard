// M1 PR3 — S3: the remainder's filler list is ONE frozen file, imported by accounting.js and nothing else (AST, every
// module under app/src: an import, a re-export or a dynamic import() of it from any other file fails), and the list
// itself is pinned (a change needs a new AUDIT signature line in the file and a new pin here).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { FILLER_WORDS } from './fillerWords.js'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')   // app/src
const FILLER = path.join(SRC, 'agent', 'ledger', 'fillerWords.js')
const ALLOWED = new Set([path.join(SRC, 'agent', 'ledger', 'accounting.js'), path.join(SRC, 'agent', 'ledger', 'accountingFiller.test.js')].map(p => path.normalize(p)))
const parse = (src) => Parser.extend(jsx()).parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })

function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(n => walk(n, visit)); return }
  if (typeof node.type === 'string') visit(node)
  for (const [k, v] of Object.entries(node)) if (k !== 'loc' && v && typeof v === 'object') walk(v, visit)
}
function resolves(fromFile, spec) {
  if (typeof spec !== 'string' || !spec.startsWith('.')) return false
  const base = path.resolve(path.dirname(fromFile), spec)
  return [base, `${base}.js`, path.join(base, 'index.js')].some(p => path.normalize(p) === path.normalize(FILLER))
}
function* files(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* files(p)
    else if (/\.(?:m?js|jsx)$/.test(e.name)) yield p
  }
}
/** The census over [file, source] pairs: every file that reaches the filler file by a literal specifier (static import,
 *  re-export, dynamic import()), other than the allowed one(s). The pre-filter decides which files are parsed. */
function census(sources, allowed = ALLOWED) {
  const out = []
  const check = (file, src) => {
    let ast
    try { ast = parse(src) } catch { return }
    walk(ast, (n) => {
      const src = (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration' || n.type === 'ImportExpression') ? n.source : null
      // a string literal, or a template literal with no ${…} (`./fillerWords.js`): its cooked text is the specifier
      const spec = src?.type === 'Literal' ? src.value
        : src?.type === 'TemplateLiteral' && !src.expressions.length ? src.quasis[0]?.value?.cooked : null
      if (spec && resolves(file, spec) && !allowed.has(path.normalize(file))) out.push(path.relative(SRC, file))
    })
  }
  for (const [f, src] of sources) if (mayImportFiller(src)) check(f, typeof src === 'string' ? src : src.toString('utf8'))
  return out
}
/** The cheap pre-filter: only these files are AST-parsed. A literal specifier that reaches the file spells "fillerWords"
 *  in the text, unless it is written with escapes ('./ledger/fillerWords.js'): so the quoted text after every
 *  `from` / `import(` that holds a backslash is unescaped and checked too. `src` is a Buffer (read once, decoded only if
 *  it holds a backslash) or a string. */
const SPEC_TEXT = /(?:\bfrom\s*|\bimport\s*\(\s*)(['"`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g
const unescape = (s) => s.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|\r?\n|([\s\S]))/g,
  (_m, cp, u4, x2, ch) => cp ? String.fromCodePoint(parseInt(cp, 16)) : u4 ? String.fromCharCode(parseInt(u4, 16)) : x2 ? String.fromCharCode(parseInt(x2, 16)) : ch ?? '')
export function mayImportFiller(src) {
  if (src.includes('fillerWords')) return true
  if (!src.includes('\\')) return false
  for (const m of (typeof src === 'string' ? src : src.toString('utf8')).matchAll(SPEC_TEXT)) {
    if (m[2].includes('\\') && unescape(m[2]).includes('fillerWords')) return true
  }
  return false
}
/** Every file under `root`, read ONCE as a Buffer, CONCURRENCY reads in flight (a whole-tree scan that a loaded run
 *  must not starve: sync reads of ~11k files blocked the worker) → [file, buffer] pairs, one per file found. */
const CONCURRENCY = 32
async function readTree(root) {
  const list = [...files(root)]
  const sources = new Array(list.length)
  let next = 0
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < list.length) { const i = next++; sources[i] = [list[i], await fs.promises.readFile(list[i])] }
  }))
  if (sources.length !== list.length || !sources.every(Boolean)) throw new Error('readTree: a file found was not read')
  return sources
}
// the whole app/src tree is read ONCE and shared by S3's tests
let TREE = null
const tree = () => (TREE ??= readTree(SRC))
export async function fillerImporters(root = SRC, extra = [], allowed = ALLOWED) {
  return census([...(root === SRC ? await tree() : await readTree(root)), ...extra], allowed)
}

describe('S3 — the filler list is imported only by accounting.js', () => {
  // the ONE whole-tree scan (alone ~0.3 s); 120 s as agentNoLookbehindStrings' whole-tree scan: loaded full src/agent runs
  // were seen past 30 s (12-05/12-06, 30162 ms timeouts) while the file alone took 2 s
  it('no other module under app/src imports, re-exports or dynamic-imports it', async () => {
    expect(await fillerImporters()).toEqual([])
  }, 120000)
  it('control: the same scan, with nothing allowed, finds the two files that DO import it (the tree was read)', async () => {
    expect((await fillerImporters(SRC, [], new Set())).sort()).toEqual([path.join('agent', 'ledger', 'accounting.js'), path.join('agent', 'ledger', 'accountingFiller.test.js')])
  }, 120000)
  it('the census catches an import from anywhere else (static, re-export, dynamic), THROUGH the pre-filter', async () => {
    const at = (...p) => path.join(SRC, 'agent', ...p)
    const cases = [
      [at('useAgentFake.js'), "import { FILLER_WORDS } from './ledger/fillerWords.js'"],
      [at('ledger', 'stepTargetsFake.js'), "export * from './fillerWords'"],
      [at('ledger', 'namedFake.js'), "export { FILLER_WORDS } from './fillerWords.js'"],
      [at('x.js'), "const m = await import('./ledger/fillerWords.js')"],
      [at('tpl.js'), 'const m = await import(`./ledger/fillerWords.js`)'],
      [at('esc.js'), "import { FILLER_WORDS } from './ledger/filler\\u0057ords.js'"],
      [at('escDyn.js'), "const m = await import('./ledger/filler\\x57ords')"],
    ]
    // each case once as a string and once as the Buffer the tree scan reads
    const got = await fillerImporters(path.join(SRC, 'agent', 'ledger'), [...cases, ...cases.map(([f, s]) => [f, Buffer.from(s)])])
    const want = cases.map(([f]) => path.relative(SRC, f))
    expect(got.sort()).toEqual([...want, ...want].sort())
    // …and the pre-filter alone passes every one of them (a file it drops is never parsed)
    for (const [f, s] of cases) { expect(mayImportFiller(s), f).toBe(true); expect(mayImportFiller(Buffer.from(s)), f).toBe(true) }
  })
  it('a file that only MENTIONS the list (a comment, another module) is not an importer', async () => {
    const at = (...p) => path.join(SRC, 'agent', ...p)
    expect(await fillerImporters(path.join(SRC, 'agent', 'ledger'), [
      [at('note.js'), "// fillerWords.js is report-only\nimport { x } from './other.js'"],
      [at('esc2.js'), "import { y } from './a\\u0062c.js'"],
    ])).toEqual([])
  })
  it('the list is frozen and pinned', () => {
    expect(Object.isFrozen(FILLER_WORDS)).toBe(true)
    const h = crypto.createHash('sha256').update(JSON.stringify(FILLER_WORDS)).digest('hex').slice(0, 16)
    expect(h).toMatchInlineSnapshot(`"adec86df65d682c8"`)
    expect(fs.readFileSync(FILLER, 'utf8')).toMatch(/AUDIT-SIGNATURE:/)
  })
})
