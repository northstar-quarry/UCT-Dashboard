// Written for UCT's tests in Deepvue's documented API; no member's or community script.
globalThis.indicator = {
  name: 'Pick an exchange', panel: 'pane',
  params: { which: { type: 'select', default: 'ADV-NYSE', options: ['ADV-NYSE', 'ADV-NASDAQ'], label: 'Series' } },
  outputs: { c: { type: 'line', label: 'Advancers' } },
  resolve: (params) => ({ s: { symbol: params.which, gaps: 'raw' } }),
  compute: (bar) => ({ c: bar.symbol('s').close }),
};
