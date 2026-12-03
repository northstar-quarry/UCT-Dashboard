# Margin Arrows Visible Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the chart margin arrows always visible in an auto-contrast color that fits the canvas, customizable in settings and by right-click, with the gap arrow at the bottom of the price pane.

**Architecture:** A pure ink module picks a WCAG-4.5 ink per arrow from the canvas color at its height. `ChartMarginHandles` follows every chart (no hover gate, still no layout read), writes per-handle CSS vars, draws SVG arrows (filled = set, hollow = auto), and reports right-clicks. StockChart owns a small color popover and passes the canvas ends and the saved color.

**Tech Stack:** React 18, lightweight-charts v5, CSS modules, vitest + Testing Library. All paths below are under `app/src/`.

**Spec:** `docs/superpowers/specs/2026-12-02-margin-arrows-visible-design.md`

## Global Constraints

- Contrast: auto ink >= 4.5:1 (WCAG relative luminance) against the canvas color at the arrow's height.
- Saved field: `scaleTime.handleColor`, `#rrggbb` lowercase; absent = Auto. Nothing else in `scaleTime` changes.
- No layout read in the frame chain; frames only via `sharedRaf`/`sharedCaf`; an unchanged `place()` writes nothing.
- Switch budget 40 ms; speed-rig A/B before ship.
- Copy: "Arrow color", "Auto color", "Reset this margin", "Custom...".

## Review Focus

1. A canvas that is unparseable or `transparent` (themes, sunrise): the arrows must still draw in a readable fallback ink, never vanish. -> Task 1 test `fallback`.
2. A chart whose candles' pane is not the first pane, or has 2+ panes below (volume + RSI): the gap arrow sits at the candles' pane bottom. -> Task 3 test G2.
3. A right-click on an arrow while the chart's own context menu listener is on an ancestor: only the arrow picker opens. -> Task 3 test R1 + Task 5 test.
4. A saved `handleColor` that is junk (`'red'`, `'#12345'`, a number) from an old/foreign blob: dropped to Auto, no crash. -> Task 2 test.
5. A flip that retargets the hidden double-buffer chart: its arrows are correct the moment it is shown, with no pointer move. -> Task 3 test H1.

---

### Task 1: Ink module

**Files:**
- Create: `components/chart/marginArrowInk.js`
- Test: `components/chart/marginArrowInk.test.js`

**Interfaces:**
- Consumes: `parseColor`, `sampleGradient` from `utils/dividerColor.js`.
- Produces: `contrastRatio(a: [r,g,b], b: [r,g,b]) -> number`; `marginInkFor(canvas: string, custom?: string|null) -> { ink: string, halo: string }` (always returns; `rgb(r, g, b)` strings); `canvasAt(top: string, bottom: string, t: number) -> string`.

