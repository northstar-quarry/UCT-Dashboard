# Chart parity everywhere (2026-12-19)

Owner: "every chart location should have the same visual in the header and all the settings and
indicators as the user has in the main chart widget ... even the screener page and the multicharts
page have different visuals and headers and font sizes ... they need to always be synchronized."

## What was out of sync (audit, origin/master 2957800059)

| # | Cause | Where |
|---|-------|-------|
| A | Own-chart surfaces READ the main chart but WROTE the `chart_settings` seed (outranked) → in-chart edits snapped back; the gear and header-stat editing were hidden | every `ChartPane stored={null}`: TickerPopup, OptionsFlow ×3, DarkPool, Watchlists, ThemeTracker, Journal position/trade, Research overview, Discord, mobile hub, video dock |
| B | Screener chart COPIED the main chart's settings once into `screener_chart_widget`, then drifted forever | `pages/screener/focus/ScreenerChartWidget.jsx` |
| C | Bare `<StockChart>` mounts passed no settings → drew the seed: none of the main chart's indicators/colours/edits, none of the pane look | Terminal chart panel, Research Technical, Theme Tracker index chart, notebook board cards, screener gallery (+ IntradayDayPopover, deferred) |
| D | Multi chart cells hand-build the header: a fixed 8-button timeframe row, forced-abbreviated stats, own CSS | `pages/charts/grid/GridChartCell.jsx` |
| E | `density="compact"/"mini"` panes drop header rows | TickerHubSheet, ScanResults, StudyChart, VideoDockSlot, TradeBeforeAfter, OptionsFlow contract popup |
| F | ScanResults + MobileChartsApp keep their own isolated settings | `components/screener/ScanResults.jsx`, `pages/charts/mobile/MobileChartsApp.jsx` |

## Part 1 — one settings authority (this branch)

1. `components/chart/pane/mainChartWriter.js` — the one write door for "my chart": the mounted/kept
   `ChartsWorkspace` writer when registered (it holds the board in memory and autosaves); else a patch
   of the stored layout's main-chart slot that keeps the blob's own `version` (never `serializeLayout`,
   which would stamp a legacy board and skip its migration); else the seed (no chart widget).
   ⚠️ The opt-in `<Activity>` route keep ('1') disconnects the hidden workspace's effects → route 2.
2. `useChartSurfaceSettings` own-chart write → (1), with an optimistic pending blob (no snap-back while
   the workspace's 500 ms autosave lands); `write` identity-stable. ChartPane shows the gear + editable
   header stats on own-chart surfaces. (Fixes A.)
3. `useFollowMainChart` — a hosted ChartWidget draws the main chart's settings live and sends settings
   edits there; host keeps tf/tabs/dock. Screener adopts it. (Fixes B.)
4. `useOwnChartLook` — paneLookProps + own-chart settings + the write sink for bare StockCharts.
   Terminal, Technical, Theme Tracker, board card, screener gallery adopt it. (Fixes C, minus the popover.)
5. Multi chart cell timeframe row → ChartPane's `ChartTfBar` + `ChartTypeMenu`, the member's favourite
   timeframes, `tfLabel`; the cell's settings write falls back to the own-chart write in the screener's
   grid (was dropped). (First slice of D.)

## Part 2 — one header (next)

- D: the cell's identity row + meta row via the same fit ladder as ChartPane (width-driven abbreviation,
  timeframe shedding), not `abbrev tight` + container queries. Extract the fit from ChartPane into a hook
  the cell can share; never adopt the full ChartPane in a cell (16×7 fetch herd, 8/5 memory).
- E: compact panes keep the member's header stats row (fitted), mini keeps identity where height allows.
- F: decide per surface (ScanResults' own settings blob; MobileChartsApp's phone widgets).

## Open owner calls

- Breadth drill chart: deliberately on the "scan" template (clean price pane; the member's full stack
  left the price pane a fifth of the height). Left as is; follow the main chart instead?
- IntradayDayPopover: its own VWAP/overlays on a 5m day view; main-chart indicators would double them.

## Part 3 — the Notebook (missed by the audit above, owner-found 2026-12-22)

The audit table was typed by hand and left out `ChartEmbed`: every chart in a note (`/chart`, `/mtf`, `/compare`, `/vs`,
chart sets), the trade canvas cards and Replay. A note chart drew the settings stamped at insert, with no header.

- A note chart draws the main chart live and writes edits to it. Symbol, timeframe, date window and drawings stay the note's.
- A chart frozen on an earlier day hides the day change and stats: they are today's facts.
- Replay (`BarReplay`) takes the main chart's canvas, grid and candles.
- `components/chart/pane/mainChartParity.rail.test.js` derives every chart mount from the source. It replaces the hand list:
  a new mount follows the main chart or is named there with a reason.

Next (owner go 2026-12-22): a "use as my main chart" choice, the other note widgets' look, Replay's indicators and volume.

## Part 4 — which chart is "main", the other note widgets, and Replay (2026-12-22)

