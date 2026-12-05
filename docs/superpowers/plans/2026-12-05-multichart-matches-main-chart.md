# Multi chart cells match the main chart: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Multi chart cell draws exactly the member's main /charts chart (sized for the cell), and any settings edit made from a cell lands on that main chart.

**Architecture:** One read source and one write target. Read: cells take StockChart's look from `paneLookProps` (the authority ChartPane already uses) and their settings from `ownChartSource` (the resolved main-chart blob). Write: a pure locator finds WHERE that blob lives in `charts_workspace_layout`; ChartsWorkspace (the only writer of that pref) exposes `writeMainChartSettings(next)` that patches its in-memory layout and schedules its normal save. Per-cell forks (`cell.settings`, `cell.chartType`) are ignored on read and kept in storage.

**Tech Stack:** React 18 + Vite, CSS Modules, vitest + Testing Library. Repo `northstar-quarry/UCT-Dashboard`, worktree `C:\uct-worktrees\multichart-menu`, branch `feat/multichart-matches-main` (cut from `feat/multichart-signature-menu`, PR #3927; rebase onto master once #3927 merges).

**Spec:** `docs/superpowers/specs/2026-12-05-multichart-matches-main-chart-design.md`

## Global Constraints

- Owner rulings 12-04/05: 1a every cell always follows the main chart; an edit anywhere goes to the main chart. 2a compact cell header with the member's header stats, sized down.
- Never delete member data: stored `cell.settings` / `cell.chartType` stay in `multichart_state`; they are only not read.
- Only `ChartsWorkspace.jsx` writes `charts_workspace_layout`, always through `serializeLayout` (existing rail). Do not add a second writer.
- `settingsOverride` handed to StockChart must be identity-stable (memo dep) and always paired with `onSettingsPersist` (rail `components/chart/settingsScope.rail.test.js`).
- The grid's ChartSettingsModal and the cells must agree on the volume pane (see the comment above `volumeOpts` in `MultiChartGrid.jsx`): same truth as ChartPane, `{ volumeSeparatePane: false, volumePaneByDefault: true, blankVolume: false }`, `volumePaneFixed` null.
- No new document/window key listeners (TERM-063 census). JSX `onKeyDown` only.
- Windows checkout is CRLF for some files: edit with tools that preserve line endings; `git ls-files --eol <file>` before committing a rewritten file.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; stage explicit paths only.
- PC load: one vitest process at a time, focused files.

## Review Focus

1. Member whose main chart widget has NO own settings (fresh account, untouched widget): cells render the `chart_settings` seed, and the first edit from a cell creates `opts.settings` on the resolved widget, so the main chart shows it too. Test in Task 1 (`empty` location) and Task 2.
2. Main chart widget whose settings live on a chart TAB (`opts.chartTabs[i].settings`, main `opts.settings` empty): the write goes to that tab, not to main `opts.settings`. Test in Task 1.
3. Member with a stored forked cell from before (Policy A): it renders the main chart, and its stored blob is still in state after a hydrate and a save. Test in Task 3.
4. No chart widget on the board at all: writes fall back to `chart_settings` (cells read the seed then). Test in Task 1/2.
5. Screener Charts view: same look, no gear, no crash on an in-cell edit (sink is a no-op). Test in Task 3.

---

### Task 1: Locate (and write) the main chart's settings in a layout

**Files:**
- Modify: `app/src/components/chart/pane/ownChartSettings.js`
- Create: `app/src/components/chart/pane/ownChartSettings.test.js`

**Interfaces:**
- Produces:
  - `locateOwnChartSettings(workspaceLayoutRaw, defaultWidgetIdRaw) -> { widgetId: string, tabIndex: number|null, empty: boolean } | null`. Same resolution order as today (named default widget → first chart widget with non-empty settings; main `opts.settings` before the first `chartTabs[]` with settings). When no chart widget carries settings: `{ widgetId: <named default if it is a chart widget, else first chart widget>, tabIndex: null, empty: true }`. `null` only when there is no chart widget or the input is unreadable. Never throws.
  - `resolveOwnChartSettingsSource` keeps its signature and results, but is DERIVED from the locator (no second copy of the order).
  - `withOwnChartSettings(layoutObj, defaultWidgetIdRaw, nextSettings) -> layoutObj | null`: a new layout object with `nextSettings` written at the located slot (main `opts.settings`, or `opts.chartTabs[tabIndex].settings`), every other widget/tab untouched by identity; `null` when the locator returns `null`.

- [ ] **Step 1: Write the failing tests** in `ownChartSettings.test.js`:
  - `locate: main opts.settings wins` → `{ widgetId: 'c1', tabIndex: null, empty: false }`.
  - `locate: settings on a tab only` (c1 main `{}` , `chartTabs: [{}, { settings: { chartType: 'line' } }]`) → `{ widgetId: 'c1', tabIndex: 1, empty: false }`.
  - `locate: named default widget wins over an earlier widget with settings` (`charts_default_chart_widget = 'c2'`).
  - `locate: no settings anywhere` → `{ widgetId: 'c1', tabIndex: null, empty: true }`.
  - `locate: no chart widget / malformed JSON / null` → `null`.
  - `resolveOwnChartSettingsSource agrees with the locator` on all fixtures above (returns the blob at the located slot, or `null` when `empty`).
  - `withOwnChartSettings` writes the tab slot for the tab fixture; leaves the other widget objects `toBe` the originals; returns `null` with no chart widget.
- [ ] **Step 2: Run** `npx vitest run src/components/chart/pane/ownChartSettings.test.js` → FAIL (exports missing).
- [ ] **Step 3: Implement** the two exports and re-derive `resolveOwnChartSettingsSource` from the locator.
- [ ] **Step 4: Run** the new test and `src/components/chart/pane/useChartSurfaceSettings.test.js` → PASS.
- [ ] **Step 5: Commit** `ownChartSettings: locate and write the main chart's settings slot`.

### Task 2: ChartsWorkspace writes the main chart for the grid

**Files:**
- Modify: `app/src/pages/charts/ChartsWorkspace.jsx` (next to `handleOptsChange`, ~line 2406; the two `<MultiChartGrid mc={mc} />` sites, ~5051 and ~5752)
- Modify: `app/src/pages/charts/grid/MultiChartGrid.jsx` (prop + modal wiring, ~lines 330-360 and the `<ChartSettingsModal>` at the end)
- Test: `app/src/pages/charts/grid/gridCellSettings.test.jsx`

**Interfaces:**
- Consumes: `withOwnChartSettings` (Task 1).
- Produces: `MultiChartGrid` prop `writeMainChart: ((nextFullSettings) => void) | null`. ChartsWorkspace passes `writeMainChartSettings`: `setLayout(prev => withOwnChartSettings(prev, prefs.charts_default_chart_widget, next) ?? prev)` plus `scheduleSave(next)` when it changed; when the locator finds no chart widget, `setPref('chart_settings', next)`.
- MultiChartGrid: the modal's `settings` = the main chart's merged settings (`useChartSurfaceSettings().cs`), `onChange` = `writeMainChart`, `title="Chart settings"`, volume props per Global Constraints. With `writeMainChart == null` (screener) the modal never opens and `openSettings` is not handed to cells (Task 3 hides the gear).

- [ ] **Step 1: Write the failing tests** in `gridCellSettings.test.jsx` (render `MultiChartGrid` with a stub `writeMainChart` spy, prefs carrying a layout whose chart widget has `opts.settings = { chartType: 'line' }`):
  - `the gear's modal shows the main chart's settings` (modal receives `chartType: 'line'`, not the seed's).
  - `a modal change calls writeMainChart with the full next blob` and does NOT call `setPref('chart_settings', …)`.
  - In a ChartsWorkspace-level test (extend `ChartsWorkspace.cellHandlers.test.jsx` or a new `ChartsWorkspace.gridWritesMainChart.test.jsx`): calling the grid's writer updates `layout.widgets[c1].opts.settings` and the saved `charts_workspace_layout` (via the existing save) carries it; with a board of no chart widgets, it writes `chart_settings`.
- [ ] **Step 2: Run** those files → FAIL.
- [ ] **Step 3: Implement** the ChartsWorkspace writer and the MultiChartGrid prop/modal wiring; delete the `updateChartSettings` seed writer and `gridCs`.
- [ ] **Step 4: Run** the two test files plus `src/pages/charts/grid` → PASS.
- [ ] **Step 5: Commit** `Multi chart: the grid's settings write to the main chart, not the seed`.

### Task 3: Cells draw the main chart (look, settings, header)

**Files:**
- Modify: `app/src/pages/charts/grid/GridChartCell.jsx` (header ~368-420, `settingsOverride`/`persistCellSettings` ~178-262, `<StockChart>` props ~520-592)
- Modify: `app/src/pages/charts/grid/MultiChartGrid.jsx` (pass `writeMainChart` to cells; `onOpenSettings` only when `writeMainChart`)
- Modify: `app/src/pages/charts/grid/MultiChartGrid.module.css` (drop `.cellStyleSelect`, `.cellResetBtn`)
- Modify: `app/src/pages/charts/grid/gridLayouts.js` (`gridTemplateLayout` cells: `{ sym, tf }` only)
- Modify: `app/src/agent/guide/actions.js` (remove rows `cellStyle`, `cellReset`) and their test rows (grep `chart.cellStyle|chart.cellReset|cellStyle|cellReset` under `app/src/agent`)
- Test: `app/src/pages/charts/grid/GridChartCell.settingsScope.test.jsx`, `GridChartCell.test.jsx`, `gridLayouts.test.js`

**Interfaces:**
- Consumes: `writeMainChart` (Task 2), `paneLookProps`, `paneVolumePct` from `components/chart/pane/paneLook.js`, `ownChartSource` and `cs` from `useChartSurfaceSettings({ stored: null })`.
- Produces: `GridChartCell` prop `writeMainChart` (null = view-only: no gear, `onSettingsPersist` is a no-op).

Decisions:
- StockChart props: `{...paneLookProps({ cs, theme: canvasTheme ?? undefined, prefs })}` replaces the hard-coded look props (`boldCandles … priceScaleBottomMargin`, `volumeSeparatePane`, `volumePaneHeightPct`, `hideWatermark`). Keep grid-only behavior props (`showDrawingTools={false}`, `hideReplay`, `hidePatterns`, `hideCompare`, `hideCountdown`, `disablePatterns`, `backgroundWarm={false}`, `hotkeysActive`, `hideJournalOverlay`, `carryDragPlacement={false}`, `keepPresentOnSymbolChange`, `dragMeasure`, `lockWatermark`, sync buses, `dailyDefaultBars`).
- Size rule: when the grid has 9 or more cells, `volumePaneHeightPct = Math.min(paneVolumePct(prefs), 9)`; else the member's value. `MultiChartGrid` passes `dense` (boolean) instead of `volPanePct`.
- `settingsOverride = ownChartSource` (identity-stable; `null` when the seed wins, as ChartPane does). `cell.settings` and `cell.chartType` are not read anywhere in the cell. `onSettingsPersist = writeMainChart ?? NOOP` (module-level const).
- Header: remove the Style `<select>` and the Reset button; keep logo/name, `ChartDayGain`, gear (only with `writeMainChart`), maximize.

- [ ] **Step 1: Write the failing tests:**
  - `GridChartCell.settingsScope.test.jsx`: rewrite the Policy A cases. `a cell with a stored cell.settings renders the main chart's blob` (StockChart mock receives `settingsOverride` === the own-chart blob); `an in-chart edit calls writeMainChart and never onChange with settings`; `no Style select and no Reset button render`; `without writeMainChart there is no gear and an edit does not throw`.
  - `GridChartCell.test.jsx`: StockChart mock receives `canvasTheme`, `userCanvas: true`, `alwaysShowLegend: true`, `volumePaneByDefault: true`, and no `volumeSeparatePane`; with `dense` and `charts_vol_pane_pct = 20`, `volumePaneHeightPct === 9`; not dense → 20.
  - `gridLayouts.test.js`: `gridTemplateLayout` drops `settings` and `chartType`; `sanitizeState` still keeps a valid stored `settings` (kept, not read).
- [ ] **Step 2: Run** `npx vitest run src/pages/charts/grid` → FAIL on the new cases.
- [ ] **Step 3: Implement** per Decisions; remove the guide rows and the dead CSS.
- [ ] **Step 4: Run** `src/pages/charts/grid`, `src/agent` (guide + held-out + targets files), `src/pages/screener/focus/__tests__/FocusScreener.grid.test.jsx`, `src/components/chart/settingsScope.rail.test.js`, `src/components/ui/formControls.census.test.js` → PASS. Classify any red as yours or pre-existing by reading its failure against your diff (no `git stash`/checkout in this worktree).
- [ ] **Step 5: Commit** `Multi chart cells draw the main chart: one look, one settings source, no per-cell style`.

### Task 4: Header stats in cells, sized down

**Files:**
- Create: `app/src/components/chart/pane/useHeaderStatItems.js`
- Modify: `app/src/components/chart/pane/ChartPane.jsx` (~lines 826-880: move the stat-data hooks and `metaItems` into the new hook; ChartPane calls it)
- Modify: `app/src/pages/charts/grid/GridChartCell.jsx` (render `<ChartMetaRow items={…} abbrev tight styles={wsStyles} />` after `ChartDayGain`)
- Modify: `app/src/pages/charts/grid/MultiChartGrid.module.css` (row clipping: single line, `overflow: hidden`, `min-width: 0`)
- Test: `app/src/components/chart/pane/useHeaderStatItems.test.js`, `GridChartCell.test.jsx`

**Interfaces:**
- Produces: `useHeaderStatItems({ sym, cs, enabled, isEcon, isFundLike, isDelisted, companyName }) -> { metaItems, shownCustomStats, onHeaderCustomStats, nextEarningsHintDate }`. `enabled` is ChartPane's `infoGate`. It owns `useHeaderSnapshot`, the quote/meta/theme/perf/curve/facts hooks, `useHeaderExtrasWarm`, and `headerStatItems(...)`. ChartPane's rendered output must not change.
- Cell passes `enabled = !!sym`: stats show at every grid size (owner 2a), always abbreviated (`abbrev`), one line, clipped.

- [ ] **Step 1: Write the failing tests:** `useHeaderStatItems.test.js` — with `cs.header` asking for two fields and stubbed data hooks, returns two items with the labels `headerStatItems` gives; `enabled: false` → `[]` and no data hook is asked for the symbol. `GridChartCell.test.jsx` — a member whose header shows `MARKET CAP` sees its short label in the cell header.
- [ ] **Step 2: Run** those + `src/components/chart/pane/ChartPane.test.jsx`, `ChartPane.customStats.test.jsx`, `ChartMetaRow.test.jsx` → new ones FAIL, ChartPane ones PASS (baseline).
- [ ] **Step 3: Implement** the extraction (move, do not rewrite) and the cell row.
- [ ] **Step 4: Run** the same set + `src/pages/charts/grid` → PASS.
- [ ] **Step 5: Commit** `Multi chart cells show your header stats (shared hook with ChartPane)`.

### Task 5: See it, then ship

- [ ] **Step 1:** Rebase onto `origin/master` once #3927 has merged (`git fetch && git rebase origin/master`); re-run Task 3 Step 4's set.
- [ ] **Step 2:** Visual check on the local app (vite dev server + local backend per `lesson_browser_verify_needs_the_conftest_pins_redirected`), signed in as a test member: main chart and a 2×2 and 4×4 grid side by side; change a colour from a cell's gear and see the main chart and all cells change; screener Charts view shows the same look and no gear. Screenshot each.
- [ ] **Step 3:** Push the branch, open the PR (member summary: what changes, forks ignored not deleted, roll back = revert), `gh pr merge --auto`, watch CI to merge, confirm the Railway deploy serves the new bundle.
