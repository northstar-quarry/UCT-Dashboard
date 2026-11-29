# UCT Agent: Charts workspace capability inventory by family (2026-11-28)

**Scope.** This is a read-only inventory. Code was read at `origin/master` 006f770a45 (2026-11-28 23:01Z) in the detached worktree `C:/w/pl-inv1128`. Paths are relative to `app/src/` unless they start with `C:/w` or `docs/`.

**Sources:**
- the Charts UI code;
- the Agent registry (`agent/builtins.js`, `agent/capabilities/*`);
- the coverage artifacts (`agent/qa/capabilityRegression/coverage/*`);
- `docs/agent/CHARTS_EXECUTION_STATUS.md` and `CHARTS_TEACH_STATUS.md` (last touched bcb605fa03, 2026-11-23);
- AUDIT GO / VERIFIED lines in `C:/w/chase-go.log` (CG), `C:/w/agent-prodverify.log` (PV), the pause handoff `C:/w/pl-pause/docs/agent/PAUSE_HANDOFF_2026-11-24.md` (HO), and the C:/w reports.

No paid calls, backend, or production probes were used.

## How to read the statuses

The classes are deliberately strict:

| Class | Meaning |
|---|---|
| **(a) verified** | The family's capabilities exist **and** AUDIT gave a GO plus a prod-verify on a family-level PR. |
| **(b) unreliable** | The capabilities exist, but there is a recorded failure (cited) on realistic input. |
| **(c) partial** | The capabilities exist for part of the human surface, or exist but were never independently verified. Scripted panel tests only, with no AUDIT family pass, also counts as (c), because nothing independent shows they work. |
| **(d) unsupported** | No Agent capability exists for the human action. |

What the evidence actually proves:
- **"Prod-verified" (PV)** means the merge is in production, the deploy is green, and a marker is present in the bundle. It is **not** a real-model behaviour test.
- **"VERIFIED"** in CHARTS_EXECUTION_STATUS means a panel test with a **scripted model** passed. The doc itself says "Real browser with the Agent executing: 0 rows" and "Real-planner production evidence: 13 rows" (`docs/agent/CHARTS_EXECUTION_STATUS.md:16`).
- **Teach "VERIFIED"** means a real browser walkthrough with a mock model ended with the ring on the right control (`docs/agent/CHARTS_TEACH_STATUS.md:7`).

No percentages are claimed below beyond the counts these documents record.

## Registry and teaching facts

- **Registry size:** 288 capabilities with every server-gated kind on, 267 with production's kinds, 21 dark-gated (`agent/qa/capabilityRegression/coverage/COVERAGE.md:6`).
  - 117 are queries and 171 mutate. 192 are scoped to the `charts` surface.
  - Assembly is in `agent/builtins.js:78-145`; there is no index file.
- **Regression coverage:** 237/288 have at least one regression case beyond the pinned contract (`COVERAGE.md:6`).
  - Per protection: undo 84/143, multiStep 43/288, refusal 35/288 (`COVERAGE.md:8-19`).
  - These cases all use a scripted model.
- **Model view per turn:** the model sees at most 55 routed actions (hard limit 60) of the 288 per turn (`agent/contract/manifest.contract.json:22,30`).
- **Teaching:**
  - `guide.show` (`agent/capabilities/guide.js:229`) shows a walkthrough with a ring and card. It never clicks.
  - `guide.explain` (:215) explains a feature.
  - "Do it for me" (`guide.js:143`) hands off to the feature's normal capability.
  - The registry has 15 action families plus 42 named features (`agent/guide/registry.js:101-687`).
- **Teach coverage** (mock model, real browser, 11-23) (`CHARTS_TEACH_STATUS.md:11-16`):

| VERIFIED | ROUTED / BROWSER FAILED | ASSIGNED / NOT REACHED | WITHHELD | NO ASSIGNED WALKTHROUGH | NO WALKTHROUGH |
|---|---|---|---|---|---|
| 287 | 19 | 51 | 21 | 74 | 47 |

  - The teach-fix PR #2569 has AUDIT GO (CG:25) and PV:39.

## Summary table

