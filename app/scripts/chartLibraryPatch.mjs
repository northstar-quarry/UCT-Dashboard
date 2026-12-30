// Twenty-three exact edits to lightweight-charts' production build, applied at BUILD time by
// `patchChartLibrary()` in vite.config.js. Nothing in node_modules is changed. Edits 1-3 are the
// data layer (below); edits 4-5 stop the series markers plugin copying the whole series on every
// redraw and every data change; edit 6 stops `setData` rebuilding the time scale when no time
// point was added or removed; edit 7 paints what a draw's own layout raised in that draw, and edits
// 8-10 stop a canvas the paint resized asking for a second paint (see their entries in PATCHES).
// Three let a series prepare a coming draw (a range press: its conflated rows and items), two give the objects those edits write to their fields from birth, one keeps a tick from leaving
// another level's merged rows stale, one applies a range in the call, one lets a last-value tag be shown or hidden without
// copying every row of its series, one lays a wider price axis out in the draw that widens it. The last two change what is DRAWN: TradingView's own
// dashes, and a scale number under a value tag.
//
// WHY. Flipping a chart to another symbol calls `series.setData` on every series. The library's
// data layer does work proportional to (time points x series) on EACH of those calls, so a chart
// with S series does S x S x points of work per flip. Measured on production with a CPU profile
// (2026-11-13, ~4,400-bar daily charts carrying the RS suite, about 30 series): `setData` was 343
// of the 740 busy milliseconds of a flip. In a bench of the library alone (30 series x 4,400
// points, real Chromium) one flip cost about 150 ms as shipped and about 45 ms with these edits.
//
// WHAT. Each edit keeps the library's behaviour exactly:
//   1. `timeScalePointTime` walked every row mapped to a time point to return the FIRST row's
//      original time (a `forEach` cannot stop early). It now stops at the first.
//   2. `assignIndexToPointData` rewrote the index of every row at every time point on every call,
//      including when the index had not moved. A row is always created with its point's current
//      index and only this function changes either, so an unmoved point needs no write.
//   3. `businessDayConverter` parsed each 'YYYY-MM-DD' string through `Date` twice for every point
//      of every series. The answer for a string never changes, so it is remembered, as ONE frozen
//      answer every call for that string is handed (the library only reads it).
//
// PROOF. `src/__tests__/chartLibraryPatch.test.js` runs the shipped and the patched build side by
// side through a long seeded sequence of data operations and compares what the public API reports
// after every step; it also counts the work, and shows each edit is needed by leaving it out.
//
// ⛔ The targets are the library's MINIFIED text, so they are tied to one exact version. A library
// upgrade that moves any of them fails the build (and the test) by name: re-derive the edits from
// `node_modules/lightweight-charts/dist/lightweight-charts.development.mjs` (`DataLayer`,
// `timeScalePointTime`, `assignIndexToPointData`, `businessDayConverter`), or delete the ones the
// new version no longer needs.

export const LWC_VERSION = '5.2.0'
export const LWC_TARGET = '/node_modules/lightweight-charts/dist/lightweight-charts.production.mjs'

