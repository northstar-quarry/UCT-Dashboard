// app/src/components/chart/builder/studio/chartLook.js
//
// ─── ⭐⭐ (2027-01-02) THE FINISHED INDICATOR IS LOOKED AT, ONCE, AS THE MEMBER SEES IT ───
//
// A program that runs can still draw a blank pane, a strip with holes or a table that says n/a, and nothing that reads
// its numbers sees that. Once the answer is drawn on the chart this takes a picture of THAT chart and asks the door
// (`authoring/lookClient.js` -> `api/services/door_look.py`) whether what was asked for is there.
//
//   * nothing wrong            nothing is said and nothing changes;
//   * words that are not true  the reply on the card is corrected;
//   * a fault of the build     ONE repair, through the same door as any refused program, drawn as the next version. It is
//                              looked at too: kept only when that look is clean or clearly better, else the first version
//                              is put back. Either way the card says so, and "Undo" brings the first version back.
//
// ⛔ THE MEMBER NEVER WAITS FOR IT: the answer is on the chart and every button works meanwhile. Anything they do (a
// message, Undo, Add to chart, closing the panel) ends the look, and the version they have stays.
// ⛔ ONLY THE CHART, AND NEVER THEIR ACCOUNT: the picture is of the chart's own element, its amounts masked by the report
// picture's own mask; a chart that draws the member's trades or a position is not pictured at all.
// ⛔ The server says when (`look` on the answer): off there, this does nothing.
import { askLook } from '../authoring/lookClient'

export const LOOKING_LINE = 'Checking how it looks on your chart…'
export const MENDING_LINE = 'Something did not come out right. Fixing it…'
export const PUT_BACK_LINE = 'I tried a fix for something I saw on the chart, but it was not better, so your version is back as it was.'
export const UNDO_FIX = 'Undo this fix'

/** How long a chart is waited for, and how long it must have been still before it is pictured. */
export const LOOK_WAIT = Object.freeze({ EVERY_MS: 400, STILL_MS: 1200, MOST_MS: 25_000, MIN_WIDTH: 360 })

const PLOT = '[data-guide="chart.plot"]'
const PRIVATE = '[data-report-amounts], [data-private], [data-private-chart], [data-report-private]'

/** Licensed text a program may print on the chart (`door_look._LICENSED`, the same words). */
const LICENSED = /headline|transcript|\bnews\b/i

/** True when any program drawn on this chart, not only the one being built, may print licensed text. What cannot be read counts. */
export function printsLicensedText(chart) {
  try {
    const runs = chart && typeof chart.scriptRuns === 'function' ? chart.scriptRuns() || [] : []
    return runs.some((r) => {
      const def = r.registry && typeof r.registry.getDefinition === 'function' ? r.registry.getDefinition(r.defId) : null
      const text = [r.said && r.said.source, def && def.compute && def.compute.source].filter((t) => typeof t === 'string' && t)
      return !text.length || text.some((t) => LICENSED.test(t))
    })
  } catch {
    return true
  }
}

/** The chart's own element (the plot, its legend, tables and notes), or null when it may not be pictured. */
export function chartElement(anchor) {
  if (!anchor || typeof anchor.querySelector !== 'function') return null
  const plot = typeof anchor.matches === 'function' && anchor.matches(PLOT) ? anchor : anchor.querySelector(PLOT)
  const el = plot && plot.parentElement
  if (!el || el.closest(PRIVATE) || el.querySelector(PRIVATE)) return null
  const r = el.getBoundingClientRect()
  return r.width >= LOOK_WAIT.MIN_WIDTH && r.height > 120 ? el : null
}

const base64Of = (blob) => new Promise((resolve) => {
  const reader = new FileReader()
  reader.onload = () => { const s = String(reader.result || ''); resolve(s.slice(s.indexOf(',') + 1) || null) }
  reader.onerror = () => resolve(null)
  reader.readAsDataURL(blob)
})
const pause = (ms, signal) => new Promise((resolve) => {
  const id = setTimeout(resolve, ms)
  if (signal) signal.addEventListener('abort', () => { clearTimeout(id); resolve() }, { once: true })
})