| # | Family | Status | Key evidence | Teach | Parallel now? | Size |
|---|---|---|---|---|---|---|
| 1 | Symbol, timeframe, session, custom intervals | **(b)** | G1/G2 gate #2697 GO+PV (CG:51, PV:52). Open failures: "fix that" → FIX 4/4; English words read as tickers; second chart's op lands on the first chart | yes (symbol, timeframe, timeframeCustom; timeframe can run straight from the card) | no: ARCH (corrections, model-described targets) | M |
| 2 | Chart type and price style | **(c)** | setType and setCandleColors exist; scripted 5/5; no AUDIT family pass | yes (chartType 3 VERIFIED, 3 unassigned) | yes | S |
| 3 | Indicators: add, remove, edit inputs, style, templates | **(a)** core | #2561 GO+PV (CG:23, PV:37); #2634 persist safety GO+PV (CG:38-39, PV:49). Edges are (c): colour-by-sign and setInfoValue BLOCKED | yes (indicators, indicatorEdit, indicatorColor) | edges yes | S |
| 4 | Indicator authoring, builder, definitions, import, image | **(c)** | Builder 9 IMPL/UNVERIFIED; Import 4 and Image 2 MISSING (`CHARTS_EXECUTION_STATUS.md` C2 rows) | partial (Builder 3/12 VERIFIED) | yes | M–L |
| 5 | Panes: move, resize, volume pane | **(b)** | Routing reaches pane.resize only 8/52 after a timeframe clause (v2). Eval pane-conflict 0–25%. Silent partials (11-23 eval); the NL-1 part was fixed by #2664 | partial (Panes 2/7) | no: ARCH (ledger + step targets) | M |
| 6 | Drawings: create, edit, style, lock, hide, boards, fib levels, position calc | **(c)** | 40+ capabilities. Scripted 27/38; no AUDIT family pass. Gaps: parallel channel disabled (`drawingFamily.js:53-66` `off:true`), copy/paste across charts, magnet, repeat, toolbar customize | yes (Drawing 35 VERIFIED) | yes | M |
| 7 | Chart grid composition: add N charts, re-symbol, side by side, swap, duplicate | **(b)** | #2692 side by side GO+PV (CG:49, PV:51). Open: screenGridOnly rewrites a correct add plan into a refused reuse grid; a single add on a full board is refused; compareHideBase hides the new base; sb05 over-asks | yes (charts, widgetAdd) | partly: the compareHideBase fix is S; the screens are ARCH | M |
| 8 | Multi Chart mode: presets, custom shape, sync, Groups, saved grids, maximize | **(c)** | multiChart.set and .cell exist; scripted 19/21. The Agent caps the shape at 4×4 while the UI allows custom up to 8 (`MultiChartMenu.jsx:144-161`); there are no grid-cell alerts | yes (Multi Chart 20 VERIFIED) | yes | S |
| 9 | Widget chrome: tabs, move, resize, float, pop-out, merge, dock | **(c)** | widget.* tabs, move and resize exist with weak regression coverage (at most 1/10 protections). Float/Popout has 7 MISSING rows (C3) | partial (Float WITHHELD, Popout 2/4) | yes | M |
| 10 | Link and sync groups | **(c)** | widget.setLink and chart.linkTab exist; ES 1/2; `applyToAllCharts` is KNOWN-only (`components/chart/chartSettingsDescriptors.js:296`) | yes (link, runs from the card) | yes | S |
| 11 | Compare and overlay | **(a)** | #2613 GO+PV (CG:35, PV:47). Open: GAP-COMPARE-DISPLAY-ROUTE ×4 (model-routed paraphrases cannot reach the action; `COVERAGE.md` known gaps) | yes (Compare 7/8) | the route gap is ARCH (catalog slicing); a word patch is S | S |
| 12 | Price scale and axis | **(c)** | setScale linear/log/percent, autoScale, inverted scale via setSetting. Scale 3/5 with 1 MISSING and 1 BLOCKED. "Here … log on msft" over-asks (E2E:458) | yes (Scale 3/5) | yes, except the over-ask (ARCH) | S |
| 13 | Time navigation, zoom, go to date, range | **(c)** | goToDate, setRange, stepBars, zoom, resetView; Go to date 2/4 scripted; no AUDIT family pass | yes (Go to date 2/4) | yes | S |
| 14 | Replay | **(c)** | chart.replay and chartReplay.playback; C1 2/5 with 1 MISSING and 1 BLOCKED. No "Pick on chart". Owner decision on the replay.exit corpus entry is pending (HO:75) | yes (Replay 4/9) | yes | S |
| 15 | Alerts: price, indicator, drawing, position | **(a)** | #2590 GO+PV (CG:30-31, PV:43). BLOCKED rows listed in `C:/w/pl-alertfam-report.md:98+` | yes (Alerts 18/27) | edges yes | S |
| 16 | Layouts, Layout Dock, version history, recently deleted | **(c)** | layout.* (9) and layoutBar.* (3). Recently deleted #2458 GO+PV (CG:17, PV:33). Layout Dock 8/17 scripted. No capability for version history or pop-out layout | yes (Layout Dock 14 VERIFIED) | yes | M |
| 17 | Chart settings, themes, chart templates, markers | **(c)** | chart.setSetting covers 72 eligible settings (`chartSettingsDescriptors.js:115`). Others are only KNOWN and refused (header colours, favourite timeframes, Shift+T palette, apply-to-all; :282-297). Settings 24/32 scripted | yes (Settings 29, Themes 11) | yes | S–M |
| 18 | Legend, header stats, crosshair, data window | **(a)** legend; **(c)** rest | #2585 legend GO+PV (CG:28, PV:42); 4 BLOCKED. Crosshair is excluded from scope; no magnet capability | yes (Legend 11/16) | yes | S |
| 19 | Watchlists inside Charts | **(c)** | about 20 watchlist.* capabilities. The C3 batch is HELD for the Watchlists team's ack (HO:156); tags, templates and community save are BLOCKED | partial (Watchlist 15/44) | yes, once the team acks | M |
| 20 | News, research, company dock widgets | **(a)** news; **(c)** dock | #2575 GO+PV (CG:26, PV:40); 4 BLOCKED seams. chartFeatures.companyPanel exists but is unverified | partial | yes | S |
| 21 | Screener, scanner, Period Sort in the workspace | **(c)** | screener.* and periodSort.*; Period Sort has 3 MISSING rows | partial (Scanner 7/14, Period Sort 1/4) | yes | M |
| 22 | Screenshot, share, export, journal capture | **(d)** (journal is (c)) | No screenshot or share capability; 4 Share rows BLOCKED. widget.sendToJournal exists [confirm] | yes (Share 4 VERIFIED: teach only) | yes, needs a Charts-team seam | S–M |
| 23 | Undo and corrections ("no, I meant…", "fix that") | **(b)** | agent.undo exists and Recently deleted is (a). The P0.2 corrections family has 4 AUDIT NO-GOs (CG:40, 41, 43, 57) and is NOT shipped. The v1 router reaches agent.undo for 0/20 corrections | Undo 1 VERIFIED | no: ARCH (first-class corrections) | L |
| 24 | Targeting: which chart (deixis, click, exclusions, named, spatial) | **(b)** | Exclusions shipped and verified: #2498, #2522, #2532, #2551, #2604, #2612, #2626 (CG:14-37, PV:31-48). Click-agree NO-GO: a crossed plan was a silent wrong write 20/20 (CG:55). The residual "unless it is TICKER" case asks with all 4 charts | n/a | no: ARCH (step-level targets) | L |
| 25 | Multi-step / compound requests, one sentence with many ops | **(b)** | 11-23 eval silent drops A1/B5/C5 and wrong-chart writes A3/B2/C3 (E2E:420-439). Multi-step 43/288 regression coverage | n/a | no: ARCH (request ledger + final-state verification) | L |
| 26 | Keyboard shortcuts and help overlay | **(d)** for teaching shortcuts | The Agent runs the outcome, not the key. Keyboard teach rows: 1 VERIFIED, 2 not reached, 2 no walkthrough | weak | yes | S |

