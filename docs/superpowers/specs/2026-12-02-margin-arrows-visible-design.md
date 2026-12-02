# Margin arrows that are easy to see on any canvas (design, approved 2026-12-02)

Follow-up to #3660 (TC2000-style margin arrows), #3681 and #3684 (their speed fixes).

## Why

Owner, 2026-12-02: the arrows are hard to see on some layouts; "we should have it be standard easier to see and fit
whatever color the user has as their canvas settings"; the color must be customizable in Chart Settings and by
right-click; the bottom arrow (distance from the last candle to the price axis) must sit at the bottom of the PRICE
pane, never under the volume or an indicator pane.

Cause: the arrows are `--text-muted` (a dark-theme light gray) at 55% opacity, shown only while the chart is hovered.
On a light canvas (the owner's TC2000 board: light teal to cream) they nearly vanish; the set-state gold is faint on
cream; the bottom arrow sits on the time axis under every pane and its bar count shows only while dragging.

## Goals

1. **Auto color (the default, no setup).** Each arrow reads the canvas color at its own height (a gradient canvas
   is sampled between its top and bottom colors; a solid canvas is one color) and draws in an ink of the same hue,
   darkened on a light canvas and lightened on a dark one, until it reaches **WCAG contrast 4.5:1** against that
   local background. A 1.5px halo in the local canvas color separates it from candles and grid lines. Changing the
   canvas re-colors the arrows.
2. **Always on screen**, full strength, on every shown chart (not hover-only). Hover enlarges an arrow slightly;
   a drag shows the guide line. **Set = filled arrow, Auto = hollow (outlined) arrow**, in the same ink.
3. **Custom color**: `scaleTime.handleColor` (`#rrggbb`, absent = Auto). Chart Settings -> Canvas -> Margins gets an
   "Arrow color" swatch with an Auto button. Right-click on any arrow (long-press on touch) opens a small picker:
   preset swatches, a custom color, "Auto color", and "Reset this margin". It saves like every chart setting, so
   "Apply to all charts" and chart templates carry it. A custom color keeps the canvas halo.
4. **Bottom (gap) arrow** sits on the bottom edge of the candles' own pane, under the newest candle, whatever panes
   are below; its bar count is always shown beside it.

## Non-goals

- No change to what the margins do or to their saved values (`topMargin` / `bottomMargin` / `rightMargin`).
- No app-wide color preference.

## Anti-goals (a failure even if it works)

- Slower symbol or timeframe flips. Budget: 40 ms per switch. Rule kept from #3681: **no layout read in the frame
  chain** (no `getBoundingClientRect` / `offset*` outside the ResizeObserver and a drag's start), no private
  `requestAnimationFrame` (only `sharedRaf`), a `place()` whose inputs did not change writes nothing.
- The arrow right-click opening the chart's big context menu as well.

## Approaches

1. **Auto-contrast default + custom pick, per chart (chosen).** Visible everywhere with no setup; custom when wanted.
2. Custom pick only, fixed default: a bad default stays bad on every new layout. Rejected.
3. One app-wide color: cannot suit a light and a dark board at once, which is the reported problem. Rejected.

## Decided by the owner

Approach 1; visibility is the standard; bottom arrow in the price pane; color in settings and by right-click.

## Builder's calls (stated to the owner)

- Always-on means every shown chart's arrows follow its range changes, and the hidden double-buffer layer's too
  (positions are computed from the chart library's numbers and a cached box, so revealing a layer shows correct
  arrows without any reveal signal). Measured with the speed rig before shipping.
- Arrows become inline SVG (fill vs outline), colored through per-handle CSS variables written only when changed.
- Preset swatches: canvas-agnostic strong colors (gold, white, black, blue, orange, magenta, green, red).
