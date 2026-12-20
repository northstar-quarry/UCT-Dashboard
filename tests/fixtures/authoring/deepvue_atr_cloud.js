globalThis.indicator = {
  name: 'ATR% Multiple Cloud',
  shortName: 'ATR% Multiple Cloud',
  description: 'Daily SMA/Wilder ATR extension levels with optional shaded bands.',
  category: 'Volatility',
  panel: 'overlay',
  params: {
    maLength: { type: 'number', default: 50, min: 1, step: 1, label: 'SMA Length', settingsTab: 'inputs', group: 'Calculation', affects: ['compute', 'history'] },
    atrLength: { type: 'number', default: 14, min: 1, step: 1, label: 'ATR Length', settingsTab: 'inputs', group: 'Calculation', affects: ['compute', 'history'] },
    transparency: { type: 'number', default: 85, min: 0, max: 100, step: 1, label: 'Cloud Transparency', settingsTab: 'style', group: 'Cloud', affects: ['compute'] },
    showCloud: { type: 'boolean', default: true, label: 'Show Extension Cloud', settingsTab: 'inputs', group: 'Visibility', affects: ['compute'] },
    show7: { type: 'boolean', default: true, label: 'Show 7x', settingsTab: 'inputs', group: 'Visibility', affects: ['compute'] },
    show8: { type: 'boolean', default: true, label: 'Show 8x', settingsTab: 'inputs', group: 'Visibility', affects: ['compute'] },
    show9: { type: 'boolean', default: true, label: 'Show 9x', settingsTab: 'inputs', group: 'Visibility', affects: ['compute'] },
    show10: { type: 'boolean', default: true, label: 'Show 10x', settingsTab: 'inputs', group: 'Visibility', affects: ['compute'] },
    show11: { type: 'boolean', default: true, label: 'Show 11x', settingsTab: 'inputs', group: 'Visibility', affects: ['compute'] },
    show12: { type: 'boolean', default: true, label: 'Show 12x', settingsTab: 'inputs', group: 'Visibility', affects: ['compute'] },
    show13: { type: 'boolean', default: true, label: 'Show 13x', settingsTab: 'inputs', group: 'Visibility', affects: ['compute'] },
  },
  outputs: {
    l7: { type: 'line', color: '#EAB308', width: 2, label: '7X', showPriceAxisLabel: true },
    l8: { type: 'line', color: 'rgba(245,158,11,0.4)', width: 1, dash: [4, 5], label: '8X', showPriceAxisLabel: true },
    l9: { type: 'line', color: 'rgba(249,115,22,0.4)', width: 1, dash: [4, 5], label: '9X', showPriceAxisLabel: true },
    l10: { type: 'line', color: 'rgba(239,68,68,0.4)', width: 1, dash: [4, 5], label: '10X', showPriceAxisLabel: true },
    l11: { type: 'line', color: 'rgba(220,38,38,0.4)', width: 1, dash: [4, 5], label: '11X', showPriceAxisLabel: true },
    l12: { type: 'line', color: 'rgba(185,28,28,0.4)', width: 1, dash: [4, 5], label: '12X', showPriceAxisLabel: true },
    l13: { type: 'line', color: '#991B1B', width: 2, label: '13X', showPriceAxisLabel: true },
    label7: { type: 'chars', color: '#EAB308', location: 'absolute', size: 11, label: '7X' },
    label8: { type: 'chars', color: '#F59E0B', location: 'absolute', size: 11, label: '8X' },
    label9: { type: 'chars', color: '#F97316', location: 'absolute', size: 11, label: '9X' },
    label10: { type: 'chars', color: '#EF4444', location: 'absolute', size: 11, label: '10X' },
    label11: { type: 'chars', color: '#DC2626', location: 'absolute', size: 11, label: '11X' },
    label12: { type: 'chars', color: '#B91C1C', location: 'absolute', size: 11, label: '12X' },
    label13: { type: 'chars', color: '#991B1B', location: 'absolute', size: 11, label: '13X' },
    cloud78: { type: 'fill', between: ['l7', 'l8'], color: 'rgba(234,179,8,0.15)', label: '7x-8x Cloud' },
    cloud89: { type: 'fill', between: ['l8', 'l9'], color: 'rgba(245,158,11,0.15)', label: '8x-9x Cloud' },
    cloud910: { type: 'fill', between: ['l9', 'l10'], color: 'rgba(249,115,22,0.15)', label: '9x-10x Cloud' },
    cloud1011: { type: 'fill', between: ['l10', 'l11'], color: 'rgba(239,68,68,0.15)', label: '10x-11x Cloud' },
    cloud1112: { type: 'fill', between: ['l11', 'l12'], color: 'rgba(220,38,38,0.15)', label: '11x-12x Cloud' },
    cloud1213: { type: 'fill', between: ['l12', 'l13'], color: 'rgba(185,28,28,0.15)', label: '12x-13x Cloud' },
  },
  // Use raw daily candles so SMA/ATR retain daily periods on every chart timeframe.
  resolve: (params) => ({
    daily: { timeframe: '1D', gaps: 'raw', requiredHistory: Math.max(params.maLength, params.atrLength) },
  }),
  computeWhileResolving: true,
  requiredHistory: ({ params }) => 0,
  compute: (bar) => {
    const p = bar.params || {};
    const daily = bar.tf('daily');
    const show = [p.show7, p.show8, p.show9, p.show10, p.show11, p.show12, p.show13];
    const result = { l7: null, l8: null, l9: null, l10: null, l11: null, l12: null, l13: null,
      label7: null, label7_y: null, label8: null, label8_y: null,
      label9: null, label9_y: null, label10: null, label10_y: null,
      label11: null, label11_y: null, label12: null, label12_y: null,
      label13: null, label13_y: null };
    if (daily.index < 0) return result;
    const length = Number.isFinite(p.maLength) ? Math.max(1, Math.floor(p.maLength)) : 50;
    const atrLength = Number.isFinite(p.atrLength) ? Math.max(1, Math.floor(p.atrLength)) : 14;
    const sma = daily.ta.sma('close', length);
    const atr = daily.ta.atr(atrLength);
    if (!Number.isFinite(sma) || !Number.isFinite(atr) || sma < 0 || atr < 0) return result;
    const multiples = [7, 8, 9, 10, 11, 12, 13];
    const keys = ['l7', 'l8', 'l9', 'l10', 'l11', 'l12', 'l13'];
    for (let i = 0; i < multiples.length; i++) {
      if (show[i] === false) continue;
      const radicand = sma * sma + 4 * multiples[i] * atr * sma;
      const level = Number.isFinite(radicand) && radicand >= 0 ? (sma + Math.sqrt(radicand)) / 2 : null;
      result[keys[i]] = Number.isFinite(level) ? level : null;
      if (bar.isLast && show[i] !== false && Number.isFinite(level)) {
        const labelKey = `label${multiples[i]}`;
        result[labelKey] = `${multiples[i]}X`;
        result[`${labelKey}_y`] = level;
      }
    }
    const trans = Number.isFinite(p.transparency) ? Math.max(0, Math.min(100, p.transparency)) : 85;
    const alpha = (1 - trans / 100).toFixed(3);
    const colors = ['234,179,8', '245,158,11', '249,115,22', '239,68,68', '220,38,38', '185,28,28'];
    const pairs = [['cloud78', 'l7', 'l8'], ['cloud89', 'l8', 'l9'], ['cloud910', 'l9', 'l10'], ['cloud1011', 'l10', 'l11'], ['cloud1112', 'l11', 'l12'], ['cloud1213', 'l12', 'l13']];
    for (let i = 0; i < pairs.length; i++) {
      const [key, a, b] = pairs[i];
      result[key] = (p.showCloud !== false && result[a] !== null && result[b] !== null)
        ? { color: `rgba(${colors[i]},${alpha})` }
        : null;
    }
    return result;
  },
};
