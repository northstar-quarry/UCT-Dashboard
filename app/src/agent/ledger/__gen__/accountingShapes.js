// ── M1 PR3 · GENERATED ACCOUNTING ROWS, described as SHAPES (design §5; PR1's __gen__/shapes.js generates the target/route rows) ─
//
// No AUDIT probe sentence is used: each row is built from the design's dimensions (board, clauses, joiners, the target
// method and op family per clause, the plan variant), as a row the way PR1's peekRow() exports it (step.outcome as
// finalized, step.saved), and the generator computes the template text every step must be said with from the shape.
//
// Variants (what the run did to the steps):
//   ideal              every step applied
//   one-op-dropped     one step's op never ran and nothing was recorded for it (a silent drop on master)
//   set-word-partial   G1/G2 SILENT-PARTIAL: a set word in a later clause; that clause's op never ran (no record)
//   split-drop         G1/G2 SILENT-PARTIAL: an instant split dropped one chart's op (its step has no evidence)
//   unsaved            one step on screen, NOT saved (S2)
//   refused / card     one step refused by a rail / waiting on a card
//   dependency         a producer refused; its consumer stopped (refused/dependency)
//   exclusion          a follow-up on an excluded chart (refused/excluded)
//   pane-multistep     the e2e class: preflight refuses, the repair drops a pane edit → its own unsupported step
//   stopped            a loop stopped: the steps after it were never started

export const BOARDS = [2, 3, 4, 'grid']
export const JOINERS = [' and ', ', then ', '; ']
const TARGET = {
  ticker: (i) => ['the NVDA chart', 'the AMD chart', 'the SPY chart', 'the QQQ chart'][i % 4],
  place: (i) => ['the left one', 'the right one', 'the top chart', 'the bottom chart'][i % 4],
  ordinal: (i) => ['the first chart', 'the second chart', 'the third chart', 'the fourth chart'][i % 4],
  click: () => 'this chart',
  pronoun: () => 'it',
  set: () => 'all of them',
  created: () => 'the new one',
}
const FAMILY = {
  timeframe: (t) => `make ${t} weekly`,
  symbol: (t) => `switch ${t} to TSLA`,
  indicator: (t) => `add RSI to ${t}`,
  pane: (t) => `move the RSI pane on ${t} to the top`,
  style: (t) => `make the 20 ema on ${t} green`,
}
export const METHODS = Object.keys(TARGET)
export const FAMILIES = Object.keys(FAMILY)
export const VARIANTS = ['ideal', 'one-op-dropped', 'set-word-partial', 'split-drop', 'unsaved', 'refused', 'card', 'dependency', 'exclusion', 'pane-multistep', 'stopped']

const out = (outcome, cause, kinds = []) => ({ outcome, cause, kinds })
const q = (w) => `“${w}”`

