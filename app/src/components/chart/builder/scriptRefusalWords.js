// app/src/components/chart/builder/scriptRefusalWords.js
//
// ⭐⭐ (2026-12-12) WHAT A MEMBER READS WHEN A SCRIPT CANNOT BE READ. The engine's refusals are also its work notes: "TO UNBLOCK: ..."
// and the whole list of its functions are for whoever extends it, and both were shown to members, in red. The refusal itself is
// unchanged (rails and telemetry read it); only what is put on screen passes through here.
import { withoutGuardIds } from '../engine/ast/guardIdText'

const FOR_US = /\s*(?:⭐\s*)?(?:TO UNBLOCK\b|This table declares (?=\w+, )|This grammar declares (?=\w+, ))[\s\S]*$/

export function refusalWords(message) {
  const said = withoutGuardIds(String(message == null ? '' : message)).replace(FOR_US, '')
    .replace(/this Pine function maps to nothing the engine grammar declares\s*[—:-]\s*/i, 'UCT doesn’t have this Pine function: ')
    .replace(/\bthe bounded accumulator\b/gi, 'a single formula').trim()
  return said || 'UCT can’t read this part of the script yet.'
}

/** The reason in one line, for beside a grey button: its first sentence, or where to find it when that is long. */
export function refusedBecause(message) {
  const first = (refusalWords(message).match(/^[\s\S]*?[.!?](?=\s|$)/) || [refusalWords(message)])[0].replace(/`/g, '').trim()
  return first.length <= 150 ? `Can’t be drawn yet: ${first}` : 'UCT can’t draw this script yet. The reason is under the code.'
}