**Status counts across the 26 families:**
- (a) verified: 5 — #3 indicators core, #11 compare, #15 alerts, #18 legend, #20 news.
- (b) unreliable: 6 — #1, #5, #7, #23, #24, #25.
- (c) partial: 13.
- (d) unsupported: 2 — #22 screenshot/share, #26 shortcut teaching.

Even the (a) families have BLOCKED or route-gap edges. All six (b) families are the cross-cutting understanding problems: tickers, panes, grid shape, corrections, targeting, multi-step. Every one of them depends on the architecture changes.

Out of scope: the mobile shell (`pages/charts/mobile/*`) has the same families through sheets. Agent use on mobile was not assessed.

---

## Detail by family

The human surface for each family comes from the UI read. The Agent surface comes from the registry, cited as file:line.

### 1. Symbol, timeframe, session, custom intervals — (b)

- **Human:**
  - type-to-search: `components/chart/pane/ChartPane.jsx:1295-1325`, grid `pages/charts/grid/GridChartCell.jsx:300`;
  - timeframe bar `pane/ChartTfBar.jsx:31` and TimeframeMenu custom add/delete (`pages/charts/widgets/TimeframeMenu.jsx:41,110-118`);
  - shortcut keys Shift+1..6 and 1/5/9 (`components/chart/keyboardShortcuts.js:57,99-109`);
  - right-click Timeframe section (`components/StockChart.jsx:8341`);
  - Leveraged ETFs / Top holdings (`pane/SymbolActionsMenu.jsx:63`);
  - Shift+F flag; RTH/EXT (`pane/ChartIdentityRow.jsx:13-41`);
  - chart tabs (`widgets/ChartTabStrip.jsx`).
