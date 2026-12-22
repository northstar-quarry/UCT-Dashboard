// Deepvue indicator, run as written by UCT's Deepvue layer (jsLane/prelude.js `deepvue`). Its declarations are
// read off the program, which follows unchanged but for the name of its container (globalThis.__dvDef).
var __dvH = { name: "Net issues", pane: "own", timeframes: [], symbols: [], reqs: { up: { tf: "", sym: null, data: "NYSE:ADV" }, down: { tf: "", sym: null, data: "NYSE:DEC" } }, data: ["NYSE:ADV", "NYSE:DEC"], reads: { "ADV-NYSE": "NYSE:ADV", "DEC-NYSE": "NYSE:DEC", "ADV-NASDAQ": "NASDAQ:ADV", "DEC-NASDAQ": "NASDAQ:DEC" } };

// Written for UCT's tests in Deepvue's documented API; no member's or community script.
globalThis.__dvDef = {
  name: 'Net issues', shortName: 'NI', category: 'Breadth', panel: 'pane',
  params: {
    a: { type: 'symbol', default: ("NYSE:ADV"), label: 'Advancers' },
    b: { type: 'symbol', default: ("NYSE:DEC"), label: 'Decliners' },
    top: { type: 'number', default: 1000, step: 50, label: 'Upper level' },
  },
  outputs: {
    diff: { type: 'histogram', color: '#26A69A', label: 'Net' },
    hi: { type: 'hline', valueParam: 'top', color: '#888888', label: 'Upper' },
    lo: { type: 'hline', value: -1000, color: '#888888', label: 'Lower' },
  },
  resolve: (params) => ({ up: { symbol: params.a, gaps: 'raw' }, down: { symbol: params.b, gaps: 'raw' } }),
  computeWhileResolving: true,
  compute: (bar) => {
    const u = bar.symbol('up'), d = bar.symbol('down');
    if (u.index < 0 || d.index < 0) return { diff: null };
    return { diff: u.close - d.close, diff_color: u.close >= d.close ? '#26A69A' : '#EF5350' };
  },
};

indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
