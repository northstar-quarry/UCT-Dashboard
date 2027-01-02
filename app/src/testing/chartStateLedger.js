// app/src/testing/chartStateLedger.js
//
// ⭐⭐ WHO OWNS EACH PIECE OF STATE UNDER A CHART PANE (2026-12-29). A list-linked chart widget draws TWO whole panes in turn
// (components/chart/useDoubleBuffer.js), so every `useState` in a file `ChartPane` reaches exists twice. A choice kept in
// one of them came back and went away with every other ticker, for six different switches, before anyone saw it. This file
// is the list that keeps the seventh from shipping: `src/__tests__/chartStateLedger.test.js` reads every file the pane
// reaches and fails on a state that is not filed here (and on a filed one that is gone).
//
// THE QUESTION TO ASK OF A NEW STATE: a chart with ONE pane goes to the next ticker: does this stay as it is?
//   choice   Yes, the member set it. → `useWidgetChoice(name, init)` (components/chart/widgetChoices.js), both layers have it.
//            ⛔ NOT a price, or a panel about one ticker, even if one chart kept it until now: it would stand on another stock's
//            chart. That is `ticker`, or it is kept WITH its ticker (the calculator's numbers, `positionFor`).
//            ⛔ A PANEL THAT IS OPEN (or folded) IS A CHOICE: members leave the plan card and the Chart IQ switches open all day.
//   held     Yes, and the member is typing in it or reading it over the chart this moment. → `useLayerOpen(on)`: no swap while
//            it is open, so every press takes the slow path ('open-panel'). Only for what nobody leaves open while working.
//   ticker   No, a move of the ticker or the timeframe puts it down. → `useLayerHand(on, drop)` in StockChart does it for a swap.
//   stored   Yes, and it follows the chart settings, or a store that tells every reader. Both layers already hear it.
//   panel    It lives in a menu, dialog or window that is portaled to the page (it stays on screen), or inside one that is
//            `held`: its draft, its tab, its search box.
//   moment   A pointer, a press, a toast, an animation: over before the next ticker, or meant to be.
//   drawn    What this chart measured, loaded or worked out for the ticker it shows. Each layer has its own by design.
//   host     Only on a chart that is never double-buffered: a phone, the Model Book's annotation tools, a host without settings.
//
// A name that appears twice in a file is listed as many times. Nameless ones (`const [, bump] = …`) are filed by the setter.
export const KINDS = ['choice', 'held', 'ticker', 'stored', 'panel', 'moment', 'drawn', 'host']

const of = (kind, names) => names.trim().split(/\s+/).map((n) => [n, kind])
const file = (byKind) => Object.entries(byKind).flatMap(([kind, names]) => of(kind, names))

