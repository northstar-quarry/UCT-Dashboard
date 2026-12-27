// The service status pill's words (GET /api/support/status), worked out from the list the server sent and from
// nothing else.
//
// ⛔ NO PART IS NAMED HERE AND NONE IS COUNTED ON. The board has grown and shrunk (three lights that could never
// turn came off it on 2026-12-26), and the pill once read "All systems operational" over a list that could not know
// that. So the line speaks for the parts that are listed and no more, and the server's own `label` is not printed:
// an older server's label can say more than its list does.

const WORKING = 'operational'

/** The parts the server listed, as { name, status, detail }. An entry with no name is left out. */
export function listedParts(status) {
  const list = Array.isArray(status?.components) ? status.components : []
  return list
    .filter((part) => part && typeof part.name === 'string' && part.name.trim())
    .map((part) => ({
      name: part.name.trim(),
      status: typeof part.status === 'string' ? part.status : '',
      detail: typeof part.detail === 'string' ? part.detail.trim() : '',
    }))
}

/** Only the server's own word for "working" counts as working: a status this page has never seen is not good news. */
export const partWorks = (part) => part.status === WORKING

/** 'good' | 'warn' | 'bad' for one status word. */
export const statusTone = (word) => (word === WORKING ? 'good' : word === 'degraded' ? 'warn' : 'bad')

/** A part's name inside a sentence: "Chart bars" reads "chart bars", while a name that starts with capitals of its own
 *  ("UCT 20") is left as it is. */
const inLine = (name) => (/^[A-Z][a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name)

const joined = (names, last) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} ${last} ${names[names.length - 1]}`)

/**
 * The pill: { line, tone }, or null when there is nothing it can say (no answer, or nothing listed and nothing wrong).
 *   something listed is not working   "Trouble with Alerts" (one or two by name, more by their number)
 *   everything listed is working      "No problems with Charts or Alerts" (up to three by name, more by their number)
 *   nothing listed                    silent, unless the server's overall word says something is wrong
 */
export function statusSummary(status) {
  if (!status || typeof status !== 'object') return null
  const parts = listedParts(status)
  const down = parts.filter((part) => !partWorks(part))
  if (down.length > 0) {
    const tone = down.some((part) => statusTone(part.status) === 'bad') ? 'bad' : 'warn'
    const line = down.length <= 2
      ? `Trouble with ${joined(down.map((part) => inLine(part.name)), 'and')}`
      : `Trouble with ${down.length} parts of the service`
    return { line, tone }
  }
  // every listed part works, but the server's overall word disagrees: it knows something its list does not show
  const overall = typeof status.status === 'string' && status.status ? status.status : WORKING
  if (overall !== WORKING) return { line: 'We are looking into a problem', tone: statusTone(overall) }
  if (parts.length === 0) return null
  const line = parts.length <= 3
    ? `No problems with ${joined(parts.map((part) => inLine(part.name)), 'or')}`
    : `No problems in the ${parts.length} parts we check`
  return { line, tone: 'good' }
}
