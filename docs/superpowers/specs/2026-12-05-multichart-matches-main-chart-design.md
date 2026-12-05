# Multi chart cells match the main chart (design, short)

Owner 2026-12-04/05: "make them unanimous through all of our charts and use the normal settings
and everything that the user has on their main layout just adjusted for size". Picks: 1a (every
cell always follows the main chart; an edit anywhere goes to the main chart), 2a (compact cell
header).

## Goals
- Every grid cell draws exactly what the member's main /charts chart draws: theme, canvas,
  candles, MAs, indicators, volume, legend, watermark rules.
- One place to change it: a change made from a cell (gear, legend, indicator add) lands on the
  main chart, so main chart and all cells stay identical.
- Sized for small cells, nothing hidden.
- Simple: fewer controls on each cell, not more.

## Non-goals
- Per-cell customisation (Policy A forks) - retired by the owner's 1a ruling.
- Timeframe sync, crosshair sync, group list, saved grids UI - "somewhere else" later.

## Anti-goals
- Deleting members' stored per-cell settings (kill switch is never a delete): old forks are
  IGNORED on read, kept in storage, so a revert brings them back.
- A cell that looks different from the main chart for any reason other than size.

## Approaches
- A (picked): cells use the SAME look authority as the main chart (`paneLookProps`) and the
  same resolved settings (`ownChartSource`), and writes go to the same place the main chart
  writes. One source, nothing to drift.
- B: copy the main chart's settings into each cell when the grid opens. Rejected: copies drift
  the moment the main chart changes; it is Policy A's problem again.
- C: render full ChartPane in every cell. Rejected: heavy header and toolbar x16, slow at 4x4.

## Design
1. Look: GridChartCell spreads `paneLookProps({ cs, theme, prefs })` instead of its own
   hard-coded copy, so canvas/background/grid/crosshair/text, legend colour, watermark and
   volume-pane height come from the member's settings. Grid-only extras stay (no drawing
   toolbar, no replay/patterns/compare, hotkeys only on the active cell).
2. Settings source: `settingsOverride` = the main chart's resolved settings (`ownChartSource`).
   Stored `cell.settings` / `cell.chartType` are ignored on read (kept in storage).
3. Writes: the cell gear opens the member's chart settings (title "Chart settings", not
   "Shared Chart Settings") and every settings write from a cell goes to the main chart's
   widget settings. BUG FIXED ON THE WAY: today the grid gear writes the `chart_settings`
   SEED, which the main chart's own widget settings mask, so for most members the gear
   appears to do nothing.
4. Header (2a): compact row stays (logo, name, day gain, gear). The per-cell Style dropdown and
   "Reset to my chart" button go away (nothing to reset). Header stats shown sized down.
5. Size: dense grids (3x3 and up) get a smaller volume pane and tighter legend; 4x4 keeps every
   indicator, lower panes shrink. Daily window stays 126 bars (90 on >9 cells, as today).
6. Saved grids / Agent snapshots store tickers, timeframes and layout only.
7. Screener Charts view gets the same LOOK (it renders the same MultiChartGrid). It has no
   workspace to write into (only ChartsWorkspace writes `charts_workspace_layout`), so there the
   cell gear is hidden and in-cell settings edits are not saved (builder's call, 12-05: a second
   writer of the board layout outside ChartsWorkspace is the riskier path).

## Left to the builder
- The exact write path into `charts_workspace_layout` (must not race the workspace's own layout
  save); the size breakpoints; which header stats fit at 4x4.
- Guide rows for `chart.cellStyle` / `chart.cellReset` retire with the controls.
- Out of scope (builder's call): the UCT Agent's `gridCell resetToMine` op and its manifest text
  stay as they are (it clears a now-ignored blob, harmless); retire it with the Agent contract later.
