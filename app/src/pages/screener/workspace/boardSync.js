// One member's boards in two windows (the desktop app beside a browser, a page on each screen). Each window reads the
// boards once and keeps its own copy, so a window that wrote its copy whole would undo what the other had saved since: a
// board made there was gone. So a window sends what IT changed, laid over what the server holds now.
import { merge3 } from '../../../lib/jsonMerge3'
import { DELETED, LAST, MAX_DELETED, asWritten, cleanState } from './boardModel'

const READ_MS = 4000
// What this window has in front of the member. Another window's save never changes it here.
const OWN = ['symbols', 'windows', LAST]

/** A stored value as boards, or null when there is none or it cannot be read (never the stand-in boards). */
export function readBoards(raw, types) {
  let v = raw
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { return null } }
  return cleanState(v, types)
}

/** What the server holds for `key` this moment, or null when it did not say. */
export async function askSaved(key) {
  try {
    const r = await fetch(`/api/auth/preferences?keys=${key}`, { signal: AbortSignal.timeout(READ_MS) })
    return (r.ok && (await r.json())?.[key]) || null
  } catch { return null }
}

const order = s => s.boards.map(b => b.id)

/** `ours`' changes since `base`, laid over `theirs`. A board changed on one side outlives its removal on the other. */
export function mergeBoards(base, ours, theirs) {
  const m = theirs ? merge3(base, ours, theirs) : ours
  if (m === ours || m === theirs) return m
  // The merge keeps their order; ours when it is what we changed.
  const had = order(base), have = order(ours)
  const moved = had.filter(id => have.includes(id)).join() !== have.filter(id => had.includes(id)).join()
  const at = b => { const i = have.indexOf(b.id); return i < 0 ? have.length : i }
  const boards = moved ? [...m.boards].sort((a, b) => at(a) - at(b)) : m.boards
  // Deleted on either side: both can be brought back.
  const gone = new Map()
  for (const d of [...(ours.settings[DELETED] || []), ...(theirs.settings[DELETED] || [])]) {
    if (d?.board?.id && !gone.has(d.board.id) && !boards.some(b => b.id === d.board.id)) gone.set(d.board.id, d)
  }
  const settings = { ...m.settings }
  delete settings[DELETED]
  if (gone.size) settings[DELETED] = [...gone.values()].sort((a, b) => b.at - a.at).slice(0, MAX_DELETED)
  return { ...m, boards, settings }
}

/** `saved` as this window shows it: the board in front stays in front, and its widgets keep what they have open. */
export function shownHere(saved, now) {
  const boardId = saved.boards.some(b => b.id === now.boardId) ? now.boardId : saved.boardId
  const here = now.boards.find(b => b.id === boardId)
  const settings = { ...saved.settings }
  for (const key of OWN) if (now.settings[key] === undefined) delete settings[key]; else settings[key] = now.settings[key]
  return { boardId, boards: saved.boards.map(b => (here && b.id === boardId ? asWritten(b, here) : b)), settings }
}
