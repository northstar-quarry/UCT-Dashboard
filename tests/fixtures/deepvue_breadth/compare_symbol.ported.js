// Deepvue indicator, run as written by UCT's Deepvue layer (jsLane/prelude.js `deepvue`). Its declarations are
// read off the program, which follows unchanged but for the name of its container (globalThis.__dvDef).
var __dvH = { name: "Compare", pane: "own", timeframes: [], symbols: ["SPY"], reqs: { s: { tf: "", sym: "SPY", gaps: "raw" } }, reads: { "ADV-NYSE": "NYSE:ADV", "DEC-NYSE": "NYSE:DEC", "ADV-NASDAQ": "NASDAQ:ADV", "DEC-NASDAQ": "NASDAQ:DEC" } };

// Written for UCT's tests in Deepvue's documented API; no member's or community script.
// No breadth of its own: a symbol setting the member may point at one.
globalThis.__dvDef = {
  name: 'Compare', panel: 'pane',
  params: { vs: { type: 'symbol', default: 'SPY', label: 'Compare with' } },
  outputs: { c: { type: 'line', label: 'Close' } },
  resolve: (params) => ({ s: { symbol: params.vs, gaps: 'raw' } }),
  compute: (bar) => ({ c: bar.symbol('s').close }),
};

indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
