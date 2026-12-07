// ── M1 PR3: THE ACCOUNTING BLOCK'S WORDS (M1-D12) ──────────────────────────────────────────────────────────────────────
//
// Fixed templates only (never model text): ONE summary line, then one line per step saying which of the four outcomes it
// ended as, with the member's OWN words taken from the step's span over the typed message at render time. Pure.
// S2: a step on screen but NOT saved is always said with the "on screen, NOT saved" template, and a block that holds one
// never says "All N steps done" (nor any line that reads as done for it).

const words = (text, span) => {
  if (!span || typeof text !== 'string') return null
  const w = text.slice(span.start, span.end).trim().replace(/[,;.!?]+$/, '')
  return w || null
}
const q = (w) => `“${w}”`

// what a producer came to, said in the dependency template ("…, which didn't go through")
function depSaid(dep) {
  const o = dep?.outcome || {}
  if (o.outcome === 'done' && o.saved === false) return 'is on your screen but wasn’t saved'
  if (o.outcome === 'done') return 'found nothing'          // done, yet the stop fired: its result held no rows
  if (o.outcome === 'asked') return 'is still waiting for you'
  if (o.outcome === 'unsupported') return o.cause === 'data-unavailable' ? 'couldn’t get its data' : 'isn’t something I can do'
  return 'didn’t go through'
}

// a step is said by its own words; one without a span (a follow-up, a part the loop never started) — or the whole-message
// step of a request whose parts were split off — by its label (the plan's own description), else "that step"
function said(line, text, row, labels) {
  const st = (row?.steps || []).find(s => s.id === line.step)
  const label = labels?.get?.(line.step) || null
  // (PR1 gives a step seeded with no span the whole message's span: a step's OWN words are only a compound clause's)
  if (label && (!line.span || st?.spanSource !== 'compound')) return label
  const w = words(text, line.span)
  return w ? q(w) : label || 'that step'
}

/** One step's line, from its template. `line` is from accountingBlock; `row` gives the dep's words; `labels` (optional)
 *  Map(stepId → label) for steps with no span of their own. */
export function lineText(line, text, row, labels = null, reasons = null) {
  const it = said(line, text, row, labels)
  const why = String(reasons?.get?.(line.step) || '').trim().replace(/[.]+$/, '')
  switch (line.template) {
    case 'done': return `Done: ${it}.`
    case 'done-partial': return `Done, with partial data: ${it}.`
    case 'done-stale': return `Done, with data that may be out of date: ${it}.`
    case 'done-answered': return `Answered: ${it}.`
    case 'done-unsaved': return `On screen, NOT saved: ${it}.`
    case 'asked-card': return `Waiting for your approval: ${it} (the card above).`
    case 'asked-question': return `Waiting for your answer: ${it}.`
    case 'refused-dependency': {
      const dep = (row?.steps || []).find(s => s.id === line.dep) || null
      const dw = dep ? said({ step: dep.id, span: dep.span }, text, row, labels) : null
      return dw && dw !== 'that step' ? `Not done: ${it} — it needed ${dw}, which ${depSaid(dep)}.` : `Not done: ${it} — the step it needed didn’t finish.`
    }
    case 'refused-excluded': return `Not done: ${it} — it would have changed a chart you asked me to leave alone.`
    case 'refused-stopped': return `Not started: ${it} — I stopped at an earlier step.`
    case 'refused-cancelled': return `Not done: ${it} — you cancelled it.`
    case 'refused-taken-back': return `Taken back: ${it} — the request did not go through as a whole, so I undid it.`
    // (PR1 rev 6: abandon() — the panel unmounted mid-request. No block is ever pushed for such a row (the panel that would
    // show it is gone); the template exists so the shadow report and any later reader name it, never as done)
    case 'refused-abandoned': return `Not finished: ${it} — the panel closed before it ran.`
    case 'refused-limit': return `Not done: ${it} — it was too big for one request.`
    case 'refused': return why ? `Not done: ${it} — ${why}.` : `Not done: ${it} — it didn’t go through (see above).`
    case 'unsupported': if (/^Not done:/.test(it)) return /[.!]$/.test(it) ? it : `${it}.`; return `Not done: ${it} — UCT Agent can’t do that.`
    case 'unsupported-data': return `Not done: ${it} — that data isn’t available.`
    case 'not-acted-on': return `Not done: ${it} — I didn’t act on it.`
    case 'not-planned': return `Not done: ${it} — no change was planned for it.`      // PR-A: a plan the model left empty
    case 'partial-planned': return `Not done: ${it} — not every part of it was planned.`      // PR-B: fewer changes planned than declared
    default: return `Not done: ${it} — UCT Agent can’t do that.`
  }
}

/** The ONE summary line, from the S2-correct counts. */
export function summaryText(block) {
  const c = block?.counts || {}
  const n = (block?.lines || []).length
  const allDone = n > 0 && c.done === n && !c.unsaved
  if (allDone && !block.remainder?.length) return n === 1 ? 'Done.' : `All ${n} steps done.`
  const parts = [`${c.done || 0} of ${n} ${n === 1 ? 'step' : 'steps'} done`]
  if (c.unsaved) parts.push(`${c.unsaved} on screen but NOT saved`)
  if (c.asked) parts.push(`${c.asked} waiting for you`)
  if (c.refused) parts.push(`${c.refused} not done`)
  if (c.unsupported) parts.push(`${c.unsupported} I can’t do`)
  return `${parts.join(', ')}.`
}

/** The remainder line: "Not acted on: “…”" (report-only). */
export function remainderText(block, text) {
  const ws = (block?.remainder || []).map(sp => words(text, sp)).filter(Boolean)
  return ws.length ? `Not acted on: ${ws.map(q).join(', ')}.` : null
}

/** → { summary, lines } — what case 'accounting' renders (AgentPanel.jsx), and its plain text for the transcript. */
export function accountingView(block, text, row = null, labels = null, reasons = null) {
  if (!block) return null
  const lines = block.lines.map(l => lineText(l, text, row, labels, reasons))
  const rem = remainderText(block, text)
  if (rem) lines.push(rem)
  const summary = summaryText(block)
  return { summary, lines, text: [summary, ...lines].join('\n') }
}
