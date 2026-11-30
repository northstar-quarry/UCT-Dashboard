// app/src/components/chart/proof/teachMe.js
//
// ─── ⭐ H14 — TEACH ME: AN INDICATOR EXPLAINS ITSELF, FROM ITS OWN TREE ───────────────────────────────────────────────
//
// A short lesson: what each output computes, what each of its parts computes, the numbers a member can tune, and how
// far its values can be trusted. Every step is READ FROM THE DEFINITION:
//   * an output's line is the readback's phrase (`authoring/readback`, over `expansionWords.describeTree`, the one
//     sentence writer the Builder shows), never stored prose;
//   * a part is one operand of the output's formula (a clause of an "and", a side of a comparison, an argument of a
//     call), said by the same writer;
//   * a setting is `derivedSettings.settingsOf` (the numbers the formula itself holds);
//   * trust is G10's measurement (`proofBadges.proofOf`), in the library's words (`libraryCredit.verifiedLine`).
//
// ⛔⛔ NO PROSE THAT COULD DRIFT FROM THE FORMULA. A house summary or a catalogue blurb is never a step. A part UCT cannot
//     put into words is said to be unread, by name; it is never paraphrased.

import { readback } from '../builder/authoring/readback'
import { describeTree } from '../builder/authoring/expansionWords'
import { settingsOf } from '../builder/authoring/derivedSettings'
import { outputTreeOf } from '../engine/outputType'
import { declaredInputs } from '../engine/ast/lint'
import { proofOf } from '../engine/proofBadges'
import { verifiedLine } from '../../../pages/formulas/libraryCredit'

export const STEP = Object.freeze({ OUTPUT: 'output', PART: 'part', SETTING: 'setting', TRUST: 'trust' })
/** The most parts one output is broken into (a longer "and" is still read whole on its output line). */
export const PARTS_MAX = 6
export const UNREAD = 'UCT cannot read this part from its formula yet.'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const compound = (n) => isObj(n) && (n.type === 'op' || n.type === 'call') && Array.isArray(n.args) && n.args.length > 0
const CHAIN = new Set(['&&', '||'])
const COMPARE = new Set(['>', '>=', '<', '<=', '==', '!='])

/** Does a part read anything at all (a series or an input)? `0 / 0`, the formula's own "no value", does not. */
function readsSomething(n) {
  const stack = [n]
  while (stack.length) {
    const x = stack.pop()
    if (!isObj(x)) continue
    if (x.type === 'series' || x.type === 'input') return true
    if (Array.isArray(x.args)) stack.push(...x.args)
  }
  return false
}

/** The parts of one formula, in order: the clauses of an and/or chain, else the compound operands of its top node
 *  that read something. */
export function partsOf(tree) {
  return rawPartsOf(tree).filter(readsSomething)
}

function rawPartsOf(tree) {
  if (!compound(tree)) return []
  if (tree.type === 'op' && CHAIN.has(tree.name)) {
    const out = []
    const walk = (n) => {
      if (isObj(n) && n.type === 'op' && n.name === tree.name && Array.isArray(n.args)) n.args.forEach(walk)
      else out.push(n)
    }
    walk(tree)
    return out
  }
  if (tree.type === 'op' && COMPARE.has(tree.name)) return tree.args.filter(compound)
  return tree.args.filter(compound)
}

function said(tree, scope) {
  try {
    const t = describeTree(tree, scope)
    return typeof t === 'string' && t.trim() ? t.trim() : null
  } catch { return null }
}

function partSteps(tree, scope, of) {
  return partsOf(tree).slice(0, PARTS_MAX).map((p) => {
    const text = said(p, scope)
    return { kind: STEP.PART, of, text: text || UNREAD, unread: !text }
  })
}

/**
 * The lesson for one definition: `{name, steps, refusal}`. `refusal` (and no steps) when nothing of it can be read.
 * @param {object} def
 * @param {{proof?: object}} [opts] the proofs, when the caller already holds them
 */
export function lessonOf(def, { proof = null } = {}) {
  if (!isObj(def)) return { name: null, steps: [], refusal: 'There is no indicator to explain.' }
  const name = (def.meta && def.meta.name) || null
  let rb
  try { rb = readback(def) } catch { rb = null }
  const outputs = rb && Array.isArray(rb.outputs) ? rb.outputs : []
  const scope = declaredInputs(def)
  const steps = []
  for (const o of outputs) {
    const tree = outputTreeOf(def, o.key)
    const readable = !!(o.sentence || o.library)
    steps.push({ kind: STEP.OUTPUT, key: o.key, title: o.name, text: readable ? o.phrase : UNREAD, unread: !readable })
    if (readable && isObj(tree)) steps.push(...partSteps(tree, scope, o.key))
  }
  if (!steps.length || steps.every((s) => s.unread)) {
    return { name, steps: [], refusal: 'UCT cannot read this indicator\'s formula, so it cannot explain it: it is computed by code UCT does not put into words.' }
  }
  let settings = []
  try { settings = settingsOf(def) } catch { settings = [] }
  for (const s of settings) {
    steps.push({ kind: STEP.SETTING, text: `${s.caption}: its ${s.role} is ${s.value}. Change it and the formula changes with it.` })
  }
  steps.push({ kind: STEP.TRUST, text: verifiedLine(proof || proofOf(def)) })
  return { name, steps, refusal: null }
}

/** The lesson for a bare condition tree (a starter scan): its whole sentence, then each clause. */
export function lessonOfTree(tree, { name = null } = {}) {
  const text = isObj(tree) ? said(tree, {}) : null
  if (!text) return { name, steps: [], refusal: 'UCT cannot put this formula into words yet, so it cannot explain it.' }
  return { name, steps: [{ kind: STEP.OUTPUT, key: 'value', title: name, text, unread: false }, ...partSteps(tree, {}, 'value')], refusal: null }
}
