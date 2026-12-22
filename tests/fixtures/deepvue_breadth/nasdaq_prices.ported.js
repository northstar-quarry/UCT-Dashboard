// Deepvue indicator, run as written by UCT's Deepvue layer (jsLane/prelude.js `deepvue`). Its declarations are
// read off the program, which follows unchanged but for the name of its container (globalThis.__dvDef).
var __dvH = { name: "Nasdaq breadth prices", pane: "own", timeframes: [], symbols: [], reqs: { up: { tf: "", sym: null, data: "NASDAQ:ADV" }, dn: { tf: "", sym: null, data: "NASDAQ:DEC" } }, data: ["NASDAQ:ADV", "NASDAQ:DEC"], reads: { "ADV-NYSE": "NYSE:ADV", "DEC-NYSE": "NYSE:DEC", "ADV-NASDAQ": "NASDAQ:ADV", "DEC-NASDAQ": "NASDAQ:DEC" } };

// Written for UCT's tests in Deepvue's documented API; no member's or community script.
// Fixed names, the default gaps mode (fill_forward), a daily requirement, every price, an average and the raw series.
globalThis.__dvDef = {
  name: 'Nasdaq breadth prices', panel: 'pane', params: {},
  outputs: {
    o: { type: 'line' }, h: { type: 'line' }, l: { type: 'line' }, c: { type: 'line' }, v: { type: 'line' },
    avg: { type: 'line' }, before: { type: 'line' }, mid: { type: 'line' },
  },
  resolve: () => ({ up: { symbol: 'ADV-NASDAQ' }, dn: { symbol: 'dec-nasdaq', timeframe: '1D' } }),
  compute(bar) {
    const u = bar.symbol('up'), d = bar.tf('dn');
    return { o: u.open, h: u.high, l: u.low, c: u.close, v: u.volume, avg: d.ta.sma('close', 3),
      before: u.index > 0 ? u.series.close[u.index - 1] : null, mid: d.ta.sma('hl2', 1) };
  },
};

indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
