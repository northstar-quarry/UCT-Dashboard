// app/src/lib/spareLine.js
//
// May the page fetch something the member has not asked for yet? Not on Data Saver, a cellular or a 2g / 3g line. A browser that does not say
// (Safari, Firefox) has a line to spare. A leaf: a page's first load can ask.
const SLOW_LINE = /^(slow-2g|2g|3g)$/
export function lineToSpare() {
  try {
    const c = navigator.connection
    return !(c && (c.saveData === true || c.type === 'cellular' || SLOW_LINE.test(String(c.effectiveType || ''))))
  } catch { return true }
}
