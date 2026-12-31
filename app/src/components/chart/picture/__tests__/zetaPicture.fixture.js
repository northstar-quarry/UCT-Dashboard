// The owner's TC2000 screenshot (2026-12-30) as the picture reader answers it: `read` is the model's half, `measured` the pixels'.
export const ma = (type, n, color, more) => ({ id: 'movingAverage', label: `${type} ${n}`, numbers: [n], average_type: type, of: 'price', colors: [color], line_width: 1, line_style: 'solid', pane: 'price', certain: true, ...more })
export const ind = (id, numbers, color, pane) => ({ id, label: id, numbers, average_type: 'none', of: 'price', colors: [color], line_width: 1, line_style: 'solid', pane, certain: true })
export const ZETA = {
  ok: true,
  read: {
    is_chart: true, platform: 'tc2000', symbol: 'ZETA', timeframe: { count: 1, unit: 'days' },
    timeframe_buttons: ['5m', '10m', '15m', '30m', '1h', '65m', '1/2D', 'D', 'W'],
    candles: { type: 'hollow', color_rule: 'close_vs_previous_close', up: '#008000', down: '#800000', up_border: '#008000', down_border: '#800000', up_wick: '#008000', down_wick: '#800000', special: '#000000', special_meaning: 'inside_bar' },
    price_pane: [0, 60, 752, 566], lower_panes: [{ box: [0, 604, 752, 680], holds: ['volume', 'indicator'] }],
    grid: { horizontal: false, vertical: false, color: '' },
    axes: { price_label_color: '#006400', date_label_color: '#000000', scale: 'linear', last_price_tag: true, average_price_tags: false, last_price_line: false },
    indicators: [ind('bb', [20, 2], '#696969', 'price'), ma('ema', 9, '#00c000'), ma('ema', 20, '#ff00ff'), ma('sma', 5, '#000000'), ind('vwap', [], '#ff8000', 'price'),
      ma('sma', 50, '#80ffff'), ma('sma', 200, '#ff8000'), ind('atr', [14], '#8b4513', 'volume'), ind('rsi', [14], '#c71585', 'volume')],
    volume: { visible: true, up: '#006400', down: '#8b0000', on_price_pane: false, thin_bars: true },
    watermark: { visible: true, color: '#bed7bb', weight: 'light', align: 'center', ticker_line_has_timeframe: false, has_logo: false, lines: [] },
    header: { title: 'company', shows_change: true, stats: ['price', 'earn', 'mcap', 'shares'] },
    markers: { earnings: false, dividends: false, splits: false }, previous_day_levels: false, extended_hours_shading: false, not_matched: [],
  },
  measured: {
    price_pane: [0, 60, 752, 566], lower_panes: [[0, 604, 752, 680]],
    background: { mode: 'gradient', top: '#c6fff9', bottom: '#fcffc3' }, grid: { horizontal: false, vertical: false, color: '' },
    special_candles: { candles: 88, special: 16, special_inside: 16, others_inside: 4, is_inside_bar: true },
    watermark: { lines: [
      { field: 'ticker', text: 'ZETA', top: 279, bottom: 325, left: 413, right: 556, font_px: 65.7 },
      { field: 'company', text: 'Zeta Global Holdings Corp', top: 355, bottom: 378, left: 298, right: 676, font_px: 32.9 },
      { field: 'sector', text: 'Technology Sector', top: 394, bottom: 411, left: 396, right: 570, font_px: 18.7 },
      { field: 'industry', text: 'Software - Application', top: 418, bottom: 435, left: 388, right: 580, font_px: 18.7 },
    ] },
  },
}
