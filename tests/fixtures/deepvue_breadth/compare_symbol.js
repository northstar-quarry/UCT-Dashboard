// Written for UCT's tests in Deepvue's documented API; no member's or community script.
// No breadth of its own: a symbol setting the member may point at one.
globalThis.indicator = {
  name: 'Compare', panel: 'pane',
  params: { vs: { type: 'symbol', default: 'SPY', label: 'Compare with' } },
  outputs: { c: { type: 'line', label: 'Close' } },
  resolve: (params) => ({ s: { symbol: params.vs, gaps: 'raw' } }),
  compute: (bar) => ({ c: bar.symbol('s').close }),
};
