// Written for UCT's tests in Deepvue's documented API; no member's or community script.
globalThis.indicator = {
  name: 'Net issues', shortName: 'NI', category: 'Breadth', panel: 'pane',
  params: {
    a: { type: 'symbol', default: 'ADV-NYSE', label: 'Advancers' },
    b: { type: 'symbol', default: 'DEC-NYSE', label: 'Decliners' },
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