/** `src/`-relative file -> [[state, kind], ...] */
export const CHART_STATE = {
  'components/StockChart.jsx': file({
    // positionHeld: with the ticker its numbers belong to, and read as empty for any other
    choice: `toolbarCollapsed chipsExpanded positionHeld drawColor drawWidth magnet angleSnap repeatMode pineDeclined showPatterns
      showChartIq chartIqLayers showAllDrawings showPatternLevels showLearnedLines openCmpGroups indicatorsHidden
      wmPending screenshotPopoverOpen sharePrompt addListOpen`,
    held: 'helpOpen dateJumpOpen',
    // pinePick: armed again by itself on the next ticker while the script still waits, and never when it was declined
    ticker: 'earningsPopup ipoPopup activeTool selectedId rsPick pinePick tourPending activeDetection',
    // scaleOverride: dropped on both layers when the stored scale moves, which on this board it always does with the click
    stored: 'scaleOverride',
    // studioPreview*: the docked Create Indicator's, which is `held`; addLists: the list box's rows, read by each layer
    panel: 'settingsInstanceId chipMenu chipPage chipAbout reportFor studioPreview studioPreviewReplaces addLists',
    // priceEase, volumeEase: the smooth zoom's easing of one drawn scale (chart/smoothNav.js createRangeEase); each layer draws its own
    moment: `dpHover legendHeld legendHoverPeek crosshairHeld measureReadout periodDragging chartToast frameFadeAlpha
      priceEase volumeEase`,
    drawn: `metaStore _pairDecimals legendInks overlayBounds indexOverlayBounds chartReady chartGen dpSettingsBars _mv deskCallLevels
      archiveRefLines paneLegendKeys lastBarOff extTagInline readoutStore compactLegend studyRowBudget studyMoreRows fetchDepth
      _plotWindowFullKey _intradayDeepArmed originReady originLoading _fpDwellReady _heldLoaded _heldSessions
      visibleBarsGeneration _lookbackId warmingGaveUp showSkeleton setSliceGen _setMetaFactsRev comparisonFramed replayBarGeom`,
    host: 'mobileDrawOpen indexActiveTool indexSelectedId drawLineStyle drawFontSize',
  }),
  'components/chart/ChartToolbar.jsx': file({
    choice: 'hiddenTools favPos',
    stored: 'favoriteTools',   // drawToolFavorites.js tells every toolbar on the page
    // the library, the builder, the pickers: portaled; the studio (create*) is `held` by ChartPane while it is docked
    panel: `q showColors paletteOpen libraryInit colorPanelPos showWidths showFonts showSettings libraryOpen builderOpen builderEverOpened
      builderMode builderDescription builderPine builderDraft builderReplaces createOpen createSeed createSendSeed createOnCode
      createEditRow builderEditRow comparePopoverOpen alertPopoverOpen alertInitial alertPlace favMenuOpen favMenuRect`,
    moment: 'hover saveReceipt alertAfterSave',
    drawn: 'box countdown studioScope agentPreviewToken',
    host: 'collapsedInternal',   // a toolbar whose parent does not own its fold
  }),
  'components/chart/ChartDrawingOverlay.jsx': file({
    ticker: 'pendingPoints textInput ctxMenu adjustingId isDragging',   // dropped by `gestureKey`, or with the tool in hand
    panel: 'value colorPanel fontOpen fibOpen levelOpen alertOpen alertBound levelVal savedFlash pos',
    moment: 'mouseCoords dragHud hoverDrawingId hoverActive',
    host: 'tapHintSeen',   // the touch hint
  }),
  'components/chart/pane/ChartPane.jsx': file({
    held: 'studioOpen',
    stored: 'sessionView',
    panel: 'settingsOpen settingsTarget statMenu',
    // pickedTf: a picture template's timeframe, for the one render between the template's write and its own
    moment: 'flagToast pickedTf',
    drawn: `paintedSym drawnBars paneWidth paneOuterWidth studioDockHost studioRoom tfCap infoForceAbbrev sessionForceAbbrev
      titleForceCollapse rowLevel ladderHidden ladderAimed ladderEarly tfPending`,
  }),
  'components/chart/pane/ChartNoteStrip.jsx': file({ choice: 'all open' }),
  'components/chart/pane/StrategyReportPanel.jsx': file({ choice: 'tab' }),
  'components/chart/pane/AttachedPineDisclosures.jsx': file({ drawn: 'dropTick scaled stopTick markTick clockNotes indexNotes shortIds' }),
  'components/chart/pane/AttachedStrategyReports.jsx': file({ drawn: 'tick' }),
  'components/chart/pane/StableStockChart.jsx': file({ drawn: 'holder' }),
  'components/chart/pane/useChartSurfaceSettings.js': file({ host: 'pendingOwn' }),   // a surface that writes its own settings
  'components/chart/pane/useHeaderStatItems.js': file({ drawn: 'customValues' }),
  'components/chart/chartIq/ChartIqPlanCard.jsx': file({ choice: 'risk open', stored: 'draft' }),   // draft follows `risk`
  'components/chart/chartIq/ChartIqPanel.jsx': file({
    choice: 'open key tune', held: 'note', ticker: 'vote state', drawn: 'on room top paneW',
  }),
  'components/chart/chartIq/ChartIqTonight.jsx': file({ choice: 'open mine' }),
  'components/chart/PatternSidePanel.jsx': file({ choice: 'open contextOpen', panel: 'rating note submitting submitStatus' }),
  'components/chart/chartIq/ChartIqOverlay.jsx': file({ ticker: 'pin', moment: 'hover', drawn: 'size setTick room', host: 'phoneDockOpen' }),
  'components/chart/UctIntelligencePanel.jsx': file({ choice: 'open' }),
  'components/chart/UnavailableIndicators.jsx': file({ choice: 'dismissed', panel: 'open note' }),
  'components/chart/IndicatorUndoToast.jsx': file({ moment: 'shown paused', drawn: 'mountedAt seen' }),
  'components/chart/PatternOverlay.jsx': file({ drawn: 'size setRedrawTick' }),
  'components/chart/CountdownTimer.jsx': file({ drawn: 'now' }),
  'components/chart/DateLoadingNote.jsx': file({ drawn: 'due' }),
  'components/chart/DateNote.jsx': file({ drawn: 'said' }),   // proved for this ticker, timeframe, date and bar (its key)
  'components/chart/ReplayStepBar.jsx': file({ moment: 'hot' }),
  'components/chart/MobileDrawBar.jsx': file({ host: 'pickerOpen' }),
  'components/chart/MobileToolPicker.jsx': file({ host: 'q' }),
  'components/chart/proof/ProofBadges.jsx': file({ drawn: 'tick' }),
  'components/chart/boardVisibility.js': file({ drawn: 'vis' }),
  'components/chart/latestCallback.js': file({ drawn: 'h b' }),
  'components/chart/legacyLiveWriters.js': file({ drawn: '_bumpPushGate' }),
  'components/chart/useBarSnapshotBars.js': file({ drawn: '_cutGaveUpKey _setLakeTick _firstNoteKey' }),
  'components/chart/useLegacyChartBars.js': file({ drawn: 'idbBars idbLoaded _bumpTailBudget _liveCadence' }),
  'components/chart/useNeighborFrames.js': file({ drawn: 'owner' }),
  'components/chart/useOvernightBars.js': file({ drawn: 'state' }),
  'components/chart/useRatioPrimary.js': file({ drawn: 'idleTick' }),
  'components/chart/supportLoop/useReportsConfig.js': file({ drawn: 'cfg' }),
  'components/CompanyLogo.jsx': file({ drawn: 'retry loaded whiteMark prevSym srcOn' }),
  'pages/charts/WorkspaceContext.jsx': file({ drawn: 'tracker tfTracker sym own tracker' }),
  'pages/charts/listSymTracker.js': file({ drawn: 'symStore' }),
  'pages/charts/widgets/ChartMarketClock.jsx': file({ drawn: 'now', moment: 'hover pos' }),
}