- **Agent:**
  - chart.setSymbol `agent/capabilities/chart.js:708`, setTimeframe :686, setSession :781, addCustomTimeframe :1160;
  - chartSetup.removeTimeframe/favoriteTimeframe `chartSetup.js:200,226`;
  - chart tabs `board.js:1833-1926`;
  - watchlist.setFlag `listView.js:393`.
  - Not supported: Leveraged ETF / Top-holdings switcher.
- **Reliability:**
  - #2697 G1/G2 target gate: silent wrong-chart rows went from 69/103 to 0/0 (OL:148, CG:51).
  - Open failures:
    - "fix that" → setSymbol FIX, 4/4 (I1:152);
    - the after-a-verb ticker reader accepts 28/82 English-word tickers (AS:45);
    - the model puts the second named chart's op on the first chart, R1/R2/R8/R14/R19, also on master (CG:45, CG:51; HO:98);
    - the eval's ticker-correction class has 2 wrong-chart writes per arm (E2E:338-340).
- **Arch dependency:**
  - corrections need first-class corrections;
  - ticker-vs-word needs model-directed reading grounded on the board and universe;
  - second-chart mis-targeting needs step-level targets.
- **Parallel now (S):** add the Leveraged/Holdings switcher capability.

### 2. Chart type and price style — (c)
- **Human:** ChartTypeMenu with 6 types (`pane/ChartTypeMenu.jsx:11-16`); right-click type (`StockChart.jsx:8356`); grid-cell Style select (`GridChartCell.jsx:385`); Settings → Price style (`ChartSettingsModal.jsx:1935-2020`).
- **Agent:**
  - chart.setType `chart.js:670`, setCandleColors :879;
  - setSetting (thin bars, price line, candle parts, Heikin Ashi) :940.
  - No per-grid-cell style override found (inferred from grep).
- **Missing:** independent verification; grid-cell style.
- **Size:** S. **Files:** `agent/capabilities/chart.js`, `agent/capabilities/multiChart.js`.

### 3. Indicators core — (a)
- **Human:**
  - Indicators tab and catalog (`components/chart/ChartSettingsIndicators.jsx:3978`);
  - settings dialog (`IndicatorSettingsDialog.jsx:79-951`);
  - legend chip menu (`legend/chipMenu.js:236-393`);
  - shortcuts Ctrl+I/O/B, Alt+U, Ctrl+M/V;
  - templates bar (`IndicatorTemplatesBar.jsx:129-189`).
- **Agent:**
  - indicator.add/remove/update/show/hide `indicatorEdits.js:904-1076`;
  - indicatorStyle.set/placeIn/setCalcTimeframe `indicatorControls.js:306-343`;
  - indicatorCopy.duplicate/copyTo :395-414;
  - indicatorTemplate.* `indicatorTemplates.js:142-225`;
  - volumeProfile.set; uctIntelligence.set.
- **Evidence:** #2561 C2 family (CG:23, PV:37); #2634 refused-save restore (CG:38-39, PV:49).
- **Edges (c):**
  - colour-by-sign toggle, setInfoValue and setSignColors are BLOCKED on a seam (`C:/w/pl-indfam-report.md:37`; MR:71);
  - the colour reader produces nonsense refusals on 1.6% of sentences (AS:44);
  - "Run over a list" and "Doesn't match TradingView?" chip items have no capability.
- **Size:** S. **Files:** `agent/capabilities/indicatorEdits.js`, `indicatorControls.js`, `components/chart/legend/chipMenu.js`.

### 4. Indicator authoring / builder / definitions / import — (c)
- **Human:** builder doors (paste TradingView script, picture, formula) (`ChartSettingsIndicators.jsx:4233-4235`); BuilderSheet; Create Indicator button (`pages/charts/CreateIndicatorTopBarButton.jsx`).
- **Agent:** indicatorAuthoring draft/preview/save/undo/discard `indicatorAuthoring.js:927-1110`; definition.* `definitions.js:118-184`; indicator.openCreate.
- **Missing:**
  - Import 4 MISSING and Image 2 MISSING;
  - Builder 9 IMPL/UNVERIFIED;
  - definition.duplicate has 0/10 regression protections (`COVERAGE.md`).
