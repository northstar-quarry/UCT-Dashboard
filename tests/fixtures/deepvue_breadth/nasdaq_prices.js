// Written for UCT's tests in Deepvue's documented API; no member's or community script.
// Fixed names, the default gaps mode (fill_forward), a daily requirement, every price, an average and the raw series.
globalThis.indicator = {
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