- [ ] **Step 1: Write failing tests** `marginArrowInk.test.js`: for canvases `#ffffff`, `#fdf6e3` (cream), `#bfe9e6` (owner's teal), `#808080`, `#0e0f0d`, `#16233b`, `#ff0000`: `contrastRatio(parseColor(ink), parseColor(canvas)) >= 4.5`; light canvas -> ink luminance below canvas, dark -> above; `halo === canvas` (normalized rgb). `custom='#ff00aa'` -> ink `rgb(255, 0, 170)`, halo still the canvas. `fallback`: `marginInkFor('transparent')` and `marginInkFor('nonsense')` return `{ ink: 'rgb(216, 210, 194)', halo: 'rgb(14, 15, 13)' }`. `canvasAt('#000000', '#ffffff', 0.5)` is `rgb(128, 128, 128)`; `canvasAt(x, x, t)` is x.
- [ ] **Step 2:** `cd app && npx vitest run src/components/chart/marginArrowInk.test.js` -> FAIL (module missing).
- [ ] **Step 3: Implement.** WCAG luminance (sRGB linearization) for `contrastRatio`. Ink: mix the canvas toward black (canvas WCAG luminance > 0.18) or white (otherwise) at 0.55, 0.65, ... 1.0, first step reaching 4.5 wins. `canvasAt` = `sampleGradient` falling back to `top`.
- [ ] **Step 4:** same command -> PASS.
- [ ] **Step 5:** commit `feat(chart): margin-arrow ink that clears 4.5:1 on any canvas`.

### Task 2: Saved color field

**Files:**
- Modify: `components/chart/chartViewOptions.js` (`sanitizeScaleTime`, new accessor next to `bottomMarginOf`)
- Test: `components/chart/chartMarginsTc2000.test.js` (new `describe('arrow color')`)

**Interfaces:**
- Produces: `marginHandleColorOf(cs) -> '#rrggbb' | null`. `scaleTimePatch(cs, 'handleColor', hex|null)` works unchanged once sanitize keeps the field.

- [ ] **Step 1: Failing tests:** absent -> null; `'#FF00AA'` -> `'#ff00aa'`; `'red'`, `'#12345'`, `7`, `'#ff00aa80'` -> null and dropped by `sanitizeScaleTime`; `scaleTimePatch({scaleTime:{topMargin:20}}, 'handleColor', '#00ff00')` -> `{ scaleTime: { topMargin: 20, handleColor: '#00ff00' } }`; patch with null removes only `handleColor`; survives `mergeChartSettings`.
- [ ] **Step 2:** `npx vitest run src/components/chart/chartMarginsTc2000.test.js` -> FAIL.
- [ ] **Step 3:** implement (regex `/^#[0-9a-f]{6}$/i`, lowercased).
- [ ] **Step 4:** PASS. **Step 5:** commit `feat(chart): save the margin-arrow color`.

### Task 3: Handles: always followed, gap in the price pane, ink, SVG, right-click

**Files:**
- Modify: `components/chart/ChartMarginHandles.jsx`
- Modify: `components/StockChart.module.css` (`.margin*` rules, lines ~2119-2158)
- Test: `components/chart/ChartMarginHandles.noLayoutRead.test.jsx` (rewrite the A/B/T/S groups whose premise was hover-only; keep every "reads nothing" assertion)

**Interfaces:**
- Consumes: Task 1 `marginInkFor`, `canvasAt`.
- Produces: new props `canvasTop: string`, `canvasBottom: string`, `handleColor: string|null`, `onHandleMenu(which: 'top'|'bottom'|'gap', clientX: number, clientY: number)`. Handles expose `data-ink` (the ink string) for tests and the harness.

- [ ] **Step 1: Failing tests** (same mock chart as the file uses today):
  - A1' a mount places in its first frame with no pointer, reading nothing (the box from the observer / first measure only).
  - A2' a range change on an unhovered chart places in one shared frame and reads nothing; a second identical change writes nothing.
  - H1 a chart in a hidden layer is placed too (reads nothing), so un-hiding shows the right spot with no pointer move.
  - G1 the gap handle's y = `oy + paneTop + paneH` (bottom of the candles' pane), not `chartH - timeH`. G2 with the candles' pane at index 1 and two panes below, still that pane's bottom.
  - I1 on a gradient `#ffffff`->`#0e0f0d`, top handle `data-ink` is dark and gap handle's is light; `--m-ink`/`--m-halo` set on each handle; with `handleColor='#ff00aa'` all three inks are `rgb(255, 0, 170)`.
  - F1 set margin -> the arrow path has `fill` = ink; auto -> `fill="none"`, stroke = ink.
  - R1 `contextmenu` on a handle calls `onHandleMenu('bottom', x, y)`, calls `preventDefault`, and does not reach a listener on the host's parent. R2 a 450 ms touch press without movement does the same; a move > 10 px cancels.
  - S1' stylesheet: `.marginHandle` has no `opacity: 0`; the gap label has no opacity rule gated on hover.
- [ ] **Step 2:** `npx vitest run src/components/chart/ChartMarginHandles.noLayoutRead.test.jsx` -> new tests FAIL.
- [ ] **Step 3: Implement.** `wanted()` = not unmounted (drop the hover/touch gate; keep `overRef`/`touchRef` only if still used). Mount: one `sharedRaf` placement always. Gap y = price-pane bottom minus the handle's height. Per-arrow `t` = (y within chart)/chartH -> `canvasAt` -> `marginInkFor`; add the three inks and `handleColor`, `canvasTop`, `canvasBottom` to the `inputs` key; write `style.setProperty('--m-ink'|'--m-halo')` and `data-ink`. Arrows: `<svg width=10 height=10><path .../></svg>` (left-pointing for Y, up-pointing for X) with `stroke-width=1.5`, `paint-order: stroke`, halo via CSS `filter: drop-shadow(0 0 1px var(--m-halo))`. Gap label always rendered, color `var(--m-ink)`, `text-shadow` halo. `onContextMenu` + long-press on each handle -> `onHandleMenu`.
- [ ] **Step 4:** PASS, plus `npx vitest run src/components/StockChart.hoverFrames.test.jsx src/components/chart/engine/__tests__/legendFromDefinitions.test.js` (frame-chain and crosshair-subscriber rails) PASS.
- [ ] **Step 5:** commit `feat(chart): margin arrows always visible in a canvas-fitting ink; gap arrow on the price pane`.

