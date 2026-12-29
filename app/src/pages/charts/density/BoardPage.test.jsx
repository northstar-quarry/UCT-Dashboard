import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import BoardPage from './BoardPage'
import { WidgetLookContext } from './WidgetSettingsSection'
import { WorkspaceContext } from '../WorkspaceContext'
import {
  DEFAULT_DENSITY, PRESETS, resolveDensity, mergeDensity, presetValues,
  boardThemeOf, setBoardTheme, saveLook, savedLooksOf,
} from './boardDensity'

const ms = new Proxy({}, { get: (_, k) => String(k) })

function mount({ density = { ...DEFAULT_DENSITY }, boardTheme = null, savedLooks = [], ws = {} } = {}) {
  const look = { density, setDensity: vi.fn(), savedLooks, saveLook: vi.fn(), deleteLook: vi.fn(), boardTheme, setBoardTheme: vi.fn() }
  const space = { setMatchChart: vi.fn(), matchChart: { on: false }, applyThemeToAllWidgets: vi.fn(), ...ws }
  render(
    <WorkspaceContext.Provider value={space}>
      <WidgetLookContext.Provider value={look}><BoardPage ms={ms} /></WidgetLookContext.Provider>
    </WorkspaceContext.Provider>)
  return { look, space }
}
const colorsBtn = () => document.querySelector('[data-guide="widgetSettings.boardTheme"]')
const pickColor = (re) => {
  fireEvent.click(colorsBtn())
  fireEvent.click(screen.getAllByRole('option').find(o => re.test(o.textContent)))
}
const row = (id) => document.querySelector(`[data-look="${id}"]`)

afterEach(cleanup)

describe('board theme (boardDensity)', () => {
  it('rides along every write and is cleaned', () => {
    let stored = setBoardTheme({ id: 'midnight', name: 'Midnight' })({})
    expect(boardThemeOf(stored)).toEqual({ id: 'midnight', name: 'Midnight' })
    stored = mergeDensity({ rows: 'dense' })(stored)
    stored = saveLook('Mine', resolveDensity(stored))(stored)
    expect(boardThemeOf(stored)).toEqual({ id: 'midnight', name: 'Midnight' })
    expect(savedLooksOf(stored)).toHaveLength(1)
    expect(boardThemeOf(setBoardTheme(null)(stored))).toBeNull()
    expect(boardThemeOf({ theme: { id: 3 } })).toBeNull()
  })
})

describe('Board page: one list of looks', () => {
  it('lists every ready-made look, the board’s one checked, Customize folded', () => {
    mount({ density: { ...DEFAULT_DENSITY, ...presetValues('terminal') } })
    expect(document.querySelectorAll('[data-look]')).toHaveLength(PRESETS.length)
    expect(row('terminal').getAttribute('aria-checked')).toBe('true')
    expect(row('custom')).toBeNull()
    expect(screen.getByTestId('board-more').getAttribute('aria-expanded')).toBe('false')
  })
  it('a pick writes that whole look', () => {
    const { look } = mount()
    fireEvent.click(row('datawall'))
    expect(look.setDensity).toHaveBeenLastCalledWith(presetValues('datawall'))
  })
  it('Customize opens every setting', () => {
    mount()
    fireEvent.click(screen.getByTestId('board-more'))
    expect(document.querySelector('[data-setting="rows"]')).toBeTruthy()
    expect(document.querySelector('[data-setting="legend"]')).toBeNull()   // charts are Chart settings'
  })
  it('your own mix shows as Custom at the top, Customize open, and Save adds it to the list', () => {
    const { look } = mount({ density: { ...DEFAULT_DENSITY, rows: 'dense', text: 'large' } })
    expect(row('custom').getAttribute('aria-checked')).toBe('true')
    expect(document.querySelector('[data-setting="rows"]')).toBeTruthy()
    fireEvent.click(screen.getByTestId('save-look'))
    fireEvent.change(screen.getByLabelText('Name this look'), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(look.saveLook).toHaveBeenCalledWith('Mine')
  })
  it('saved looks sit in the same list, pickable and deletable', () => {
    const mine = { id: 'm1', name: 'Mine', values: { rows: 'dense' } }
    const { look } = mount({ savedLooks: [mine], density: { ...DEFAULT_DENSITY, rows: 'dense' } })
    expect(row('saved:m1').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByLabelText('Delete the look Mine'))
    expect(look.deleteLook).toHaveBeenCalledWith('m1')
  })
})

describe('Board page: Colors', () => {
  it('Match my chart turns the match on and forgets a theme', () => {
    const { look, space } = mount({ boardTheme: { id: 'midnight', name: 'Midnight' } })
    expect(colorsBtn().textContent).toMatch(/UCT theme: Midnight/)
    pickColor(/Match my chart/)
    expect(space.setMatchChart).toHaveBeenLastCalledWith(true)
    expect(look.setBoardTheme).toHaveBeenLastCalledWith(null)
  })
  it('a UCT theme ends the chart match, themes every widget and is remembered', async () => {
    const { look, space } = mount({ ws: { matchChart: { on: true } } })
    pickColor(/A UCT theme/)
    const gallery = await screen.findByRole('dialog', { name: 'UCT Themes' })   // it comes with the first press
    fireEvent.click(gallery.querySelector('button[title^="Apply"]'))
    expect(space.setMatchChart).toHaveBeenLastCalledWith(false)
    expect(space.applyThemeToAllWidgets).toHaveBeenCalledTimes(1)
    expect(look.setBoardTheme).toHaveBeenCalledWith(expect.objectContaining({ id: expect.any(String), name: expect.any(String) }))
  })
  it('Each widget its own ends the match and the theme', () => {
    const { look, space } = mount({ ws: { matchChart: { on: true } } })
    pickColor(/Each widget its own/)
    expect(space.setMatchChart).toHaveBeenLastCalledWith(false)
    expect(look.setBoardTheme).toHaveBeenLastCalledWith(null)
  })
})
