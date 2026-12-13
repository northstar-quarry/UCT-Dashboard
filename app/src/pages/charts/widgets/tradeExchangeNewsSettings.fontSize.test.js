// News widget ⚙ Text size (owner 2026-12-13: "the headlines a little bit bigger", like the Watchlist's Text size).
//   T1 default 11 px: an existing widget looks exactly as before until the member picks a size
//   T2 a picked size reaches the widget as --txn-fs (the headline; time, tags and Show more follow it in CSS)
//   T3 the Watchlist's sizes are offered; a garbled stored value falls back to the default
//   T4 the headline, time and tag rules all read --txn-fs (a rule left on a fixed px would not grow)
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TXN_FONT_SIZES, TXN_WIDGET_DEFAULTS, mergeTxnWidgetSettings, txnWidgetStyleVars } from './tradeExchangeNewsSettings'
import { WATCHLIST_FONT_SIZES } from '../../watchlist/watchlistSettings'

describe('news widget text size', () => {
  it('T1 defaults to 11 px', () => {
    expect(TXN_WIDGET_DEFAULTS.fontSize).toBe('11')
    expect(txnWidgetStyleVars(mergeTxnWidgetSettings(null))['--txn-fs']).toBe('11px')
    expect(txnWidgetStyleVars(mergeTxnWidgetSettings({ density: 'compact' }))['--txn-fs']).toBe('11px')   // an older blob
  })

  it('T2 a picked size reaches the widget', () => {
    expect(txnWidgetStyleVars(mergeTxnWidgetSettings({ fontSize: '14' }))['--txn-fs']).toBe('14px')
  })

  it('T3 the Watchlist sizes; garbage falls back', () => {
    expect(TXN_FONT_SIZES.map(Number)).toEqual(WATCHLIST_FONT_SIZES)
    expect(mergeTxnWidgetSettings({ fontSize: '99' }).fontSize).toBe('11')
    expect(mergeTxnWidgetSettings({ fontSize: 13 }).fontSize).toBe('11')   // never a number: picks are strings
  })

  it('T4 headline, time and tags read --txn-fs', () => {
    const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/charts/widgets/TradeExchangeNewsWidget.module.css'), 'utf8')
    for (const sel of ['.headline', '.time', '.category', '.releaseLink', '.when', '.moreText']) {
      const rule = css.match(new RegExp(`\\n\\${sel} \\{([^}]*)\\}`))?.[1] ?? ''
      expect(rule, sel).toMatch(/font-size:[^;]*var\(--txn-fs/)
    }
  })
})
