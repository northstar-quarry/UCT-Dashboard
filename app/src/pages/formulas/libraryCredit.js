// app/src/pages/formulas/libraryCredit.js
//
// ─── ⭐ G12 — CREDIT, THE REMIX CHAIN, AND WHAT "VERIFIED" MEANS ON A LIBRARY ENTRY ─────────────────────────────────
//
// Words only, read off what the server sent (`credit`, `remixed_from`) and what G10 measured (`proofBadges.proofOf`).
//
// ⛔ THE CREDIT IS THE OWNER'S OWN LINE, typed when they published (`POST /{id}/list` `{credit}`); the server never
//    sends a member id or a display name. No line is "published unnamed", never a guess.
// ⛔ A REMIX NAMES ITS SOURCE ONLY WHILE THE SOURCE IS LISTED. The server answers `{listed:false}` with no name for
//    anything else, and this says only that the source is not in the library.
// ⛔⛔ "VERIFIED" IS NEVER A BLANKET STAMP. `verifiedOf(proof)` lists exactly the proofs that MEASURED a pass, and names
//    each one that was not checked or did not pass. An entry with no passing measurement says nothing is verified.

import { VERDICT, PIT } from '../../components/chart/engine/proofBadges'

/** The entry's author line. */
export function creditLine(entry) {
  const c = entry && typeof entry.credit === 'string' ? entry.credit.trim() : ''
  return c ? `By ${c}` : 'Published unnamed by its author'
}

function stepWords(step) {
  if (!step || step.listed !== true || typeof step.name !== 'string' || !step.name) {
    return 'a member\'s indicator that is not in the library'
  }
  return step.credit ? `${step.name} by ${step.credit}` : `${step.name} (published unnamed)`
}

/** "Remixed from X by Y, itself remixed from ...", or null for an original. */
export function remixLine(entry) {
  const chain = entry && Array.isArray(entry.remixed_from) ? entry.remixed_from : []
  if (!chain.length) return null
  const [first, ...rest] = chain
  return `Remixed from ${stepWords(first)}${rest.map((s) => `, itself remixed from ${stepWords(s)}`).join('')}.`
}

/**
 * What the proofs MEASURED for `proof` (`proofOf(def)`): `{passed: string[], open: string[]}`.
 * `passed` holds only a proof that was checked and passed; everything else is in `open` with its state.
 */
export function verifiedOf(proof) {
  const passed = []
  const open = []
  const v = (proof && proof.verdict) || {}
  const pit = (proof && proof.pointInTime) || {}
  const r = (proof && proof.repaint) || {}
  if (v.kind === VERDICT.MATCHES_TV) passed.push('matches TradingView on a graded capture')
  else open.push(v.kind === VERDICT.NOT_YET ? 'it does not run yet' : 'not matched against TradingView')
  if (r.mode === 'non-repainting') passed.push('non-repainting')
  else open.push(r.mode === 'repaints' || r.mode === 'preview-repaints' ? `it ${r.mode === 'repaints' ? 'repaints' : 'repaints while the bar forms'}` : 'repainting not checked')
  if (pit.state === PIT.YES) passed.push('point-in-time')
  else open.push(pit.state === PIT.NO ? 'not point-in-time' : 'point-in-time not checked')
  return { passed, open }
}

/** The one sentence a library entry prints about what is verified. */
export function verifiedLine(proof) {
  const { passed, open } = verifiedOf(proof)
  const tail = open.length ? ` Not verified: ${open.join('; ')}.` : ''
  if (!passed.length) return `Nothing on this indicator is verified yet.${tail}`
  return `Verified, as measured: ${passed.join(', ')}.${tail}`
}
