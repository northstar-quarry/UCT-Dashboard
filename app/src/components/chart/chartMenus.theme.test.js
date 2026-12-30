// Every window and menu that opens from a chart is graphite on the Charts page and wears the member's theme in the Journal
// (menusOf.js, styles/signature.css [data-menus='theme']). Two things make that work, and each is easy to lose:
//   · the pop-up's outermost element carries the mark (`data-menus`), and leaves out the chart's own dark colours it is handed;
//   · its stylesheet names colours, it paints none: a fixed grey or white stays behind on a light panel, and a page token
//     (--ut-gold, --error-ink) is a dark ink in the light themes, on what is still a black menu on the Charts page.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(globalThis.process.cwd(), 'src')
const read = (p) => readFileSync(join(SRC, p), 'utf8').replace(/\r\n/g, '\n')
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ')

/** pop-up → [its component, its stylesheet, the rules of that sheet that stand in the chart's header or on its canvas instead] */
const POPUPS = {
  timeframes: ['pages/charts/widgets/TimeframeMenu.jsx', 'pages/charts/widgets/TimeframeMenu.module.css', []],
  date: ['pages/charts/widgets/ChartDateNav.jsx', 'pages/charts/widgets/ChartDateNav.module.css', ['.step', '.field', ':global([data-charts-theme=']],
  'chart type': ['components/chart/pane/ChartTypeMenu.jsx', 'components/chart/pane/ChartTypeMenu.module.css', []],
  'a header figure': ['components/chart/pane/HeaderStatMenu.jsx', 'components/chart/pane/HeaderStatMenu.module.css', []],
  'symbol search': ['components/chart/SymbolSearch.jsx', 'components/chart/SymbolSearch.module.css', ['.badge', ':global([data-charts-theme=']],
  'drawing boards': ['components/chart/BoardsToolButton.jsx', 'components/chart/TracingsPanel.module.css', []],
  'right click': ['components/chart/ChartContextMenu.jsx', 'components/chart/ChartContextMenu.module.css', []],
  'a choice list': ['components/chart/ChoiceMenu.jsx', 'components/chart/ChoiceMenu.module.css', []],
  share: ['components/chart/ScreenshotPopover.jsx', 'components/chart/ScreenshotPopover.module.css', []],
  'keyboard shortcuts': ['components/chart/KeyboardHelpOverlay.jsx', 'components/chart/KeyboardHelpOverlay.module.css', []],
  alerts: ['components/chart/IndicatorAlertPopover.jsx', 'components/chart/IndicatorAlertPopover.module.css', []],
  'the theme gallery': ['components/chart/ChartThemesModal.jsx', 'components/chart/ChartThemesModal.module.css', []],
  // the pill and its three seats stand in the chart's header
  'leveraged funds': ['pages/charts/widgets/LeverageInverseControl.jsx', 'pages/charts/widgets/LeverageInverseControl.module.css',
    ['.pill', '.seg', '.caretBtn', '.wrap', ':global([data-charts-theme=']],
  'a list of ticks': ['pages/charts/widgets/TickListMenu.jsx', 'pages/charts/widgets/TickListMenu.module.css', []],
  'a quick alert': ['alerts2/QuickAlertHost.jsx', 'alerts2/QuickAlert.module.css', []],
  'an alert that goes off': ['alerts2/AlertPopHost.jsx', 'alerts2/AlertPop.module.css', []],
  'alert settings': ['alerts2/AlertSettingsHost.jsx', 'alerts2/AlertSettings.module.css', []],
  'create an alert': ['alerts2/CreateAlertHost.jsx', 'alerts2/CreateAlert.module.css', []],
  'edit an alert': ['alerts2/EditAlertWindow.jsx', 'alerts2/CreateAlert.module.css', []],
  'the search window (Ctrl+K)': ['components/CommandPalette.jsx', 'components/CommandPalette.module.css', []],
  'breadth settings': ['pages/charts/widgets/BreadthSettingsPanel.jsx', 'pages/charts/widgets/BreadthSettingsPanel.module.css', []],
}
const ALSO_MARKED = ['components/chart/ChartToolbar.jsx', 'components/chart/pane/SymbolActionsMenu.jsx', 'pages/charts/widgets/ChartWidget.jsx',
  'components/mobile/ContextPopover.jsx', 'components/chart/ChartSettingsModal.jsx', 'components/chart/ChartDrawingOverlay.jsx',
  'components/chart/ColorPanel.jsx']

