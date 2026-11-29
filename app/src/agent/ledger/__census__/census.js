// ── M1 PR1 · THE AST CENSUSES (criterion B / S1 / S6 / S7) — pure functions of the source text ─────────────────────────
//
// Each returns a list of violations ('' = none). Pure over the text so the revert-alone runs can feed a mutated copy.
//   entryCensus   every function-valued property of the object useAgent returns is `send`, `exclusive(fn, entry)`,
//                 `ledgerEntry(entry, …)` (or an arrow whose every call is one of those), or a named exemption
//   returnCensus  every ReturnStatement of `send` before its `try` is preceded, in its own block, by L().close( / L().busy(;
//                 the try's finally calls L().close(; `exclusive` opens after turnStart and closes in its finally
//   hookCensus    every L() use is `L().<one of LEDGER_METHODS>(…)` as a bare statement, a const initializer or a spread
//                 argument — never logic around it (S1); `ledgerFor` appears only in the alias
//   kindCensus    every record( / agentRecord( call has an outcomeData.kind literal (both branches of a conditional; a
//                 local helper's parameter resolved through its call sites), and each is an OUTCOME_MAP key; every
//                 L().note( kind is a NOTE_KINDS literal
//   cloneCensus   every JSON round trip / structuredClone in the agent's sources is a reviewed site (S7)
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { LEDGER_METHODS, NOTE_KINDS } from '../types'
import { OUTCOME_MAP } from '../outcomes'

export const parse = (src) => Parser.extend(jsx()).parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true })
export function walk(node, visit, anc = []) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach((n) => walk(n, visit, anc)); return }
  if (typeof node.type === 'string') visit(node, anc)
  const next = typeof node.type === 'string' ? [...anc, node] : anc
  for (const [k, v] of Object.entries(node)) if (k !== 'loc' && v && typeof v === 'object') walk(v, visit, next)
}
const FN = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])
const line = (n) => n.loc.start.line

/** The exemptions of the entry census, each with its reason. */
export const ENTRY_EXEMPT = Object.freeze({
  newChat: 'starts no request; clears the rows (L().clear())',
  openConversation: 'starts no request; clears the rows (L().clear())',
  canUndo: 'a pure predicate the panel reads to draw a button (no push, no record, no state change)',
})
export const NON_FUNCTION_PROPS = Object.freeze(['items', 'busy', 'activity', 'restoring', 'conversationId', 'hasPending'])

function findUseAgent(ast) {
  let fn = null
  walk(ast, (n) => { if (n.type === 'FunctionDeclaration' && n.id?.name === 'useAgent') fn = n })
  return fn
}
function returnedObject(fn) {
  const last = [...fn.body.body].reverse().find(s => s.type === 'ReturnStatement')
  return last?.argument?.type === 'ObjectExpression' ? last.argument : null
}
const isCalleeNamed = (c, name) => c?.type === 'CallExpression' && c.callee.type === 'Identifier' && c.callee.name === name
const isEntryCall = (c) => isCalleeNamed(c, 'exclusive') || isCalleeNamed(c, 'ledgerEntry')
/** `exclusive(fn, 'x')` / `ledgerEntry('x', fn)` itself, or that called right away: `exclusive(fn, 'x')(a, b)`. */
const wrapped = (e) => isEntryCall(e) || (e?.type === 'CallExpression' && isEntryCall(e.callee))

export function entryCensus(src) {
  const out = []
  const fn = findUseAgent(parse(src))
  if (!fn) return ['useAgent not found']
  const obj = returnedObject(fn)
  if (!obj) return ['useAgent returns no object literal']
  for (const p of obj.properties) {
    const key = p.key?.name || p.key?.value
    const v = p.value
    if (NON_FUNCTION_PROPS.includes(key)) continue
    if (key === 'send' && v.type === 'Identifier' && v.name === 'send') continue
    if (Object.hasOwn(ENTRY_EXEMPT, key) && v.type === 'Identifier' && v.name === key) continue
    if (isEntryCall(v)) {
      if (isCalleeNamed(v, 'exclusive') && v.arguments[1]?.type !== 'Literal') out.push(`${key}: exclusive(...) without its entry name (line ${line(v)})`)
      continue
    }
    if (v.type === 'ArrowFunctionExpression') {
      const tops = v.body.type === 'ConditionalExpression' ? [v.body.consequent, v.body.alternate] : [v.body]
      if (tops.every(wrapped)) continue
    }
    out.push(`${key}: a member action that opens no ledger row (line ${line(p)})`)
  }
  return out
}

