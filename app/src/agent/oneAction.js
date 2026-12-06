// ── ONE ACTION ONLY on the instant path (12-06, scripted scorecard wa10) ─────────────────────────────────────────────────
//
// "rename Swing to Swing Trades and ping me if MSFT drops below 250": the whole-sentence instant reader of watchlist.rename read
// the rest of the sentence as the new name, and the alert was lost (the approval card even showed that name). The fast path
// takes a request only when it is wholly ONE action: when the free text an instant WRITE reading captured (a name, a title, a
// note) is cut by compound.js's own clause separator, and a piece after a cut reads as a request of its own, the reading is
// DECLINED (fastPath.js). A whole-sentence reading declined so is never split there either: the whole message goes to the
// planner (fastPath.swallowsRequest; compound.planCompound defers too).
//
// A piece is a request by readers that ALREADY exist — no new word list, no new phrase rule:
//   a request verb head                         nlm1/followups STARTS_REQUEST
//   the trader vocabulary, on 2+ content words  nlm1/capabilityIndex vocabularyHits ("ping me …", "chart it weekly")
//   the fast path's own phrases                 `read` (fastPath's exact parse, control words off: "candles")
// A plain name with "and" in it ("Rock and Roll", "Gaps and Breakouts") has no such piece and still takes the fast path; the
// name's FIRST piece is never read ("Open Range Breakouts"). A READ (`query`) is never narrowed. This only NARROWS what the
// instant path claims: it never claims anything new.

import { getCapability } from './capabilities'
import { CLAUSE_SEP } from './compound'
import { STARTS_REQUEST } from './nlm1/followups'
import { vocabularyHits, tokens } from './nlm1/capabilityIndex'

/** Does this instant op's captured free text hold a second request? `read(piece)` = the fast path's own exact reading. */
export function holdsAnotherRequest(op, read) {
  const cap = getCapability(op?.action)
  if (!cap || cap.query) return false
  return Object.values(op.args || {}).some((v) => {
    if (v !== String(v)) return false
    const parts = v.split(CLAUSE_SEP)
    for (let i = 2; i < parts.length; i += 2) {
      const piece = parts[i].trim()
      if (!piece) continue
      if (STARTS_REQUEST.test(piece)) return true
      if (tokens(piece).length > 1 && vocabularyHits(piece).terms.length) return true
      if (read(piece)) return true
    }
    return false
  })
}
