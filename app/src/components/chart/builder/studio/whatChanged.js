// app/src/components/chart/builder/studio/whatChanged.js
//
// WHAT A FOLLOW-UP CHANGED, READ OFF THE INDICATOR ITSELF (member-experience audit 2026-12-21, item 23).
//
// After a follow-up the reply is the assistant's words: it may say a setting "is now" a value it already had, or
// not confirm the change that was asked for. The studio showed the new rule and no before and after. This file
// compares the indicator before the turn with the indicator after it, and says only what that comparison shows:
//
//   * a setting whose value changed, with both values;
//   * a setting that is new, or that is gone;
//   * something drawn that is new, or that is no longer drawn.
//
// ⛔ NOTHING ELSE IS SAID, AND NOTHING IS GUESSED. A change these three do not show (a rule reworded, a comparison
// turned round, a colour) gets no line: an empty answer is said as nothing, never as "nothing changed". The two
// indicators must be the same kind (two formulas, or two JavaScript programs); a formula written again as a program
// is another indicator, and comparing their settings would report every one as new.
//
// A formula's settings are derived from its tree (`derivedSettings.settingsOf`), so a setting has no identity that
// survives an edit: adding a condition moves the others. They are paired in this order: same name and value (not
// changed, wherever it sits), then the same place, then a name left once on each side. What is still unpaired was
// added or removed.
import { settingsOf } from '../authoring/derivedSettings'
import { outputNamer } from '../authoring/readback'
import { plainSetting, plainText } from './plainWords'

export { changedLine, CHANGED_MAX } from './changedWords'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const kindOf = (def) => (isObj(def) && isObj(def.compute) ? (def.compute.kind === 'script' ? 'js' : def.compute.kind === 'runtime' ? 'pine' : 'formula') : null)
const said = (v) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '')

/** The settings and the drawn things of one indicator, as `{settings: [{id, name, value}], outputs: [{key, name}]}`. */
export function partsOf(def, { tf = 'D' } = {}) {
  const kind = kindOf(def)
  if (!kind) return null
  const nameOf = outputNamer(def)
  const outputs = (Array.isArray(def.plots) ? def.plots : []).filter((p) => p && typeof p.key === 'string' && p.style !== 'hlines')
    .map((p) => ({ key: p.key, name: plainText(nameOf(p.key)) || p.key }))
  const settings = kind === 'formula'
    ? settingsOf(def).map((s) => ({ id: s.id, name: plainSetting(s, { tf }).name, value: said(s.value) }))
    // a program's own declared settings; a colour has no value a member reads, so its change is not said
    : (Array.isArray(def.inputs) ? def.inputs : []).filter((i) => i && typeof i.key === 'string' && i.type !== 'color')
      .map((i) => ({ id: i.key, name: plainText(i.label || i.key) || i.key, value: said(i.default) }))
  return { kind, settings, outputs }
}

/**
 * What differs between the indicator before a turn and after it, or null when the two cannot be compared or nothing
 * of the three kinds differs.
 * @returns {{settings: {changed: {name, from, to}[], added: {name, value}[], removed: {name}[]}, outputs: {added: string[], removed: string[]}} | null}
 */
export function whatChanged(before, after, ctx = {}) {
  const b = partsOf(before, ctx)
  const a = partsOf(after, ctx)
  if (!b || !a || b.kind !== a.kind) return null
  let was = [...b.settings]
  let now = [...a.settings]
  const pair = (same) => {
    const pairs = []
    for (const x of [...was]) {
      const y = now.find((n) => same(x, n))
      if (!y) continue
      pairs.push([x, y])
      was = was.filter((s) => s !== x)
      now = now.filter((s) => s !== y)
    }
    return pairs
  }
  pair((x, y) => x.name === y.name && x.value === y.value)                    // not changed, wherever it sits now
  const moved = [
    ...pair((x, y) => x.id === y.id && x.name === y.name),                      // the same place, another value
    ...pair((x, y) => x.name === y.name && was.filter((s) => s.name === x.name).length === 1 && now.filter((s) => s.name === y.name).length === 1),
  ]
  const keysBefore = new Set(b.outputs.map((o) => o.key))
  const keysAfter = new Set(a.outputs.map((o) => o.key))
  const out = {
    settings: {
      changed: moved.map(([x, y]) => ({ name: y.name, from: x.value, to: y.value })),
      added: now.map((s) => ({ name: s.name, value: s.value })),
      removed: was.map((s) => ({ name: s.name })),
    },
    outputs: {
      added: a.outputs.filter((o) => !keysBefore.has(o.key)).map((o) => o.name),
      removed: b.outputs.filter((o) => !keysAfter.has(o.key)).map((o) => o.name),
    },
  }
  const any = out.settings.changed.length + out.settings.added.length + out.settings.removed.length + out.outputs.added.length + out.outputs.removed.length
  return any ? out : null
}

/** The JavaScript indicator a follow-up was changing: the conversation's entry that holds that very program, else the
 *  saved indicator the studio opened on it. null when neither holds it. */
export function priorProgram(transcript, script, openDef = null) {
  if (!script || script.lane !== 'js' || typeof script.source !== 'string') return null
  const list = Array.isArray(transcript) ? transcript : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const js = list[i] && list[i].kind === 'script-js' ? list[i].jsScript : null
    if (js && js.definition && js.source === script.source) return js.definition
  }
  return isObj(openDef) && isObj(openDef.compute) && openDef.compute.kind === 'script' && openDef.compute.source === script.source ? openDef : null
}

/**
 * One turn's outcome (`authoringSession.modelTurn`) with what it changed written on the entry that shows it
 * (`entry.changed`). Only a follow-up carries one: a change of the formula on the bench made by asking (never a
 * settings field, a chip or Undo, which say what they did themselves), or a JavaScript program written again from the
 * one before it. Anything else comes back as it was given.
 */
export function withWhatChanged(out, { before = null, priorJs = null, tf = 'D' } = {}) {
  if (!out || !Array.isArray(out.entries)) return out
  const after = out.state && out.state.working
  const entries = out.entries.map((e) => {
    if (!e || e.role !== 'uct') return e
    let diff = null
    if (e.kind === 'patched' && !e.bySetting && before && after) diff = whatChanged(before, after, { tf })
    else if (e.kind === 'script-js' && priorJs && e.jsScript && e.jsScript.runs && e.jsScript.definition && !e.jsScript.companion) {
      diff = whatChanged(priorJs, e.jsScript.definition, { tf })
    }
    return diff ? { ...e, changed: diff } : e
  })
  return { ...out, entries }
}