const isL = (n) => n?.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'L' && n.arguments.length === 0
/** `L().m(…)` → m, else null */
const hookMethod = (n) => (n?.type === 'CallExpression' && n.callee.type === 'MemberExpression' && isL(n.callee.object) && !n.callee.computed ? n.callee.property.name : null)
const callsHook = (stmt, names) => stmt?.type === 'ExpressionStatement' && names.includes(hookMethod(stmt.expression))

function findConst(fn, name) {
  let found = null
  walk(fn, (n) => { if (n.type === 'VariableDeclarator' && n.id.name === name) found = n.init })
  return found
}
const innerFn = (init) => (isCalleeNamed(init, 'useCallback') ? init.arguments[0] : init)

export function returnCensus(src) {
  const out = []
  const fn = findUseAgent(parse(src))
  const send = innerFn(findConst(fn, 'send'))
  if (!send?.body?.body) return ['send not found']
  const stmts = send.body.body
  const ti = stmts.findIndex(s => s.type === 'TryStatement')
  if (ti < 0) return ['send has no try']
  const check = (block) => {
    for (let i = 0; i < block.length; i++) {
      const s = block[i]
      if (s.type === 'ReturnStatement') {
        if (!block.slice(0, i).some(x => callsHook(x, ['close', 'busy']))) out.push(`send: a return before the try with no L().close() / L().busy() before it (line ${line(s)})`)
      }
      const subs = s.type === 'IfStatement' ? [s.consequent, s.alternate] : s.type === 'BlockStatement' ? [s] : []
      for (const b of subs) {
        if (!b) continue
        if (b.type === 'BlockStatement') check(b.body)
        else if (b.type === 'ReturnStatement') out.push(`send: an unbraced return before the try (line ${line(b)})`)
      }
    }
  }
  check(stmts.slice(0, ti))
  const opened = stmts.slice(0, ti).some(x => callsHook(x, ['open']))
  if (!opened) out.push('send: no L().open(…) before the try')
  const fin = stmts[ti].finalizer?.body || []
  if (!fin.some(x => callsHook(x, ['close']))) out.push('send: the finally does not call L().close()')
  // exclusive: busy on the lock path, open after turnStart, close in the finally
  const ex = findConst(fn, 'exclusive')
  const exBody = innerFn(ex)?.body?.body?.[0]?.argument?.body?.body || innerFn(ex)?.body?.body
  const flat = []
  walk(innerFn(ex), (n) => { const m = hookMethod(n); if (m) flat.push(m) })
  for (const m of ['busy', 'open', 'close']) if (!flat.includes(m)) out.push(`exclusive: no L().${m}(…)`)
  if (!exBody) out.push('exclusive: body not found')
  return out
}

export function hookCensus(src) {
  const out = []
  const ast = parse(src)
  let aliases = 0
  walk(ast, (n, anc) => {
    if (n.type === 'Identifier' && n.name === 'ledgerFor') {
      const parent = anc[anc.length - 1]
      if (parent?.type === 'ImportSpecifier') return
      const decl = [...anc].reverse().find(a => a.type === 'VariableDeclarator')
      if (decl?.id?.name === 'L') { aliases += 1; return }
      out.push(`ledgerFor used outside the L alias (line ${line(n)})`)
    }
    if (!isL(n)) return
    const parent = anc[anc.length - 1]
    if (!(parent?.type === 'MemberExpression' && parent.object === n)) { out.push(`L() used as a value (line ${line(n)})`); return }
    const call = anc[anc.length - 2]
    const m = parent.property?.name
    if (!(call?.type === 'CallExpression' && call.callee === parent)) { out.push(`L().${m} not called (line ${line(n)})`); return }
    if (!LEDGER_METHODS.includes(m)) { out.push(`L().${m}: not a frozen ledger method (line ${line(n)})`); return }
    const ctx = anc[anc.length - 3]
    // a hook is a bare statement, a const initializer, a spread argument, or an argument of another hook (L().canRun(L().current()))
    const ok = ctx?.type === 'ExpressionStatement'
      || (ctx?.type === 'VariableDeclarator' && ctx.init === call && anc[anc.length - 4]?.kind === 'const')
      || ctx?.type === 'SpreadElement'
      || (ctx?.type === 'CallExpression' && hookMethod(ctx) && ctx.arguments.includes(call))
    if (!ok) out.push(`L().${m}(…) inside logic (${ctx?.type}, line ${line(n)})`)
  })
  if (aliases !== 1) out.push(`expected exactly one L alias, found ${aliases}`)
  return out
}