- **Main chart choice.** A chart's right-click menu has "Use as my main chart"; the chosen one wears a "Main" mark. Both show
  only on a board with two or more charts. Stored in `charts_default_chart_widget` as a list, newest first, so each saved
  layout keeps its own choice (`ownChartSettings.js`: the ONE resolution order). Any chart on the board can be chosen: a
  widget, one of its chart tabs, or a chart in another widget's tab. The phone reads and writes the main chart's settings
  where they live (`MobileChartsApp.jsx` `mainInTab`).
- **Note widgets.** News, Calendar, Alerts and Indexes read their look from the member's board (`useBoardWidgetLook`),
  Breadth and Fundamentals from their own preference. The note keeps the data it captured.
- **Replay** (notes and trades) mounts `ChartPane` on the bars revealed so far (`ReplayChart.jsx`): settings, indicators,
  volume, header. Its own lightweight-charts instance is gone.
  It steps only through bars the chart draws (`BarReplay.jsx`: the member's hours setting, live; a trade made after hours
  forces its bars on and hides the RTH / EXT switch; a date-only trade is midnight UTC and does not count). A marker's time
  goes through `chartAdjustTime`: raw UTC put every 5-minute marker on the newest bar.
- **First-load budget.** The note core loads no chart settings and stores none in a note. Keep chart modules out of
  `WidgetEmbedView` and `NoteEditorPage`: a breach of `notebook bytes` on master stops every deploy.

## Part 5 — every widget wears the look too (2026-12-23)

- **Match the chart / Apply to all widgets** skipped Indexes, Market Context and Period Sort (three type lists, none of them
  complete). All three are in now: `chartThemes._WIDGET_THEME_MAP` + `_PER_WIDGET_TYPES`, and `widgetChrome.widgetOwnChrome`
  for the frame. A widget whose member chose its own colours is still left alone (`opts.ownLook`).
- **Light canvas.** `basicLookStyle` derives tiles, lines and unset ink from the canvas, not from the site theme (a cream
  Indexes on the dark site had black tiles under dark text).
- **In a note** Market Context, Watchlist, Scanner and Themes now follow the board as the other widgets do.
- **The chosen main chart leads the board's widgets** (`matchChartLook.leadChartId`). A chart linked by name ("Widgets match
  this chart") comes first; choosing a main chart clears that link, so the last thing the member picked wins. A board where
  nobody chose keeps its top-left chart as lead.
- **Rail:** `widgetLook.rail.test.jsx` reads the widget types from `WORKSPACE_WIDGETS` and the note widgets from their folder.

## Part 6 — every widget on Charts can go into a note (2026-12-23)

- **Seven new note widgets:** New Highs / Lows, H/L Pulse, Volume Surge, Options Flow tape, Market Map, Stock Profile, Period
  Sort. Each has a Send to Journal button on Charts and a `/` insert in a note.
- **One builder per kind** (`charts/widgets/captures/<kind>Capture.js`): the button and the `/` insert call the same function,
  so both save the same thing. A `/` insert uses the options of the member's own widget on the board.
- **Six draw as themselves.** The widget takes a `frozen` prop (what the note saved) and fetches nothing. Period Sort is the
  full Watchlists table on Charts, so its copy draws as the shared `FrozenList`.
- **What is saved is bounded:** 100 rows for Volume Surge and Period Sort, 1,000 points for Market Map (the furthest from the
  middle), 480 points for H/L Pulse (averaged; peaks come from every reading).
- **Canvas ink.** H/L Pulse and Market Map take their axis text from the widget's canvas (`canvasInk.js`), not the site theme.
- **Four stay out of the Charts add menu** (the owner hid them 2026-11-13); they are still offered in a note, as News is.
- **Rail:** `captures/boardCaptures.test.jsx` reads the widget types from `WORKSPACE_WIDGETS`: a widget added to Charts fails
  there until a note can hold it.
- **First-load budget.** The new code loads on demand (`boardLists.js`, `boardPlots.js`); only the catalogue rows are in the
  first open, and the catalogue writes its shared values once to pay for them.

## Part 7 — picture cards in a note (2026-12-23)

- **Four rendered pictures from the `/` menu:** Breadth heat ribbon, Breadth today, Market Tide, The week ahead. The owner turned
  down more data commands and asked for "the simple and rendered ones": one command, nothing to set up.
- **One widget kind, `visual`, with four views** (`captures/visualCapture.js` builds, `VisualEmbed.jsx` draws). Another picture is
  one builder, one view and one menu row. The note saves finished figures, not a live feed.
- **The card sets its own height.** The note's box has one fixed height for every live card, which cut the tall ones off on a
  phone; `WidgetEmbedView` leaves the height to `visual`.
- **A new widget kind has two SERVER lists too:** `public_note_payload.MARKET_DATA_VENDORS` (what a stranger sees on a shared
  note; `visual` is "mixed", so the neutral line) and `notebook_event_schemas` `block_inserted.kind`.
