// Deepvue indicator, run as written by UCT's Deepvue layer (jsLane/prelude.js `deepvue`). Its declarations are
// read off the program, which follows unchanged but for the name of its container (globalThis.__dvDef).
var __dvH = { name: "Pick an exchange", pane: "own", timeframes: [], symbols: [], reqs: { s: { tf: "", sym: null, data: "NYSE:ADV" } }, data: ["NYSE:ADV", "NASDAQ:ADV"], reads: { "ADV-NYSE": "NYSE:ADV", "DEC-NYSE": "NYSE:DEC", "ADV-NASDAQ": "NASDAQ:ADV", "DEC-NASDAQ": "NASDAQ:DEC" } };

// Written for UCT's tests in Deepvue's documented API; no member's or community script.
globalThis.__dvDef = {
  name: 'Pick an exchange', panel: 'pane',
  params: { which: { type: 'select', default: 'ADV-NYSE', options: ['ADV-NYSE', 'ADV-NASDAQ'], label: 'Series' } },
  outputs: { c: { type: 'line', label: 'Advancers' } },
  resolve: (params) => ({ s: { symbol: params.which, gaps: 'raw' } }),
  compute: (bar) => ({ c: bar.symbol('s').close }),
};

indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
