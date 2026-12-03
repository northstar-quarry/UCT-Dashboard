import { describe, it, expect } from 'vitest'
import { PANEL_ABOUT } from './panelAbout'
import { PANEL_CATALOG } from './intradayPanels'

describe('PANEL_ABOUT', () => {
  it('explains every chart a member can add, in two plain parts', () => {
    for (const p of PANEL_CATALOG) {
      expect(PANEL_ABOUT[p.id], p.id).toBeTruthy()
      expect(PANEL_ABOUT[p.id].what.length, p.id).toBeGreaterThan(10)
      expect(PANEL_ABOUT[p.id].read.length, p.id).toBeGreaterThan(10)
    }
  })
})
