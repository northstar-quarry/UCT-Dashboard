// ⭐ CENSUS-CAUSE — the census row's structured cause fields (`coverageMapDoorCensus.measure.test.js`):
// identifiers only, so a row can say WHY without carrying a script's prose or source.
import { causeSubject } from './pine'

/** ⭐ CENSUS-CAUSE — a refusal's structured cause, identifiers only: the code its deciding site
 *  stamped (`PineRefusal.withCause`), else its guard; the subject that site named, else the
 *  refusal's own token when that is an identifier (`causeSubject`), else null. Never the message. */
export function causeOf(r) {
  const x = r || {}
  const token = x.token != null ? x.token : (x.at && x.at.token != null ? x.at.token : null)
  return { cause: x.cause || x.guard || null, subject: causeSubject(x.subject) || causeSubject(token) }
}

/** ⭐ CENSUS-CAUSE — the translation's structured drops (`objectDiagnostics.dropCauses`), re-cut to
 *  identifiers here too: a census row never carries a field that could quote a script. */
export function dropCausesOf(diag) {
  return ((diag && diag.dropCauses) || []).slice(0, 60).map((e) => ({
    op: causeSubject(e.op), line: Number.isInteger(e.line) ? e.line : null,
    guard: causeSubject(e.guard), cause: causeSubject(e.cause) || causeSubject(e.guard), subject: causeSubject(e.subject),
  }))
}