/** the value with every var(…) taken out: what is left is painted as it stands (a fallback is not, its token is always set) */
function outsideVar(value) {
  let out = ''
  for (let i = 0; i < value.length;) {
    const at = value.indexOf('var(', i)
    if (at < 0) return out + value.slice(i)
    out += value.slice(i, at)
    let depth = 1; let j = at + 4
    while (j < value.length && depth) { depth += value[j] === '(' ? 1 : value[j] === ')' ? -1 : 0; j += 1 }
    i = j
  }
  return out
}
const PAGE_INK = /var\(--(ut-gold|accent|error-ink|error|color-danger|danger-ink|loss|gain)\b/
const wrongIn = (css, elsewhere) => [...noComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => [m[1].trim(), m[2]])
  .filter(([selector]) => !elsewhere.some((s) => selector.startsWith(s)))
  .flatMap(([selector, body]) => body.split(';').map((d) => d.trim()).filter(Boolean)
    .filter((d) => /#[0-9a-f]{3,8}\b|rgba?\(/i.test(outsideVar(d).replace(/url\([^)]*\)/g, '')) || PAGE_INK.test(d))
    .map((d) => `${selector} { ${d} }`))

describe('the pop-ups of a chart follow the member\'s theme in the Journal', () => {
  it.each(Object.entries(POPUPS))('%s: marked, and no colour of its own', (_name, [jsx, css, elsewhere]) => {
    expect(read(jsx)).toMatch(/data-menus=\{/)
    expect(read(jsx)).toMatch(/menusOf(Page)?\(/)
    expect(wrongIn(read(css), elsewhere)).toEqual([])
  })
  it.each(ALSO_MARKED)('%s marks what it opens', (jsx) => {
    expect(read(jsx)).toMatch(/data-menus=\{/)
    expect(read(jsx)).toMatch(/menusOfPage\(\)/)
  })
  it('the mark is never the word "false": React writes a false attribute out, and [data-menus] would match it', () => {
    for (const jsx of [...Object.values(POPUPS).map(([file]) => file), ...ALSO_MARKED]) expect(read(jsx)).not.toMatch(/data-menus=\{[^}]*&&/)
  })
  it('a pop-up handed the chart\'s dark colours leaves them out where it follows the theme', () => {
    for (const jsx of ['pages/charts/widgets/TimeframeMenu.jsx', 'pages/charts/widgets/ChartDateNav.jsx', 'pages/charts/widgets/LeverageInverseControl.jsx',
      'pages/charts/widgets/BreadthSettingsPanel.jsx', 'pages/charts/widgets/TickListMenu.jsx']) {
      expect(read(jsx)).toMatch(/\.\.\.\(menus \? null : themeVars\)/)
    }
    expect(read('components/chart/SymbolSearch.jsx')).toMatch(/\(!menus && themeVars\)/)
    expect(read('components/chart/ChartThemesModal.jsx')).toMatch(/\(!menus && themeVars\)/)
  })
  it('CONTROL: the reader sees a fixed colour and a page ink, and not a fallback or a comment', () => {
    expect(wrongIn('.a { color: #f8f7f3; }', [])).toHaveLength(1)
    expect(wrongIn('.a { color: var(--ut-gold); }', [])).toHaveLength(1)
    expect(wrongIn('.a { box-shadow: 0 1px 2px rgba(0, 0, 0, .5); }', [])).toHaveLength(1)
    expect(wrongIn('.a { color: var(--pick-ink, #ededed); /* #fff */ }', [])).toEqual([])
    expect(wrongIn('.b { color: #fff; }', ['.b'])).toEqual([])
  })
})