export const PATCHES = [
  {
    name: 'timeScalePointTime stops at the first row',
    find: 'function cs(t){let i;return t.forEach((t=>{void 0===i&&(i=t.Qr)})),_(i)}',
    replace: 'function cs(t){for(const i of t.values())if(void 0!==i.Qr)return i.Qr;return _(void 0)}',
  },
  {
    name: 'assignIndexToPointData skips a point whose index has not moved',
    find: 'function fs(t,i){t.$n=i,t.GM.forEach((t=>{t.$n=i}))}',
    replace: 'function fs(t,i){t.$n!==i&&(t.$n=i,t.GM.forEach((t=>{t.$n=i})))}',
  },
  {
    name: 'businessDayConverter remembers each date string',
    find: 'function ln(t){let i=t;if(m(t)&&(i=_n(t)),!Ki(i))throw new Error("time must be of type BusinessDay");const n=new Date(Date.UTC(i.year,i.month-1,i.day,0,0,0,0));return{Sf:Math.round(n.getTime()/1e3),xf:i}}',
    // ⚡ (2026-12-12, linked boards: the per-chart setData of a symbol switch) THE REMEMBERED ANSWER IS ONE FROZEN
    // OBJECT, handed to every call for that string. Each call used to copy it into two fresh objects, and that was the
    // largest single item of a daily chart's setData: in a CPU profile of 8 series x 1,200 daily points on the patched
    // build, this function was 28% of the library's own time. The library only READS an internal time (`Sf`, and
    // `xf.year/month/day` in its cache key and its date formatter); frozen, any write would throw in the library's
    // strict code instead of moving another series' time. Measured on a GitHub runner, interleaved, 80 flips each:
    // 8 series x 1,200 daily points 3.92 -> 3.39 ms per flip, x 3,000 10.29 -> 8.65 ms; intraday (numeric times, which
    // never reach this function) 2.85 / 2.92, unchanged. (Rejected in the same run: remembering the conversion per
    // frozen input POINT in a WeakMap: 19-51% SLOWER on points already seen, 50-95% on new ones.)
    replace: 'const uctDayMemo=new Map;function ln(t){const s="string"==typeof t;if(s){const c=uctDayMemo.get(t);if(void 0!==c)return c}let i=t;if(m(t)&&(i=_n(t)),!Ki(i))throw new Error("time must be of type BusinessDay");const n=new Date(Date.UTC(i.year,i.month-1,i.day,0,0,0,0)),r=Math.round(n.getTime()/1e3);if(s&&uctDayMemo.size<5e4){const c=Object.freeze({Sf:r,xf:Object.freeze({day:i.day,month:i.month,year:i.year})});return uctDayMemo.set(t,c),c}return{Sf:r,xf:i}}',
    introduces: ['uctDayMemo'],
  },
  // ⭐ THE SERIES MARKERS PLUGIN COPIED THE WHOLE SERIES (2026-11-19). `createSeriesMarkers` (the
  // chart's BUY/SELL, earnings and event markers) called `series.data()`, which rebuilds every row
  // of the series as a new object, in two places: its pane view on EVERY redraw (each pan, zoom and
  // crosshair frame), and its marker re-index after EVERY data change (each live tick's update()).
  // On a 50,000-bar hourly chart that is a 50,000-object copy per frame and per tick. Measured on
  // production data (real Chrome, 60m list flips): the product's whole-series copies were 99-140 ms
  // of each flip's first 700 ms of main-thread work.
  {
    name: 'series markers: the redraw no longer copies the series for a check that never fires',
    // `data()[0]` is a row object or undefined, never null: the early return is unreachable. The
    // copy it made is the only thing the line did.
    find: 'if(null===this.Te.data()[0])return;',
    replace: '/*uct:markers-redraw-no-copy*/',
  },
  {
    name: 'series markers: the re-index reads the first bar, not a copy of every bar',
    // The copy was read for its length and its first row's time only. `dataByIndex` with the most
    // negative index and NearestRight (1) is that first row, or null for an empty series: the same
    // row the copy's [0] was (the library's own binary search over the same rows).
    find: 'i=this.Te?.data();if(null==t.getVisibleLogicalRange()||!this.Te||0===i.length)return void(this.US=[]);const n=t.timeToIndex(u(i[0].time),!0);',
    replace: 'i=this.Te?.dataByIndex(-9007199254740991,1);if(null==t.getVisibleLogicalRange()||!this.Te||null==i)return void(this.US=[]);const n=t.timeToIndex(u(i.time),!0);',
  },
  // ⭐ A SERIES REPLACED ON THE SAME TIMES NO LONGER REBUILDS THE TIME SCALE (2026-11-19).
  // `setSeriesData` first removed the series from every time point and counted ANY removal as a
  // change of the time scale, so EVERY `setData` on a chart with more than one series rebuilt the
  // whole time scale: one object per time point, a sort, and a walk comparing it to the old one.
  // A symbol flip calls `setData` on every series (candles, volume, the moving averages), so an
  // hourly chart of 45,000 points paid that rebuild six times per flip, though only the call that
  // adds a time point and the call that empties one can change the scale at all.
  // The time scale changes exactly when a time point is created (the library already notes that)
  // or a point is left with no series and removed by its own cleanup (now noted by the cleanup
  // shrinking the point map). With neither, the rebuilt scale has the same keys in the same order,
  // and the library's own comparison of old and new returns "unchanged" and keeps the old scale
  // object, so skipping the rebuild changes nothing anyone can see.
  // Measured 2026-11-19 (real Chromium, the library alone, candles + volume + 4 lines x 45,000
  // hourly points, both builds interleaved in one page, three runs): a flip 131-144 ms -> 105-108 ms.
  {
    name: 'setSeriesData rebuilds the time scale only when a time point is added or removed',
    find: 'else for(const i of this.ng)i.pointData.GM.delete(t)&&(s=!0);let r=[];if(0!==i.length){const n=i.map((t=>t.time)),e=this.xu.createConverterToInternalObj(i),h=os(t.bh()),a=t.ll(),l=t.ol();r=i.map(((i,r)=>{const o=e(i.time),_=this.xu.key(o);let u=this.QM.get(_);void 0===u&&(u=_s(o),this.QM.set(_,u),s=!0);const c=h(o,u.$n,i,n[r],a,l);return u.GM.set(t,c),c}))}n&&this.eg(),this.rg(t,r);',
    replace: 'else for(const i of this.ng)i.pointData.GM.delete(t);let r=[];if(0!==i.length){const n=i.map((t=>t.time)),e=this.xu.createConverterToInternalObj(i),h=os(t.bh()),a=t.ll(),l=t.ol();r=i.map(((i,r)=>{const o=e(i.time),_=this.xu.key(o);let u=this.QM.get(_);void 0===u&&(u=_s(o),this.QM.set(_,u),s=!0);const c=h(o,u.$n,i,n[r],a,l);return u.GM.set(t,c),c}))}n&&(n=this.QM.size,this.eg(),n!==this.QM.size&&(s=!0)),this.rg(t,r);',
  },
  // ⭐ ONE CHANGE, ONE PAINT (2026-11-21). The chart widget's draw (`_drawImpl`, `MM` here) lays the
  // chart out first on a full update (`_updateGui`: pane widgets, then `_adjustSizeImpl`, which
  // measures every price axis and sets every pane's size), then paints. Laying out RAISES
  // invalidations of its own: setting a pane's height or the chart's width recalculates every pane
  // (`recalculateAllPanes` -> `Pane.recalculate` -> `lightUpdate`), and a price axis whose labels
  // grew asks for a full update (`PriceAxisWidget._onMarksChanged` -> `fullUpdate`). The widget
  // clears its pending mask at the START of a draw, so each of those schedules ANOTHER frame:
  //   * the light one always, though the paint that follows in the same draw already shows the
  //     recalculated panes: a second paint of the same picture;
  //   * the full one is folded back into the draw (the library's own `3===this.iM?.ls()` step), and
  //     the relayout that fold runs raises the light one again.
  // Measured on eight real-Chrome list flips of the production build (2026-11-20, CPU samples):
  // one switch cost each chart THREE paints in three consecutive frames (full, full, light), about
  // 13 ms of the flip's 51 ms of chart paint for the second and third. Edits 8-10 take the other
  // repaint a resized canvas asked for.
  // The edit keeps the library's draw as it is (its one full fold included) and adds one step before
  // the paint: a pending update of light level or lower, raised by this draw's own layout and carrying
  // no time-scale work, is merged into the draw's mask (its autoscale flags applied first, as the next
  // frame's draw would apply them) and painted by this draw. The frame it asked for then finds nothing
  // to do. A FULL update still pending there (a relayout that grew an axis again), anything raised
  // DURING the paint itself, and any pending time-scale work still get their own frame, as before.
  // (A draw handed the pending mask itself, as `takeScreenshot` does, merges nothing: `iM !== t`.)
  {
    name: 'a draw paints what its own layout raised, in the same frame',
    find: 'MM(t,i){const n=t.ls();3===n&&this.VM(),3!==n&&2!==n||(this.BM(t),this.EM(t,i),this._M.kt(),this.Gw.forEach((t=>{t.sw()})),3===this.iM?.ls()&&(this.iM.Ss(t),this.VM(),this.BM(this.iM),this.EM(this.iM,i),t=this.iM,this.iM=null)),this.km(t)}',
    replace: 'MM(t,i){const n=t.ls();3===n&&this.VM(),3!==n&&2!==n||(this.BM(t),this.EM(t,i),this._M.kt(),this.Gw.forEach((t=>{t.sw()})),3===this.iM?.ls()&&(this.iM.Ss(t),this.VM(),this.BM(this.iM),this.EM(this.iM,i),t=this.iM,this.iM=null),null!==this.iM&&this.iM!==t&&2>=this.iM.ls()&&0===this.iM.bs().length&&(this.BM(this.iM),this.iM.Ss(t),t=this.iM,this.iM=null)),this.km(t)}',
  },
  // ⭐ …AND A CANVAS RESIZED BY THE PAINT ASKS FOR NO SECOND PAINT (2026-11-21). Every widget (a pane, a
  // price axis, the time axis) listens to its canvases' "suggested bitmap size changed" and asks for a light
  // update, so a canvas the layout resized is redrawn at its new size. The paint then APPLIES the suggestion
  // (`applySuggestedBitmapSize`, the first thing each widget's paint does) and fancy-canvas reports that as a
  // change too: from the size it suggested to none (`_emitSuggestedBitmapSizeChanged(old, null)`). The widget
  // asked for another light update, and the frame after every resize repainted the picture the paint had just
  // drawn at the applied size. A report whose new suggestion is NONE has nothing left to show (the bitmap is
  // already that size, or already the canvas' size) and now asks for nothing; a new suggestion still does.
  {
    name: 'an applied canvas size asks for no second paint (price axis)',
    find: 'this.hm=()=>{this.rm||this.yt.am().Qt().mr()},this.lm=()=>{this.rm||this.yt.am().Qt().mr()}',
    replace: 'this.hm=(t,i)=>{this.rm||null===i||this.yt.am().Qt().mr()},this.lm=(t,i)=>{this.rm||null===i||this.yt.am().Qt().mr()}',
  },
  {
    name: 'an applied canvas size asks for no second paint (pane)',
    find: 'this.hm=()=>{this.rm||null===this.Zm||this.sn().mr()},this.lm=()=>{this.rm||null===this.Zm||this.sn().mr()}',
    replace: 'this.hm=(t,i)=>{this.rm||null===this.Zm||null===i||this.sn().mr()},this.lm=(t,i)=>{this.rm||null===this.Zm||null===i||this.sn().mr()}',
  },
  {
    name: 'an applied canvas size asks for no second paint (time axis)',
    find: 'this.hm=()=>{this.rm||this.qv.Qt().mr()},this.lm=()=>{this.rm||this.qv.Qt().mr()}',
    replace: 'this.hm=(t,i)=>{this.rm||null===i||this.qv.Qt().mr()},this.lm=(t,i)=>{this.rm||null===i||this.qv.Qt().mr()}',
  },
  // ⭐ EVERY LIVE update() REBUILT AN INDEX ARRAY AS LONG AS THE WHOLE SERIES (2026-11-30, noon profiles of run
  // 46466791058: ~47 MB/s allocated while live, ~80% inside the library, its top entry the anonymous `map` callback).
  // `PlotList.setData` (`ht`) is called for EVERY data change, live updates included, and rebuilt `this.kh` (the series'
  // time indices) with `rows.map(row => row.$n)`: on a 20,000-row series that is a 20,000-slot array per update per
  // series, ~6 series per live tick. A live update hands the SAME rows array back, changed in place (its newest row
  // replaced, one row pushed, or a held row replaced by a historical update), so the index array changes in at most its
  // last slot. Kept and patched in place then; rebuilt as before whenever the rows array is another one, its length
  // moved by more than one, or its first / previous-newest index moved (a time-scale insertion re-indexes rows).
  // The two caches cleared beside it are cleared as before (autoscale, the price line and row search stay exact).
  {
    name: 'a live update re-indexes only the newest row, not the whole series',
    find: 'ht(t){this.yh.clear(),this.Ch.clear(),this.xh=t,this.kh=t.map((t=>t.$n))}',
    replace: 'ht(t){this.yh.clear(),this.Ch.clear();const i=this.kh,n=t.length;t===this.xh&&void 0!==i&&n>0&&(n===i.length||n===i.length+1)&&i[0]===t[0].$n&&(n<2||i[n-2]===t[n-2].$n)?n>i.length?i.push(t[n-1].$n):i[n-1]=t[n-1].$n:this.kh=t.map((t=>t.$n)),this.xh=t}',
  },
  // ⚡ (2026-12-01, the zoomed-out conflation switch, chart/conflationSwitch.js) A HISTORICAL UPDATE IS APPLIED WHILE THE
  // LIBRARY CONFLATES. 5.2 refuses `update(p, true)` whenever the series is conflating (zoomed out, bars narrower than a
  // pixel), so at every minute roll (the feed's final restates the minute that closed while the series already holds the
  // new one) StockChart's append path fell back to a full `setData` of EVERY series of the chart. The refusal guards
  // nothing the library needs: every update hands the series its rows again (`series.ht`), which clears the series'
  // conflated rows (`this.va.clear()`). ⛔ (corrected 2026-12-27, review of #6581) that alone did NOT make the next draw
  // conflate from scratch: the ConflationEngine keeps its own merged rows per rows array, checked against a hash of the
  // count and the first and last index, and a historical replace changes none of them, so the drawn candle stayed the
  // pre-correction one (k = N-2 and N-40, zoomed out). Edit D ("a tick ... keeps no other conflation level") drops EVERY
  // engine level on a historical update, the drawn one included: the next draw merges the rows as they are, as after a
  // full set. The historical row is written in the data layer as it is when conflation is off.
  // Rail: conflationSwitch.test.js C4 (accepted; drawn byte-identical to a fresh setData of the same rows).
  {
    name: 'a historical update is applied while the library conflates (the next draw re-conflates)',
    find: 'if(n&&t.Na())throw new Error("Historical updates are not supported when conflation is enabled. Conflation requires data to be processed in order.");',
    replace: '/*uct: a historical update under conflation is applied*/',
  },
  // ⚡ (2026-12-26, the speed rig's range presses, R3) A RANGE PRESS'S DRAW, PREPARED BEFORE THE PRESS. Under conflation
  // (chart/conflationSwitch.js) a draw at a zoom level the series last drew at another level does two things for EVERY
  // series, over every row the library holds, before it draws a pixel: builds that level's merged rows
  // (`_internal_conflatedBars` -> `_regenerateConflatedDataByFactor`; a `setData` drops them all), and rebuilds the pane
  // view's items from them (SeriesPaneViewBase `_makeValid`: a changed conflation key sets `_dataInvalidated`, and
  // `_fillRawPoints` maps every row to a fresh item). Measured on a production build at 3x CPU (tools/range_press_timing.py,
  // 5m, 40,560 rows): the first 3M / 1Y / 6M press after the series were set drew in 58-216 ms, the same press again in
  // 13-32; with the merged rows built ahead, the items alone still held the first press at 78-102 ms.
  // Three edits, used only by `series.prepareConflation(barSpacing)` (StockChart's range preparation, chart/prepareFrame.js):
  //   A. the series API asks the series for the level a draw at that bar spacing uses (the library's own factor rule, `Sr`
  //      over `_getConflationParams` `ml`), builds its merged rows with the library's own routine and cache
  //      (`_precomputeConflationLevel` `gl`: nothing when held or empty), and has the pane view build that level's items;
  //      (The items are keyed by the TIME SCALE's level, `Qc()` with its threshold; the rows by the SERIES' factor, its own
  //      `conflationThresholdFactor` or else the time scale's. They name the same level only while no series sets its own
  //      threshold, as the app sets none: chart/conflationSwitch.js. A level prepared and never drawn is only wasted work:
  //      the draw takes kept items by the level it actually draws at.)
  //   B. a series answers `uctF` as its conflation factor while it is set (only inside A: the items of the coming level are
  //      built by the series' own `_fillRawPoints` from that level's merged rows);
  //   C. the pane view keeps the items of the level it leaves and of a prepared level (two at most, `uctK`), and takes them
  //      back when the time scale arrives at that level, instead of rebuilding them. Any data or options change of the
  //      series drops every kept level (`_dataInvalidated` / `_optionsInvalidated` clear them before the rebuild, as they
  //      would rebuild). A kept level's items are the very objects `_fillRawPoints` built from the same rows: coordinates are
  //      converted again for the new view (`_makeValidImpl`, as on every view change), so what is drawn is the same.
  //      A series changed since its last draw (data or options not yet taken) prepares nothing: its draw rebuilds anyway.
  //      A level neither kept nor prepared is built as before (`_fillRawPoints`), WITHOUT dropping the kept ones: only a
  //      data or options change drops them (review of #6581: a miss at one level had dropped the prepared other one).
  //      MEMORY (review of #6581, F4: an item is ~282 B for a candle, ~122 B for a line or histogram, on V8): a level is
  //      kept only while it is small. The level LEFT is kept only when it is conflated (factor > 1: factor 1 is one item
  //      per held row, the cheapest to rebuild for its size) and holds at most 20,000 items; a prepared level over 20,000
  //      items is not kept either (its press rebuilds, as on the shipped build). At most two levels are kept per series.
  // A prepared level whose series a tick or a re-set changes before the press is dropped, and the draw builds it as before.
  // Rail: chartLibraryPrepareConflation.test.js (drawn identically to a draw that prepared nothing, on the patched build).
  {
    name: 'a series can prepare its draw at a coming bar spacing (A: the series API)',
    find: 'seriesType(){return this.ae.bh()}lastValueData(t){',
    replace: 'seriesType(){return this.ae.bh()}prepareConflation(t){const i=this.ae,o=i.Qt().Et().N();if(!o.enableConflation||!(t>0))return 1;const{pl:n,vl:s}=i.ml(),e=i.pa.Sr(t,n,s);e>1&&i.gl(e);const k=i.pa.Sr(t,n,o.conflationThresholdFactor??1),v=i.Yh;if(v&&v.uctPrep){i.uctF=e;try{v.uctPrep(k)}finally{i.uctF=void 0}}return e}lastValueData(t){',
    introduces: ['prepareConflation', 'uctF', 'uctPrep'],   // (B and C use these names too: checked here, before any is written)
  },
  {
    name: 'a series can prepare its draw at a coming bar spacing (B: the factor while preparing)',
    find: 'Fa(){const{fl:t,pl:i,vl:n}=this.ml();return this.pa.Sr(t,i,n)}',
    replace: 'Fa(){if(void 0!==this.uctF)return this.uctF;const{fl:t,pl:i,vl:n}=this.ml();return this.pa.Sr(t,i,n)}uctDrop(a){const n=!a&&this.Na()?this.Fa():0,h=this.pa.br.get(this.qt.Bh());if(h)for(const k of[...h.Pr.keys()])k!==n&&h.Pr.delete(k)}',
    introduces: ['uctDrop'],   // (used by D)
  },
  {
    name: 'a series can prepare its draw at a coming bar spacing (C: the pane view keeps prepared levels)',
    find: 'yg(){const t=this.le.Et(),i=t.N().enableConflation?t.Qc():0;i!==this.xg&&(this.Mg=!0,this.xg=i),this.Mg&&(this.Dg(),this.Mg=!1),this.gg&&(this.Tg(),this.gg=!1),this.wg&&(this.Ig(),this.wg=!1)}',
    replace: 'yg(){const t=this.le.Et(),i=t.N().enableConflation?t.Qc():0;if(i!==this.xg){const m=this.uctK;let c;m&&(this.xg>1&&this.bg.length<=2e4&&m.set(this.xg,this.bg),c=m.get(i),m.delete(i),this.uctKeep());this.xg=i,c?this.bg=c:this.Mg||this.Dg()}this.Mg&&(this.uctK&&this.uctK.clear(),this.Dg(),this.Mg=!1),this.gg&&(this.uctK&&this.uctK.clear(),this.Tg(),this.gg=!1),this.wg&&(this.Ig(),this.wg=!1)}uctKeep(){const m=this.uctK;for(const k of m.keys()){if(m.size<=2)break;m.delete(k)}}uctPrep(k){if(this.Mg||this.gg)return;const t=this.le.Et();if(!t.N().enableConflation)return;const m=this.uctK||(this.uctK=new Map);if(k===this.xg||m.has(k))return;const b=this.bg;this.Dg(),this.bg.length<=2e4&&m.set(k,this.bg),this.bg=b,this.uctKeep()}',
    introduces: ['uctK', 'uctKeep'],
  },
  // B2 / C2. ⚡ (2026-12-27, the cloud A/B of #6581: the ticker click's p90 read worse; no work of A-D runs on a click, so the
  //    one candidate left) ONE SHAPE FROM BIRTH. A and C wrote `uctF` (the series) and `uctK` (its pane view) only at the
  //    first preparation, so every prepared series and pane view changed hidden class mid-session, and the library's hot
  //    functions then saw two shapes of each (polymorphic inline caches, a deopt per function on the first one). The
  //    constructors now set both, as the library's own fields are set: `uctF` undefined (Fa: "not preparing"), `uctK` null
  //    (C: "nothing kept"; uctPrep makes the map on first use). No behaviour changes: every reader already treats an
  //    absent value as these. (The names are introduced by A and C, checked there; these run after them.)
  //    Rail: chartLibraryPatch.test.js "both objects carry the preparation's fields from birth".
  {
    name: 'a series carries the preparation factor from birth (B2: uctF in the series constructor)',
    find: 'this.pa=new Ct,this.va=new Map,this.ma=null,',
    replace: 'this.pa=new Ct,this.uctF=void 0,this.va=new Map,this.ma=null,',
  },
  {
    name: 'a pane view carries its kept levels from birth (C2: uctK in the pane view constructor)',
    find: 'this.Sg=null,this.xg=-1,this.ae=t,this.le=i,this.Cg=n}',
    replace: 'this.Sg=null,this.xg=-1,this.uctK=null,this.ae=t,this.le=i,this.Cg=n}',
  },
  // D. ⛔ A TICK THAT REPLACES THE LAST BAR KEEPS NO OTHER LEVEL'S MERGED ROWS; A HISTORICAL UPDATE KEEPS NONE. The library's merged rows are cached per
  //    rows array and per level (`ConflationEngine`, a WeakMap keyed by the series' rows), checked against a hash of the
  //    rows' count and first and last index. `update()` on the last bar replaces it IN the same array (same count, same
  //    indices: the hash holds) and refreshes only the level drawn now (`_updateConflationForLastBar`); every other level
  //    cached for those rows, and the halves the drawn one was merged from, keep the old last bar. Found by this rail's P4
  //    (a level prepared at rest, a tick, the press: the last candle drawn as before the tick), and the shipped build has the
  //    same hole without any preparation (zoom out, back in, a tick, out again). Every level but the one drawn now is
  //    dropped on such a tick, before the library refreshes that one: the next draw at another level merges it from the
  //    rows as they are. (A new bar or a re-set changes the count or the array: the cache clears itself, as it did.)
  //    A historical update (`update(p, true)`: the data layer's corrections, the feed's FINAL restate of the closed
  //    minute, data/barStore/diffRenderer.js, chart/legacyLiveWriters.js) replaces a row inside the same array too, and
  //    the library refreshes NO level for it (`_g` writes the row only): every level is dropped, the drawn one included.
  //    (Review of #6581: a correction between the rest and the press drew the prepared level's old candle; the shipped
  //    build and edit 14 had the same hole for a correction while zoomed out. Rail P9.)
  {
    name: 'a tick that replaces the last bar keeps no other conflation level, a historical update none',
    find: 'n?this._g(t,u,h.$n):c&&t.Na()&&hs(u)?(t.Rr(u),this.ug(t,u)):this.ug(t,u)',
    replace: 'n?(t.uctDrop(!0),this._g(t,u,h.$n)):(c&&t.uctDrop(),c&&t.Na()&&hs(u)?(t.Rr(u),this.ug(t,u)):this.ug(t,u))',
  },
  // ⚡ (2026-12-26, the speed rig's range presses, R10: "2-4 frames between the input and the paint, no long task") A RANGE
  // PRESS'S VIEW IS THE CHART'S VIEW FROM THE PRESS ON. `setVisibleLogicalRange` only queues the range: the time scale takes
  // it in the next animation frame's draw (`_applyTimeScaleInvalidations`), so until that draw the chart still reports the
  // old view, and every visible-range listener (the switch-speed meter's "the view moved", the label and overlay updates,
  // the speed rig's own read) first hears of the press INSIDE that draw: what they then ask for (a frame, a render) lands
  // a frame later. Measured (tools/range_press_timing.py, 5m, 3x CPU): drawn in the first frame after the press 9/9, seen
  // moved by a read at the start of a frame only in the second, 9/9.
  // `setVisibleLogicalRangeNow(range)` queues the range exactly as `setVisibleLogicalRange` does AND applies it to the time
  // scale in the call (`Jc`, the very call the draw makes for it): the chart reports the new view at once, the listeners
  // run in the press, and what they ask for is in the press's first frame. The queued range is applied again by that draw,
  // as before, so the view drawn is the one the shipped build draws (a change in between, a resize, lands the same way).
  // Used by the range bar only (StockChart applyRange / centerFirstBar). Rail: chartLibraryRangeNow.test.js.
  {
    name: 'a logical range can be applied in the call as well as queued',
    find: 'setVisibleLogicalRange(t){o(t.from<=t.to,"The from index cannot be after the to index."),this.sn.tf(t)}resetTimeScale(){',
    replace: 'setVisibleLogicalRange(t){o(t.from<=t.to,"The from index cannot be after the to index."),this.sn.tf(t)}setVisibleLogicalRangeNow(t){this.setVisibleLogicalRange(t),this.ia.Jc(t)}resetTimeScale(){',
    introduces: ['setVisibleLogicalRangeNow'],
  },
  // ⚡ (2026-12-28, the dates-and-ranges build) A LAST-VALUE TAG SHOWN OR HIDDEN COPIES NO ROW. `applyOptions` marks the pane
  // view's items for new options whatever the option was, and the next draw then copies EVERY item with its bar's colours
  // computed again (`_updateOptions`, `Tg`: one object per row the series holds). `lastValueVisible` is read by the price
  // axis and the price line only: no item, colour or coordinate depends on it. A view the app moves takes the newest bar
  // off screen or brings it back, and #6577 sets every series' tag in the press, before the moved view's first frame (on
  // the shipped timing they were set two frames later), so that copy landed IN the press's frame: 5 series x 8,000 rows =
  // 40,000 items copied, counted on the patched build. It also dropped the levels a range press had prepared (edit C clears
  // them on an options change). An options object that holds `lastValueVisible` alone now only marks the view moved
  // (`wg`, as every pan does); any other option, alone or beside it, copies the items as before.
  // Rail: chartLibraryPrepareConflation.test.js, F1-F3 (drawn call for call as without this edit).
  {
    name: 'a last-value tag shown or hidden copies no row of its series',
    find: 'i.Ta(this),i.Ra(),this.Yh.kt("options")}',
    replace: 'i.Ta(this),i.Ra(),this.Yh.kt(Object.keys(t).every((t=>"lastValueVisible"===t))?void 0:"options")}',
  },
  // ── TradingView's own dashes ──
  // Two more line styles beside the library's five: 5 = dashes of 5 widths, 6 apart; 6 = dots of 1 width, 3 apart. A level or a plot
  // of a Pine script asks for them (`engine/tvDashes.js`, read off TradingView's own pixels). A number the library does not know is a
  // solid line, so a chart on the shipped build still draws the line.
  {
    name: 'two more line styles: the dashes and dots TradingView draws',
    find: 'case 4:return[i,4*i]}',
    replace: 'case 4:return[i,4*i];case 5:return[5*i,6*i];case 6:return[i,3*i]}',
  },
  // ⚡ (2026-12-29, the PC pair of the dates-and-ranges build 2: BC and ERNA 5m, 3M right after a ticker click, the view's left
  // edge moved 0.86% about 50 ms after the paint) A WIDER PRICE AXIS IS LAID OUT IN THE DRAW THAT WIDENS IT. A view whose labels
  // are longer (more volume, one more digit) needs a wider axis, so a narrower plot. The library means to do both in one
  // draw (`_drawImpl`: "drawn right away to avoid flickering"): it applies the range, has each axis rebuild its labels, and
  // when one asks for more width it lays the chart out and applies the range AGAIN before it paints. But the axis reads its
  // labels from a cache that is dropped only when the price range is computed, and that is lazy: right after the range moved
  // the cache still held the OLD view's labels, so nothing asked. The paint then computed the range, found the longer labels
  // and asked for a layout in the NEXT frame, which has no range to apply: the plot narrows, the bars keep their width, and
  // the left edge moves. The axis now has its scale compute the price range first (`_internal_isEmpty`, whose first act that
  // is: `Gi` -> `jo`), so the library's own rule works as written. Nothing else changes: the paint computed the same range
  // a moment later, and a scale already computed does nothing. Both ways of setting a range had it, the queued one too.
  // Rails: chartLibraryAxisWidth.test.js, StockChart.rangeAxisWidth.test.jsx.
  {
    name: 'a wider price axis is laid out in the draw that widens it',
    find: 'kt(){this.Ki?.El()}',
    replace: 'kt(){this.Ki?.Gi(),this.Ki?.El()}',
  },
  // ⭐ (2026-12-25, member census) A SCALE NUMBER UNDER A VALUE TAG IS NOT DRAWN. The library writes every tick label of a
  // price scale and paints the value tags (last values, price lines, the primitives' own) over them, so half a number showed
  // above or below a tag: most of all in a short pane, where two or three numbers share the height with its tags.
  // TradingView leaves out the numbers a tag covers. `PriceAxisWidget._drawTickMarks` (`Im`) is the one place every price
  // scale of every pane draws them: it now skips a mark whose text line touches a tag that will be drawn. The tags are asked
  // for as `_drawBackLabels` asks (`xm`, visible on the axis, with a text), at the height they were moved to (`Hi`, set by
  // `_alignLabels` earlier in the same paint) and their drawn height (font, padding and the added padding of `Ai`).
  // The marks themselves are untouched: the axis is as wide as before, and a number is back once its tag has moved on.
  // The crosshair's label is drawn on a canvas of its own and hides nothing. Rail: chartLibraryTagTicks.test.js.
  {
    name: 'a price scale leaves out the numbers a value tag covers',
    find: 'Im(t){if(null===this.Qv||null===this.Ki)return;const i=this.Ki.El(),n=this.Ki.N(),s=this.gm(),',
    replace: 'Im(t){if(null===this.Qv||null===this.Ki)return;const n=this.Ki.N(),s=this.gm(),uctTags=this.xm().filter((t=>t.ji()&&""!==t.ri())).map((t=>[t.Hi(),(t.$t(s)+t.Ai.Ri+t.Ai.Ti+s.k)/2])),i=this.Ki.El().filter((t=>!uctTags.some((i=>Math.abs(t.Rl-i[0])<i[1])))),',
    introduces: ['uctTags'],
    looks: true,       // changes what is drawn, on purpose (the paint rail compares every other edit with the shipped picture)
  },
]

