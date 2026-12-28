// Does a trade's or a position's page have its chart asked for before the click that opens it (components/chart/RowsAhead.jsx, ../components/TradeChart.jsx)?
// ⛔ OFF UNTIL IT HAS BEEN MEASURED: localStorage uct.listPress.trades = '1' turns it on. Read here by itself: this is in the Journal's first load, and
// components/chart/listPressSwitch.js, which also knows the server's chart speed kill, is asked again by everything this turns on.
export function tradesAhead() {
  try { return localStorage.getItem('uct.listPress.trades') === '1' } catch { return false }
}
