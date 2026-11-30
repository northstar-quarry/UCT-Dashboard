// app/src/components/chart/proof/phoneFit.js
//
// H15 (2026-11-29) - THE PROOF AND BACKTEST SECTIONS FIT A 390 PX PHONE.
//
// On the touch tier the chart legend's About page is a bottom sheet the width of the screen (`ContextPopover` ->
// `Sheet`), and these sections sit inside it. One rule set, read by every section (proof badges, the G7 backtest,
// the G8 variants and their walk-forward, G15's find more like this), so none of them can push the sheet wider than
// the phone: a box never wider than its parent and allowed to shrink in a flex or grid row; a long unbroken word
// (a ticker list, a reason with a path in it) breaks rather than overflows; a table divides the width it is given
// instead of growing to its longest cell.

/** A section's outer box. */
export const FIT_BOX = { boxSizing: 'border-box', minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere' }

/** A section's table: the columns share the box's width. */
export const FIT_TABLE = { tableLayout: 'fixed', maxWidth: '100%' }

/** A table cell: its text wraps inside the column. */
export const FIT_CELL = { overflowWrap: 'anywhere', minWidth: 0 }