- **Size:** M–L. **Files:** `agent/capabilities/indicatorAuthoring.js`, `definitions.js`.

### 5. Panes — (b)
- **Human:** drag separators (`components/chart/volumePaneDrag.js`, `StockChart.jsx:4173`); "Display in ▸" and "Reset pane height" (`chipMenu.js:236-256`); volume Separate pane / Overlay (`StockChart.jsx:8423,8444`).
- **Agent:** pane.move/resize `indicatorControls.js:367,382`; indicatorStyle.placeIn; volume.setState `chart.js:907`. Both pane ops have at most 1/10 regression protections.
- **Failures:**
  - v1 routes pane.resize only when the word "pane" appears; v2 routes it 8/52 after a timeframe clause (I1:31, 92-93);
  - eval pane-multistep B 40% and C 20%, with silent partials (E2E:335-337); pane-conflict 0/0/25% (E2E:341-343);
  - #2664 fixed the NL-1 preflight drop, 12/14 → 0/14 (CG:44, PV:50).
- **Arch:** the silent partials need the request ledger; the routing misses need model-directed selection.
- **Size:** M.

### 6. Drawings — (c)
- **Human:**
  - 18 tools plus Position Calculator (`components/chart/ChartToolbar.jsx:182-217`);
  - Alt and bare-letter shortcuts (`keyboardShortcuts.js:111-136`);
  - magnet, repeat, customize toolbar and favourites bar (`ChartToolbar.jsx:852,910,1763,1815`);
  - colour, width, dash and text size (:2180-2253);
  - hide all, undo/redo, delete, clear (:2283-2332);
  - Ctrl+C/V across charts, Delete, arrow-key nudge (`ChartDrawingOverlay.jsx:2771-2817`);
  - per-drawing context menu (`drawingSettingsSchema.js:114-371`);
  - Drawing Boards.
- **Agent:**
  - drawing.add with 12 tools (`drawingFamily.js:53-66,317`; channel `off:true`);
  - addTrendline/Ray/Rectangle/Fib (`drawings.js:553-559`), addHorizontalRay :597, addText :625, addAvwap :657, addLevel :241;
  - style/remove/setVisible/lock/setLevel/setAllVisible/clear (`drawings.js:276-448`);
  - setAnchors/setProps/setFibLevels (`drawingFamily.js:388-453`);
  - duplicate `drawingOps.js:37`;
  - positionCalculator/saveDefaults/favoriteTool (`drawingExtras.js:65-144`);
  - drawingBoard.* (`drawingBoards.js:215-300`).
- **Missing:**
  - parallel channel (disabled);
  - copy a drawing to another chart;
  - magnet and repeat mode;
  - toolbar show/hide customization;
  - drawing.lock and setVisible have at most 1/10 protections;
  - no AUDIT family pass (scripted 27/38).
- **Size:** M. **Files:** `agent/capabilities/drawingFamily.js`, `drawings.js`, `drawingExtras.js`.

### 7. Chart grid composition — (b)
- **Human:** Add widget → Chart (`pages/charts/ChartsWorkspace.jsx:4962`); drag, resize, close; right-click duplicate.
- **Agent:**
  - chartGrid.set `board.js:976` (≤9 charts, `agent/chartGrid.js:24`);
  - widget.add/addCharts `workspace.js:246,304`;
  - board.duplicateChart/swap `board.js:1066,1698`;
  - widget.remove/move/arrange/resize `board.js:877-1657`.
- **Evidence:** #2692 (CG:49-50, PV:51), class test 155 failures → 192/192 (SBS:97). Grid load probe 904/904: nothing is lost, and an add never re-symbols (GL:7,32-41).
- **Failures:**
  - `screenGridOnly` refuses the correct plan for "include SPY and QQQ too" (`agent/multiChart.js:335-370`, `wantsNew` :260; GL:44-47);
  - a single add on a full board is refused (GL:48-49);
  - compareHideBase hides the new base after a re-symbol (GL:26-29);
  - sb05 over-ask (HO:97).
- **Parallel now:** the compareHideBase fix (S, `agent/capabilities/board.js` / `agent/chartGrid.js`).
- **Arch:** the screen-overrides-plan class needs model-directed selection plus final-state verification.
- **Size:** M.

