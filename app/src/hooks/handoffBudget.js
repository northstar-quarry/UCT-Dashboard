// ⚠️ A HANG GUARD, NOT A LATENCY BUDGET. `prepareForDisplay` settles on success
// and on failure, so this only fires when a request never settles at all.
// Deliberately generous: firing it early would race a slow-but-healthy prepare
// and reintroduce the blind commit it exists to prevent.
// A leaf module (no imports) so the bars hook can share the number without importing a UI hook: a test that mocks
// useSymbolHandoff must not take the timeframe hold's bound away with it (#3033 review).
export const HANDOFF_HANG_MS = 4000
/** (#3034) past the guard, how long a cover asked (or still out) at the guard's last look may still hold the previous chart. */
export const HANG_COVER_GRACE_MS = 1500
/** ⛔ (2026-12-09, the miss ledger: 30 of 32 'hang' commits came 5-350 ms after their click) THE CHAIN BOUND NEVER FORCES A
 *  YOUNG SWITCH. A run of requests a chart left unshown ends 4 s after its first (useSymbolHandoff `unshownSinceRef`, the
 *  W/M arrow freeze of 11-28), but a switch younger than this is never forced by it: a forced commit skips the cover check,
 *  and a member clicking rows 120-320 ms apart had every new row forced at 0 ms. Its own guard is HANDOFF_HANG_MS. */
export const CHAIN_MIN_OWN_MS = 1000
/** (2026-12-10) how many times one switch held on its newest closed bar may ask for it again (prefetch recheckBehind). */
export const RECHECK_MAX = 4
/** The longest a switch waits for its panes' server columns before it commits anyway. */
export const COLUMNS_WAIT_MS = 300
/** ⛔ (review of #3034) the linked group's round bound is DERIVED: past the slowest member's own (the hang guard, the cover
 *  grace, the panes' columns) plus a margin, so a member in its cover grace never lets its siblings show alone. */
export const GROUP_HANG_MARGIN_MS = 200
export const GROUP_HANG_MS = HANDOFF_HANG_MS + HANG_COVER_GRACE_MS + COLUMNS_WAIT_MS + GROUP_HANG_MARGIN_MS