const lits = (e) => (!e ? [null]
  : e.type === 'Literal' && typeof e.value === 'string' ? [e.value]
    : e.type === 'ConditionalExpression' ? [...lits(e.consequent), ...lits(e.alternate)]
      : [{ node: e }])

/** → { kinds: Map<kind, lines[]>, violations: [] } */
export function kindCensus(src) {
  const ast = parse(src)
  const kinds = new Map()
  const violations = []
  const add = (k, n) => { if (!kinds.has(k)) kinds.set(k, []); kinds.get(k).push(line(n)) }
  // a local helper `said(text, kind, …)` whose record() kind is its parameter: resolved through every call of it
  const helperArgs = (fnNode, param) => {
    const idx = fnNode.params.findIndex(p => (p.type === 'Identifier' ? p.name : p.left?.name) === param)
    let name = null
    let scope = null
    walk(ast, (d, anc) => { if (d.type === 'VariableDeclarator' && d.init === fnNode) { name = d.id.name; scope = [...anc].reverse().find(a => FN.has(a.type)) || ast } })
    if (idx < 0 || !name) return null
    const got = []
    // (only the helper's own scope: another local of the same name elsewhere is another function)
    walk(scope, (c) => { if (c.type === 'CallExpression' && c.callee.type === 'Identifier' && c.callee.name === name) got.push(c.arguments[idx] || { type: 'Missing', loc: c.loc }) })
    return got
  }
  walk(ast, (n, anc) => {
    if (n.type !== 'CallExpression') return
    const name = n.callee.type === 'Identifier' ? n.callee.name : null
    const hm = hookMethod(n)
    if (hm === 'note') {
      for (const k of lits(n.arguments[0])) if (typeof k !== 'string' || !NOTE_KINDS.includes(k)) violations.push(`L().note: not a NOTE_KINDS literal (line ${line(n)})`)
      return
    }
    if (name !== 'record' && name !== 'agentRecord') return
    if (name === 'agentRecord' && anc.some(a => a.type === 'VariableDeclarator' && a.id?.name === 'record')) return   // record() itself
    const body = n.arguments[0]
    const od = body?.type === 'ObjectExpression' ? body.properties.find(p => p.key?.name === 'outcomeData') : null
    if (!od || od.value.type !== 'ObjectExpression') { violations.push(`${name}(…) without an outcomeData literal (line ${line(n)})`); return }
    const kp = od.value.properties.find(p => p.key?.name === 'kind')
    for (const k of lits(kp?.value)) {
      if (typeof k === 'string') { add(k, n); continue }
      const id = k?.node
      const fnNode = id?.type === 'Identifier' ? [...anc].reverse().find(a => FN.has(a.type) && a.params.some(p => (p.type === 'Identifier' ? p.name : p.left?.name) === id.name)) : null
      const args = fnNode ? helperArgs(fnNode, id.name) : null
      if (!args?.length) { violations.push(`${name}(…) kind is not a literal (line ${line(n)})`); continue }
      for (const a of args) for (const v of lits(a)) { if (typeof v === 'string') add(v, a); else violations.push(`a helper's kind is not a literal (line ${line(a)})`) }
    }
  })
  for (const [k, at] of kinds) if (!Object.hasOwn(OUTCOME_MAP, k)) violations.push(`record kind "${k}" (lines ${at.join(', ')}) has no OUTCOME_MAP key`)
  return { kinds, violations }
}

/** Every JSON round trip / structuredClone in a source: [{ line, what }]. */
export function cloneSites(src) {
  const out = []
  walk(parse(src), (n) => {
    if (n.type !== 'CallExpression') return
    const c = n.callee
    if (c.type === 'Identifier' && c.name === 'structuredClone') out.push({ line: line(n), what: 'structuredClone' })
    if (c.type === 'MemberExpression' && c.object?.name === 'JSON' && c.property?.name === 'parse') {
      const a = n.arguments[0]
      if (a?.type === 'CallExpression' && a.callee.type === 'MemberExpression' && a.callee.object?.name === 'JSON' && a.callee.property?.name === 'stringify') out.push({ line: line(n), what: 'JSON round trip' })
    }
  })
  return out
}