### 8. Multi Chart mode — (c)
- **Human:** `pages/charts/grid/MultiChartMenu.jsx` presets (:128-143), custom ≤8 (:144-161), sync crosshair/time, Groups mode, saved grids (:166-277), maximize/reset per cell, Alt+\ cycle, grid-cell alert (`GridChartCell.jsx:614-635`).
- **Agent:** multiChart.set `agent/capabilities/multiChart.js:426` (shape ≤4×4 :39), multiChart.cell :457 (3/10 protections).
- **Missing:** shapes above 4×4; grid-cell price alert; no AUDIT family pass.
- **Size:** S.

### 9. Widget chrome — (c)
- **Human:**
  - tabs rename/move/close/add (`WidgetHeader.jsx:221-335`);
  - float (:399), pop out (:409), dock back (:460), move into tabs (:472);
  - merge/unmerge (`ChartsWorkspace.jsx:5087`);
  - detail dock (`widgets/ChartDetailDock.jsx`).
- **Agent:** widget tabs `board.js:1742-1792`; widget.setOption/readOptions :1289/:1369. There is no float, pop-out, merge or dock capability (grep found none).
- **Missing:** Float/Popout has 7 MISSING rows (C3 per ES).
- **Size:** M. **Files:** `agent/capabilities/board.js`, `pages/charts/widgets/WidgetHeader.jsx`, `pages/charts/popout/*`.

### 10. Link and sync — (c)
- **Human:** colour dot A–D (E–H with a flag) or N (`WidgetHeader.jsx:368-384`, `pages/charts/colorGroups.js:19-27`); tab link colour; grid sync; "Match widgets to this chart" / "Apply to all charts" (`ChartSettingsModal.jsx:1143-1187`).
- **Agent:** widget.setLink `board.js:1097`; chart.linkTab (at most 1/10 protections); chart.applyThemeAll `board.js:1635`. `applyToAllCharts` is KNOWN-only (refused).
- **Size:** S.

### 11. Compare — (a)
- **Agent:** chart.compare `chart.js:1101`, chartSetup.compareDisplay `chartSetup.js:249`, compareGroup, compare.openView.
- **Evidence:** #2613 (CG:35, PV:47).
- **Gap:** GAP-COMPARE-DISPLAY-ROUTE. The fast path reads these requests, but model-routed paraphrases find no group (`COVERAGE.md` known gaps).
- **Size:** a word-patch is S; the real fix is catalog selection (ARCH).

### 12. Price scale — (c)
- **Human:** axis menu linear/log/percent/auto (`StockChart.jsx:8555-8569`); A/L chips; Shift+L, Alt+I invert; margins and decimals (`ChartSettingsModal.jsx:1409-1486`).
- **Agent:** chart.setScale `chart.js:817`; chartSetup.autoScale `chartSetup.js:413`; setSetting (inverted scale, margins).
- **Missing:** 1 MISSING and 1 BLOCKED (ES Scale).
- **Over-ask:** a message with "here" plus a named chart asks (E2E:458, 655-658). That is ARCH (step targets).
- **Size:** S.

### 13. Navigation and zoom — (c)
- **Human:** range bar (`components/chart/rangeOptions.js:4`); ChartDateNav step/type/calendar/Latest (`widgets/ChartDateNav.jsx:85-255`); Alt+G; scroll to present.
- **Agent:** chart.goToDate `chart.js:1042`; chartSetup.setRange/resetView/stepBars/zoom `chartSetup.js:297-381`.
- **Missing:** 1 MISSING and 1 IMPL (ES Go to date); time zone and format are reachable only if they are in the setSetting list.
- **Size:** S.

### 14. Replay — (c)
- **Human:** workspace Replay Mode (`pages/charts/ReplayPanel.jsx:34-74`) including "Pick on chart"; the legacy per-chart replay bar (`ChartToolbar.jsx:2358-2398`); Space and arrow keys.
- **Agent:** chart.replay `chart.js:1062`; chartReplay.playback `chartReplay.js:241` (enter/exit/play/pause/step/speed 1/5/20).
- **Missing:** pick-on-chart; 1 MISSING and 1 BLOCKED.
- **Pending:** the owner's decision on the replay.exit corpus entry (HO:75, 153).
- **Size:** S.

### 15. Alerts — (a)
- **Agent:** alert.* `alert.js:256-372`; indicatorAlert.* `indicatorAlerts.js:396-501`; drawing.setAlert `drawingFamily.js:511`; drawing.setPositionAlerts `drawingOps.js:111`.
- **Evidence:** #2590 (CG:30-31, PV:43).
- **Edges:** the BLOCKED rows in `C:/w/pl-alertfam-report.md:98+`; the alert.create undo case is not covered (`COVERAGE.md`).
- **Size:** S.