### Task 4: Color picker popover

**Files:**
- Create: `components/chart/ChartMarginColorMenu.jsx` (styles in `components/StockChart.module.css`, `.marginMenu*`)
- Test: `components/chart/ChartMarginColorMenu.test.jsx`

**Interfaces:**
- Produces: `<ChartMarginColorMenu x y which current onPick onResetMargin onClose />`; `onPick(hex: string|null)` (null = Auto color); `onResetMargin()`; exported `MARGIN_ARROW_PRESETS = ['#c9a227','#ffffff','#000000','#2f6bff','#ff7a00','#e3008c','#16a34a','#dc2626']`.

- [ ] **Step 1: Failing tests:** renders 8 swatch buttons labelled by color + "Custom..." (`<input type="color">`) + "Auto color" + "Reset this margin"; clicking a swatch calls `onPick('#2f6bff')` then `onClose`; custom input change calls `onPick` with its value; "Auto color" -> `onPick(null)`; "Reset this margin" -> `onResetMargin`; Escape and an outside pointerdown -> `onClose`; the current color's swatch has `aria-pressed="true"`; positioned at x,y clamped inside the viewport.
- [ ] **Step 2:** FAIL. **Step 3:** implement (portal to `document.body`, `role="menu"`). **Step 4:** PASS. **Step 5:** commit `feat(chart): right-click picker for the margin arrows`.

### Task 5: StockChart + Chart Settings wiring

**Files:**
- Modify: `components/StockChart.jsx` (the `<ChartMarginHandles>` block ~22041; `canvasSample` memo ~4763 adds `bottom`)
- Modify: `components/chart/ChartSettingsModal.jsx` (`COLOR_PATHS` ~713, `targetValue` ~878, Margins card ~1444)
- Test: `components/chart/chartMarginArrowWiring.test.jsx` (new; real StockChart mount pattern from `engine/__tests__/stockChartWiring.test.jsx`), `components/chart/ChartSettingsModal` existing test file for the new row

**Interfaces:**
- Consumes: Task 2 `marginHandleColorOf`, Task 3 props, Task 4 component.

- [ ] **Step 1: Failing tests:** StockChart passes `canvasTop`/`canvasBottom` from the same rule as `canvasSample` (solid -> both = background; gradient -> its ends; sunrise -> `#eaf1fa`); right-clicking the bottom arrow opens the picker and NOT `uct:chart-contextmenu`; picking a swatch calls `updateSettings` with `scaleTime.handleColor`; "Reset this margin" clears `bottomMargin` only. Settings: Margins card shows "Arrow color" with a swatch whose value is the saved color (or the auto ink of the canvas top when Auto) and an Auto button only when set; picking writes `scaleTime.handleColor`.
- [ ] **Step 2:** FAIL. **Step 3:** implement (`COLOR_PATHS.marginArrow = ['scaleTime','handleColor']`; the swatch's picker write path must go through `sanitizeScaleTime` so the field survives). **Step 4:** PASS. **Step 5:** commit `feat(chart): arrow color in Chart Settings and on right-click`.

### Task 6: Verify and ship

- [ ] **Step 1:** `cd app && npx vitest run src/components/chart src/components/StockChart.*.test.jsx` (focused, one runner, per PC load rule) -> all pass; `npx eslint` on touched files matches master's count.
- [ ] **Step 2:** extend `tools/chart_margins_harness.py`: on a light gradient canvas with a volume pane, assert gap arrow y within 2 px of the price pane bottom and each arrow's `data-ink` contrast >= 4.5 vs `canvasAt` at its y; run it -> PASS.
- [ ] **Step 3:** push, open PR, dispatch `speed-rig.yml` A (master) / B (branch), ABBA, arrow and typed flips; B's median and worst switch time must not exceed A's by more than noise (<= 2 ms median). If it does: place hidden-layer charts on reveal instead of always, and re-measure.
- [ ] **Step 4:** CI green -> merge queue -> confirm promotion to production -> check on the owner's board in Chrome (light TC2000 canvas): arrows visible without hover, gap arrow on the price pane, right-click picker, settings row; restore the board.
