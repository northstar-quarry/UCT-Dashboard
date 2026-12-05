// "Group only" and a ticker change: the Agent's one rule, Agent-owned (no seam in the chart components).

/**
 * A NEW TICKER abandons the "Group only" compare view (Tools → Compare Symbols, the chart's own symbol hidden): the chart
 * settings a ticker change leaves — the hide-base flag off and the group's overlays cleared, so the new base is drawn.
 * Mirrors the member's ticker box rule (ChartWidget handleSymbolChange: { …, compareHideBase: false, comparisonSymbols: [],
 * preset: 'custom' }); every Agent ticker change (chart.setSymbol, a grid's re-symbol) shares this one rule.
 * Not in Group only → the SAME object back (a plain comparison view keeps its overlays).
 */
export function withoutGroupOnly(cs) {
  if (!cs?.compareHideBase) return cs;
  return { ...cs, compareHideBase: false, comparisonSymbols: [], preset: 'custom' };
}