const occurrences = (code, needle) => code.split(needle).length - 1

/**
 * The patched source. Throws, naming the edit, unless every edit's target is present exactly once.
 * `leaveOut` (tests only) skips the named edits, to show each one is needed.
 */
export function patchLightweightCharts(code, leaveOut = []) {
  let out = code
  for (const p of PATCHES) {
    if (leaveOut.includes(p.name)) continue
    const n = occurrences(out, p.find)
    if (n !== 1) {
      throw new Error(`chart library patch "${p.name}": expected its target once and found it ${n} times. `
        + `lightweight-charts is no longer the ${LWC_VERSION} build these edits were written for: see scripts/chartLibraryPatch.mjs.`)
    }
    for (const id of p.introduces || []) {
      if (occurrences(out, id) !== 0) throw new Error(`chart library patch "${p.name}": the name ${id} is already used by the library`)
    }
    out = out.replace(p.find, () => p.replace)
  }
  return out
}

/** The Vite plugin: patch the library's production build as it is bundled, and refuse a build that bundled it unpatched. */
export function patchChartLibrary() {
  let patched = false
  const slashed = (id) => String(id).split('\\').join('/').split('?')[0]
  return {
    name: 'uct-chart-library-data-layer',
    apply: 'build',
    enforce: 'pre',
    buildStart() { patched = false },
    transform(code, id) {
      const file = slashed(id)
      if (!file.includes('/lightweight-charts/dist/')) return null
      if (!file.endsWith(LWC_TARGET)) {
        throw new Error(`chart library patch: the build bundled ${file}, not ${LWC_TARGET}; the edits were written for that file only`)
      }
      const out = patchLightweightCharts(code)
      patched = true
      return { code: out, map: null }
    },
    // A build that bundled the library by a path the transform did not recognise would ship it
    // unpatched and say nothing.
    buildEnd(error) {
      if (error || patched) return
      const library = [...this.getModuleIds()].map(slashed).find((id) => id.includes('/lightweight-charts/'))
      if (library) this.error(`chart library patch: ${library} was bundled without its data-layer edits`)
    },
  }
}
