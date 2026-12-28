// (owner 2026-12-27) The Flagged list is "Flagged List" everywhere — never "Flagged (<the member's name>)".
// Kept apart from useFlagged.js so a test that mocks the hook still gets the real name rule.
export const FLAGGED_LIST_LABEL = 'Flagged List'

// Every name the app itself has given the list ("Flagged", "Flagged List", "Flagged (<anyone>)") — as opposed to one
// the member chose — so a stored "Flagged (Name)" from before reads as "Flagged List", whoever it names.
export const isAutoFlaggedName = (name) => /^\s*flagged(\s+list)?(\s*\(.*\))?\s*$/i.test(String(name || ''))