### 16. Layouts, Dock, versions — (c)
- **Human:** Layouts menu (`ChartsWorkspace.jsx:4848-4937`); LayoutDock (`pages/charts/LayoutDock.jsx:322-546`); VersionHistory (`VersionHistory.jsx:248-291`); pop out layout.
- **Agent:** layout.* `layout.js:321-647`; layoutBar.* `layoutBar.js:195-257`; recentlyDeleted.* (`recentlyDeleted.js:322,352`; #2458 CG:17, PV:33).
- **Missing:** version history restore; pop out layout; Layout Dock 5 MISSING; layout.saveCurrent at most 1/10 protections.
- **Size:** M.

### 17. Chart settings, themes, templates, markers — (c)
- **Human:** ChartSettingsModal, 5 tabs (`ChartSettingsModal.jsx:225-231`); themes modal (`ChartThemesModal.jsx:163-227`); chart templates (:1195-1250); markers (:1774-1924).
- **Agent:** chart.setSetting over 72 ELIGIBLE settings (`components/chart/chartSettingsDescriptors.js:115`); applyTheme/applyTemplate/resetDefaults `chart.js:842-1030`; chartSetup.saveTemplate/deleteTemplate/copyLook.
- **Known but refused** (:282-297): header colours, favourite/custom timeframes, legacy flags, drawing defaults, the Shift+T palette, applyToAllCharts.
- **Weak coverage:** chart.resetDefaults and copyLook have 0/10 protections.
- **Size:** S–M.

### 18. Legend, header, crosshair — (a) legend / (c) rest
- **Agent:** legend family (`legendPhrases.js`); #2585 (CG:28, PV:42); setSetting for the legend mode.
- **Missing:**
  - header stat menu items (rename, add stat, add indicator value: `pane/HeaderStatMenu.jsx:136-211`; only partly in setSetting);
  - magnet crosshair;
  - crosshair is excluded by scope;
  - 4 BLOCKED.
- **Size:** S.

### 19. Watchlists in Charts — (c)
- **Agent:** watchlist.* `watchlist.js:453-844`; listView.* `listView.js:185-393`; board.js watchlist.open/showList/exportList.
- **Held:** the C3 batch (paste import, remove starred, research, appearance) awaits the Watchlists team's ack (HO:156; MR:43). BLOCKED: tags, templates, community save (`C:/w/pl-wlfam-report.md:123-137`).
- **Size:** M.

### 20. News / research / company dock — (a) news, (c) dock
- **Agent:** news.*, newsLibrary.* `newsLibrary.js:625-822`; chartFeatures.companyPanel/earningsStrip `chartFeatures.js:89,116`.
- **Evidence:** #2575 (CG:26, PV:40). 4 rows are BLOCKED on seams.
- **Note:** "the headline" is read as $THE; it fails safe (`C:/w/pl-newsfam-report.md:137`).
- **Size:** S.

### 21. Screener, scanner, Period Sort — (c)
- **Agent:** screener.* `screener.js:1148-1359`; savedScreens; periodSort.run/dock `periodSort.js:177,231`.
- **Missing:** Period Sort 3 MISSING; scanner widget pickers partial.
- **Size:** M.

### 22. Screenshot / share / export — (d)
- **Human:** ScreenshotPopover with Download PNG, Copy, Share URL (`components/chart/ScreenshotPopover.jsx:32-53`); Alt+S; workspace shot (`WorkspaceShotButton.jsx:86-99`); journal capture Ctrl+Alt+J.
- **Agent:** none for screenshot or share; widget.sendToJournal `board.js:1396` [confirm].
- **Blocker:** 4 Share rows are BLOCKED on a Charts seam.
- **Size:** S–M. A new capability plus a seam from the Charts team.

### 23. Undo and corrections — (b)
- **Agent:** agent.undo `about.js:16`; Recently deleted (a).
- **Failures:**
  - P0.2 "fix that" / "no, I meant" has NO-GO ×4 (CG:40, 41, 43, 57; see the ARCH pack);
  - the CORRECTION regex misses fix, redo and try again (AS:33);
  - v1 routes agent.undo for 0/20 corrections (I1:151);
  - a bare "it" correction falls back to "Which chart?" (P0:109).
- **Arch:** first-class corrections.
- **Size:** L.

### 24. Targeting (deixis, click, exclusions, named, spatial) — (b)
- **Code:** `agent/deixis.js` (1,661 lines), `agent/spatialCheck.js` (2,326), `agent/chartRail.js`, `agent/stateRail.js`.
- **Evidence:** 7 exclusion PRs prod-verified; the batch-1 interaction check found 0 silent wrong-chart writes in 192 runs (OL:133).
- **Failures:** click-agree NO-GO, a crossed op→chart mapping that was a silent wrong write 20/20 (CG:55); "unless it is TICKER" asks with all 4 charts (OL:112).
- **Arch:** step-level targets.
- **Size:** L.

### 25. Multi-step / compound — (b)
- **Code:** `agent/compound.js`, `agent/nlm1/*`, the `useAgent.js` cascade.
- **Failures:** the 11-23 eval silent drops and wrong-chart writes (E2E:420-439); "timeframe + RSI resize" dropped the resize (AS:32).
- **Arch:** request ledger plus final-state verification.
- **Size:** L.

### 26. Keyboard shortcuts / help — (d) for teaching
- **Human:** `components/chart/keyboardShortcuts.js:99-180` and the "?" overlay (`StockChart.jsx:23437`).
- **Agent:** guide controls include `chart.nudge` (`agent/guide/controls.js:204`); Keyboard teach rows 1/5 VERIFIED.
- **Gap:** no "what's the shortcut for X" lookup over the SHORTCUTS table (inferred from grep).
- **Size:** S.

## Top parallelizable work (no architecture dependency)

Ranked by value to "do everything a human can":

1. **Teaching gap closure:** 74 NO ASSIGNED WALKTHROUGH, 47 NO WALKTHROUGH and 19 browser-failed rows. Size M. Files: `agent/guide/registry.js`, `agent/guide/controls.js`, `testing/agent/guide/expected.json`.
2. **Drawings parity:** enable channel, cross-chart copy, magnet/repeat, toolbar customize, then an AUDIT family pass. Size M. Files: `drawingFamily.js`, `drawings.js`, `drawingExtras.js`.
3. **Chart settings KNOWN → eligible:** header colours, favourite timeframes, palette, apply-to-all, header stats. Size S–M. Files: `components/chart/chartSettingsDescriptors.js`, `agent/capabilities/chart.js`.
4. **Layouts:** version history restore, pop-out layout, Layout Dock MISSING rows. Size M. Files: `layout.js`, `layoutBar.js`, `pages/charts/LayoutDock.jsx`, `VersionHistory.jsx`.
5. **Widget chrome:** float, pop-out, dock and merge (7 MISSING). Size M. Files: `board.js`, `WidgetHeader.jsx`.
6. **Screenshot / share** capability (needs a Charts seam). Size S–M. Files: `ScreenshotPopover.jsx`, `WorkspaceShotButton.jsx`, a new capability.
7. **Indicator authoring:** import and image doors, plus verifying the Builder IMPL rows. Size M–L. Files: `indicatorAuthoring.js`, `definitions.js`.
8. **Replay + navigation + scale MISSING rows:** pick-on-chart, Go to date and Scale gaps. Size S. Files: `chartReplay.js`, `chart.js`, `chartSetup.js`.
9. **Multi Chart mode:** shapes above 4×4, grid-cell alerts, link/sync rows. Size S. Files: `multiChart.js`, `pages/charts/grid/gridLayouts.js`.
10. **Watchlists C3 batch,** once the Watchlists team acks. Size M. Files: `watchlist.js`, `listView.js`.

Smaller S items: compareHideBase after a grid re-symbol (#7), the Leveraged/Holdings switcher (#1), and an indicator chip "Run over a list" (#3).

**Caveat on every item.** Each new capability still routes through the 55-action slice, and the budget is fully used (56/56 groups, `agent/routing.js:68`, server `MAX_GROUPS=56`). So each addition has to argue for its routing words. Inference: as the catalog grows, more parallel work will hit the catalog-slicing problem.

## Families that depend on the architecture changes

| Family | Needed change |
|---|---|
| #1 Symbol / ticker reading and "fix that" | first-class corrections; model-directed reading |
| #5 Panes | request ledger; model-directed selection |
| #7 Grid composition | model-directed selection instead of screens; final-state verification |
| #11 Compare display routing | catalog slicing / model-directed selection |
| #12 "here" over-asks | step-level targets |
| #23 Corrections | first-class corrections |
| #24 Targeting | step-level targets |
| #25 Multi-step | request ledger; final-state verification |

Evidence for each is in `C:/w/ARCH-EVIDENCE-2026-11-28.md`.