/** One generated row: { row, words, labels, expect: { summary, lines }, shape }. */
export function makeRow({ board, n, joiner, methods, families, variant, order = 'forward', at = 1 }) {
  const clauses = []
  for (let i = 0; i < n; i++) {
    const m = variant === 'set-word-partial' && i === n - 1 ? 'set' : methods[i % methods.length]
    clauses.push(FAMILY[families[i % families.length]](TARGET[m](i)))
  }
  if (order === 'reverse') clauses.reverse()
  const words = clauses.join(joiner)
  const steps = []
  let pos = 0
  clauses.forEach((c, i) => {
    const start = words.indexOf(c, pos)
    pos = start + c.length
    steps.push({ id: `s${i + 1}`, kind: 'write', span: { start, end: start + c.length }, spanSource: 'compound', actions: [], targets: [], depends_on: [], status: 'terminal', outcome: out('done', 'applied', ['applied']) })
  })
  const k = Math.min(at, n - 1)                       // the step the variant acts on (never the first, so a producer exists)
  const labels = new Map()
  const reasons = new Map()
  const exp = clauses.map(c => `Done: ${q(c)}.`)
  const s = steps[k]
  const want = { done: n, unsaved: 0, asked: 0, refused: 0, unsupported: 0 }
  const move = (to) => { want.done -= 1; want[to] += 1 }
  switch (variant) {
    case 'ideal': break
    case 'one-op-dropped': case 'set-word-partial': case 'split-drop':
      delete s.outcome; exp[k] = `Not done: ${q(clauses[k])} — I didn’t act on it.`; move('unsupported'); break
    case 'unsaved':
      s.saved = false; exp[k] = `On screen, NOT saved: ${q(clauses[k])}.`; move('unsaved'); break
    case 'refused':
      s.outcome = out('refused', 'rail', ['refused']); reasons.set(s.id, 'Chart (AMD) has nothing that matches “the 20”')
      exp[k] = `Not done: ${q(clauses[k])} — Chart (AMD) has nothing that matches “the 20”.`; move('refused'); break
    case 'card':
      s.outcome = out('asked', 'card', ['proposed']); s.status = 'waiting'; exp[k] = `Waiting for your approval: ${q(clauses[k])} (the card above).`; move('asked'); break
    case 'dependency': {
      const p = steps[k - 1]
      p.outcome = out('refused', 'rail', ['refused']); exp[k - 1] = `Not done: ${q(clauses[k - 1])} — it didn’t go through (see above).`; move('refused')
      s.outcome = out('refused', 'dependency', ['dependency-stopped']); s.depends_on = [{ step: p.id, field: 'done' }]
      exp[k] = `Not done: ${q(clauses[k])} — it needed ${q(clauses[k - 1])}, which didn’t go through.`; move('refused'); break
    }
    case 'exclusion': {
      // a follow-up step of its own (no words of its own: said by its plan label)
      const id = `s${n + 1}`
      steps.push({ id, kind: 'write', span: { start: 0, end: words.length }, spanSource: 'derived', actions: ['indicator.add'], targets: [], depends_on: [], status: 'terminal', outcome: out('refused', 'excluded', ['refused-excluded']) })
      labels.set(id, 'the change to Chart (AMD)')
      exp.push('Not done: the change to Chart (AMD) — it would have changed a chart you asked me to leave alone.'); want.refused += 1; break
    }
    case 'pane-multistep': {
      const id = `s${n + 1}`
      const line = 'Not done: one part of your request (pane move) — that pane is not on this chart.'
      steps.push({ id, kind: 'write', span: { start: 0, end: words.length }, spanSource: 'derived', actions: [], targets: [], depends_on: [], status: 'terminal', outcome: out('unsupported', 'repair-dropped', ['not-done']) })
      labels.set(id, line)
      exp.push(line); want.unsupported += 1; break
    }
    case 'stopped':
      for (let j = k; j < n; j++) {
        steps[j].outcome = j === k ? out('refused', 'failed', ['failed']) : out('refused', 'stopped', [])
        exp[j] = j === k ? `Not done: ${q(clauses[j])} — it didn’t go through (see above).` : `Not started: ${q(clauses[j])} — I stopped at an earlier step.`
        move('refused')
      }
      break
    default: throw new Error(variant)
  }
  const total = steps.length
  const all = want.done === total && !want.unsaved
  const parts = [`${want.done} of ${total} ${total === 1 ? 'step' : 'steps'} done`]
  if (want.unsaved) parts.push(`${want.unsaved} on screen but NOT saved`)
  if (want.asked) parts.push(`${want.asked} waiting for you`)
  if (want.refused) parts.push(`${want.refused} not done`)
  if (want.unsupported) parts.push(`${want.unsupported} I can’t do`)
  const summary = all ? `All ${total} steps done.` : `${parts.join(', ')}.`
  const row = { v: 1, id: `g-${variant}-${board}-${n}-${JOINERS.indexOf(joiner)}-${methods.join('.')}-${families.join('.')}-${order}`, mode: 'on', entry: 'send', at: 0, message: { len: words.length, h: '0' }, paths: ['fast'], steps, remainder: [], census: { pushes: {}, records: {}, unattributed: 0, late: 0 }, closed: false }
  return { row, words, labels, reasons, expect: { summary, lines: exp }, shape: { board, n, joiner, methods, families, variant, order } }
}

/** Every shape the generator crosses (deterministic, de-duplicated by row id). */
export function* shapes() {
  const seen = new Set()
  for (const variant of VARIANTS) {
    for (const board of BOARDS) {
      for (const n of [2, 3]) {
        if (board === 2 && n === 3 && variant === 'stopped') continue
        for (const joiner of JOINERS) {
          for (const order of ['forward', 'reverse']) {
            for (let mi = 0; mi < METHODS.length; mi++) {
              const methods = [METHODS[mi], METHODS[(mi + 1) % METHODS.length], METHODS[(mi + 2) % METHODS.length]]
              const families = [FAMILIES[mi % FAMILIES.length], FAMILIES[(mi + 1) % FAMILIES.length], FAMILIES[(mi + 3) % FAMILIES.length]]
              const g = makeRow({ board, n, joiner, methods, families, variant, order })
              if (seen.has(g.row.id)) continue
              seen.add(g.row.id)
              yield g
            }
          }
        }
      }
    }
  }
}
