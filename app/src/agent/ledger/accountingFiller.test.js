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
/** Every file under `root` that reaches the filler file, other than the allowed one(s). */
export function fillerImporters(root = SRC, extra = []) {
  const out = []
  const check = (file, src) => {
    let ast
    try { ast = parse(src) } catch { return }
    walk(ast, (n) => {
      const spec = (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') ? n.source?.value
        : n.type === 'ImportExpression' ? n.source?.value : null
      if (spec && resolves(file, spec) && !ALLOWED.has(path.normalize(file))) out.push(path.relative(SRC, file))
    })
  }
  // only a file whose text names the module can import it by a literal specifier (the AST then decides)
  for (const f of files(root)) {
    const src = fs.readFileSync(f, 'utf8')
    if (src.includes('fillerWords')) check(f, src)
  }
  for (const [f, src] of extra) check(f, src)
  return out
}

describe('S3 — the filler list is imported only by accounting.js', () => {
  it('no other module under app/src imports, re-exports or dynamic-imports it', () => {
    expect(fillerImporters()).toEqual([])
  })
  it('the census catches an import from anywhere else (static, re-export, dynamic)', () => {
    const fake = path.join(SRC, 'agent', 'useAgentFake.js')
    const got = fillerImporters(path.join(SRC, 'agent', 'ledger'), [
      [fake, "import { FILLER_WORDS } from './ledger/fillerWords.js'"],
      [path.join(SRC, 'agent', 'ledger', 'stepTargetsFake.js'), "export * from './fillerWords'"],
      [path.join(SRC, 'agent', 'x.js'), "const m = await import('./ledger/fillerWords.js')"],
    ])
    expect(got.sort()).toEqual([path.join('agent', 'ledger', 'stepTargetsFake.js'), path.join('agent', 'useAgentFake.js'), path.join('agent', 'x.js')].sort())
  })
  it('the list is frozen and pinned', () => {
    expect(Object.isFrozen(FILLER_WORDS)).toBe(true)
    const h = crypto.createHash('sha256').update(JSON.stringify(FILLER_WORDS)).digest('hex').slice(0, 16)
    expect(h).toMatchInlineSnapshot(`"adec86df65d682c8"`)
    expect(fs.readFileSync(FILLER, 'utf8')).toMatch(/AUDIT-SIGNATURE:/)
  })
})
