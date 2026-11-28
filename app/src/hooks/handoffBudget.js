// ⚠️ A HANG GUARD, NOT A LATENCY BUDGET. `prepareForDisplay` settles on success
// and on failure, so this only fires when a request never settles at all.
// Deliberately generous: firing it early would race a slow-but-healthy prepare
// and reintroduce the blind commit it exists to prevent.
// A leaf module (no imports) so the bars hook can share the number without importing a UI hook: a test that mocks
// useSymbolHandoff must not take the timeframe hold's bound away with it (#3033 review).
export const HANDOFF_HANG_MS = 4000
/** (#3034) past the guard, how long a cover asked (or still out) at the guard's last look may still hold the previous chart. */
export const HANG_COVER_GRACE_MS = 1500
/** The longest a switch waits for its panes' server columns before it commits anyway. */
export const COLUMNS_WAIT_MS = 300
/** ⛔ (review of #3034) the linked group's round bound is DERIVED: past the slowest member's own (the hang guard, the cover
 *  grace, the panes' columns) plus a margin, so a member in its cover grace never lets its siblings show alone. */
export const GROUP_HANG_MARGIN_MS = 200
export const GROUP_HANG_MS = HANDOFF_HANG_MS + HANG_COVER_GRACE_MS + COLUMNS_WAIT_MS + GROUP_HANG_MARGIN_MS