/**
 * The picture of the chart once `source` is drawn on it and has been still for a moment: `{media_type, data, missing}`, or
 * null (not drawn in time, not drawn at all, hidden tab, private chart, a browser that cannot). `readNotes` is the dock's own
 * asker of the chart (`jsInspection.readNotesOf`): what is pending, and what this chart could not give the program.
 * `chartOf` is the chart itself, for what else is drawn on it.
 */
export async function seeChart({ source, anchorOf, readNotes, chartOf = () => null, signal = null, shoot = null, wait = LOOK_WAIT, hidden = () => document.visibilityState === 'hidden' }) {
  const end = Date.now() + wait.MOST_MS
  let stillFrom = null
  let missing = []
  for (;;) {
    await pause(wait.EVERY_MS, signal)
    if ((signal && signal.aborted) || Date.now() > end) return null
    if (hidden()) { stillFrom = null; continue }          // a hidden tab draws nothing new
    let got = null
    try { got = await readNotes(source) } catch { got = null }
    if (!got || got.pending) { stillFrom = null; continue }
    if (got.notDrawn) return null                         // the chart's own sentence is on the card already
    missing = Array.isArray(got.notes) ? got.notes : []
    if (stillFrom === null) { stillFrom = Date.now(); continue }
    if (Date.now() - stillFrom >= wait.STILL_MS) break
  }
  const el = chartElement(anchorOf())
  if (!el || printsLicensedText(chartOf())) return null
  const take = shoot || (await import('../../../help/shot/pageShot')).takePageShot
  const shot = await take({ only: el, hideAmounts: true, signal, patient: true })
  if (!shot || !shot.ok) return null
  const data = await base64Of(shot.blob)
  return data ? { media_type: shot.type, data, missing } : null
}

/**
 * One look and what follows from it. Every step asks `live()` first: false (the member moved on) ends it with nothing changed.
 * @param job   `{source, reply, message, turns, chart, followUp}`, the answer as it was drawn
 * @param deps  `see(source)` the picture · `ask(what)` the look · `mend(faults)` the repaired answer, settled on this chart
 *              (`{entry, source}` or null) · `show(entry)` draws and says it · `correct(reply)` · `putBack()` · `stage(line|null)`
 * @returns what it came to: 'unseen' | 'clean' | 'reply' | 'not_mended' | 'fixed' | 'put_back' | 'ended'
 */
export async function runLook(job, { see, ask = askLook, mend, show, correct, putBack, stage = () => {}, live = () => true }) {
  try {
    stage(LOOKING_LINE)
    const image = await see(job.source)
    if (!live()) return 'ended'
    if (!image) return 'unseen'
    const first = await ask({ ...job, image, missing: image.missing })
    if (!live()) return 'ended'
    if (!first) return 'unseen'
    if (!first.repair.length) {
      if (first.reply) { correct(job.source, first.reply); return 'reply' }
      return 'clean'
    }
    stage(MENDING_LINE)
    const fixed = await mend(first.repair)
    if (!live()) return 'ended'
    if (!fixed || fixed.source === job.source) return 'not_mended'
    show(fixed.entry)
    stage(LOOKING_LINE)
    const again = await see(fixed.source)
    if (!live()) return 'ended'
    const second = image && again ? await ask({ ...job, source: fixed.source, reply: fixed.entry.said, image: again, missing: again.missing, after: first.repair }) : null
    if (!live()) return 'ended'
    if (second && second.keep) {
      if (second.reply) correct(fixed.source, second.reply)
      return 'fixed'
    }
    putBack()
    return 'put_back'
  } finally {
    stage(null)
  }
}