/** Files (or folders, ending `/`) in which EVERY state is one kind, with the reason. */
export const WHOLE_FILES = [
  // the engine's own data: what a chart loaded or computed for its ticker
  ['components/chart/engine/', 'drawn'],
  // menus, dialogs and windows portaled to the page, and what is typed in them
  ['components/chart/builder/', 'panel'], ['components/chart/pineExport/', 'panel'], ['components/chart/proof/', 'panel'],
  ['components/chart/picture/', 'panel'], ['components/chart/supportLoop/', 'panel'], ['components/chart/BoardsToolButton.jsx', 'panel'],
  ['components/chart/ChartSettingsIndicators.jsx', 'panel'], ['components/chart/ChartSettingsModal.jsx', 'panel'],
  ['components/chart/ChartThemesModal.jsx', 'panel'], ['components/chart/ChoiceMenu.jsx', 'panel'],
  ['components/chart/ColorPanel.jsx', 'panel'], ['components/chart/ColorPicker.jsx', 'panel'],
  ['components/chart/ComparisonPicker.jsx', 'panel'], ['components/chart/CustomStatBuilder.jsx', 'panel'],
  ['components/chart/DrawnThings.jsx', 'panel'], ['components/chart/FormulaNumbers.jsx', 'panel'],
  ['components/chart/HeaderStatPicker.jsx', 'panel'], ['components/chart/IndicatorAlertPopover.jsx', 'panel'],
  ['components/chart/IndicatorHistoryButtons.jsx', 'panel'], ['components/chart/IndicatorHouseTab.jsx', 'panel'],
  ['components/chart/IndicatorLibraryDialog.jsx', 'panel'], ['components/chart/IndicatorMembersTab.jsx', 'panel'],
  ['components/chart/IndicatorPalette.jsx', 'panel'], ['components/chart/IndicatorSettingsDialog.jsx', 'panel'],
  ['components/chart/IndicatorTemplatesBar.jsx', 'panel'], ['components/chart/IndicatorVersionHistory.jsx', 'panel'],
  ['components/chart/OptionsSourcePicker.jsx', 'panel'], ['components/chart/SourceField.jsx', 'panel'],
  ['components/chart/TracingsPanel.jsx', 'panel'], ['components/chart/YourIndicatorActions.jsx', 'panel'],
  ['components/chart/YourIndicatorManage.jsx', 'panel'], ['components/chart/useIndicatorTemplateActions.js', 'panel'],
  ['components/chart/useSymbolDiscovery.js', 'panel'], ['components/chart/EarningsMarkerPopover.jsx', 'panel'],
  ['components/chart/ChartMarginArrows.jsx', 'panel'], ['components/chart/ChartSpokenSummary.jsx', 'panel'],
  ['components/chart/pane/HeaderStatMenu.jsx', 'panel'], ['components/chart/pane/SymbolActionsMenu.jsx', 'panel'],
  ['components/chart/pane/ChartTypeMenu.jsx', 'panel'], ['components/chart/pane/ChartTfBar.jsx', 'panel'],
  ['components/mobile/', 'panel'], ['components/SendToPhoneButton.jsx', 'panel'],
  ['pages/charts/density/', 'panel'], ['pages/charts/widgets/TimeframeMenu.jsx', 'panel'],
  // the screenshot box's last answer ("copied"); the pinned mark's card, gone with its mark
  ['components/chart/ScreenshotPopover.jsx', 'moment'], ['components/chart/chartIq/ChartIqMarkCard.jsx', 'panel'],
  // the line a range press answers with for a few seconds, gone with the ticker or the timeframe (it comes with #6667)
  ['components/chart/RangeHint.jsx', 'moment'],
  // the header's search box: what is being typed
  ['components/chart/SymbolSearch.jsx', 'moment'],
]

/** Folders the pane reaches that are not chart UI: the page's own data and sign-in, one per page or a plain reader. */
export const OUTSIDE = ['context/', 'data/', 'hooks/', 'lib/', 'utils/', 'pages/research/', 'pages/journal-2-0/', 'pages/command/', 'agent/']
