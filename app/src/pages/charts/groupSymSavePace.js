// app/src/pages/charts/groupSymSavePace.js
//
// ─── WHEN THE CHARTS BOARD SAVES THE LINKED TICKER TO THE ACCOUNT ────────────
//
// The ticker a colour group is on changes on screen at once; saving it (so a refresh or
// another device opens on the same symbol) is a POST /api/auth/preferences.
//
// ⚰️ MEASURED ON PRODUCTION 2026-11-14 (bench member, 40 charts at 0.7 s each): one save
// per chart, 38 in a 40-chart scan. Each took the server 0.17 s when calm and 0.7 to 2.1 s
// in the minutes after a restart (max 8.7 s), all for symbols the member had already left.
//
//   - a PICK (a change with no other change just before it) is saved `GROUP_SAVE_MS` later,
//     exactly as before;
//   - a SCAN (changes less than `GROUP_SCAN_GAP_MS` apart) is saved ONCE, `GROUP_SCAN_SAVE_MS`
//     after the last change: the symbol the member stopped on.
//
// Leaving the board, or the page going away (`pagehide`), saves a pending symbol at once.
// So a scan of forty charts is two saves (its first chart, and where it stopped), not forty.

/** A pick is saved this long after it. */
export const GROUP_SAVE_MS = 400
/** Changes closer together than this are a member scanning, not picking. */
export const GROUP_SCAN_GAP_MS = 1500
/** A scan is saved once, this long after its last change. */
export const GROUP_SCAN_SAVE_MS = 1500

// ─── NEVER INSIDE A PRESS ────────────────────────────────────────────────────
// ⛔ (2026-12-02, key-task census of the owner board: the linked-ticker save's timer started a 227 ms task inside a
// press, the layout save's a 57 ms one) A SAVE OF THE BOARD TO THE ACCOUNT WAITS FOR THE MEMBER'S HANDS. The timer's
// own work is small; what follows it is not: the write is an optimistic update of the preferences cache, and every
// reader of the preferences on the page renders again. A save whose time comes within SAVE_INPUT_QUIET_MS of a key, a
// pointer press, the wheel or a typed character waits until that long has passed since the last one,
// SAVE_INPUT_HOLD_MAX_MS at most. Every flush (leaving the board, the page going away, a layout switch) still clears
// the timer in `ref` and writes at once: the timer in `ref` is always the one that is armed.

/** A board save never starts within this long after an input. */
export const SAVE_INPUT_QUIET_MS = 300
/** ...and is never held longer than this past its own time by inputs. */
export const SAVE_INPUT_HOLD_MAX_MS = 3000

/**
 * Arm `fn` in `ref.current` (a timer id, as setTimeout's): `ms` from now, then once input has been quiet.
 * `lastInput`: () => ms of the page's last input (Date.now clock; -Infinity: none).
 */
export function armQuietSave(ref, fn, ms, lastInput, { now = Date.now, setT = setTimeout } = {}) {
  const due = now() + ms
  try { lastInput() } catch { /* read below */ }   // (the press clock starts on its first read: before the wait, never after it)
  const fire = () => {
    let last = -Infinity
    try { last = lastInput() } catch { last = -Infinity }
    if (last > now()) last = -Infinity   // (a clock set back: an input "in the future" holds nothing)
    const left = last + SAVE_INPUT_QUIET_MS - now()
    const room = due + SAVE_INPUT_HOLD_MAX_MS - now()   // (review of #3717) the bound is exact: never armed past it
    if (left > 0 && room > 0) { ref.current = setT(fire, Math.min(left, SAVE_INPUT_QUIET_MS, room)); return }
    fn()
  }
  ref.current = setT(fire, ms)
}
