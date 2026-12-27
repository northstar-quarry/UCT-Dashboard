// @vitest-environment node
// Settings redesign (owner's pick B, 2026-12-06). Holds the new map: You / Tools / Connected, the old "Preferences"
// junk drawer split up, Compass's internal tools out of the member view, and a search index that misses no card.
// Read by acorn-jsx AST, never grep: a commented-out card is not a card.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const JsxParser = Parser.extend(jsx())
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = fs.readFileSync(path.join(HERE, 'Settings.jsx'), 'utf8')

function walk(n, fn) {
  if (!n || typeof n.type !== 'string') return
  fn(n)
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) v.forEach((c) => walk(c, fn))
    else if (v && typeof v.type === 'string') walk(v, fn)
  }
}
const prop = (o, k) => o?.properties?.find((p) => p.key?.name === k)?.value?.value

function shape(src) {
  const ast = JsxParser.parse(src, { ecmaVersion: 'latest', sourceType: 'module' })
  const sections = []; const cards = {}; const index = []; const params = []; const adminCards = []
  walk(ast, (n) => {
    if (n.type !== 'VariableDeclarator' && n.type !== 'CallExpression') return
    if (n.type === 'VariableDeclarator' && n.id?.name === 'SECTIONS') {
      for (const el of n.init.elements) sections.push({ id: prop(el, 'id'), group: prop(el, 'group') })
    }
    if (n.type === 'VariableDeclarator' && n.id?.name === 'SEARCH_INDEX') {
      for (const el of n.init.elements) index.push({ card: prop(el, 'card'), section: prop(el, 'section'), admin: !!prop(el, 'admin') })
    }
    if (n.type === 'VariableDeclarator' && (n.id?.name === 'sectionCards' || n.id?.name === 'adminCompassCards')) {
      const collect = (arr) => arr.elements.filter((e) => e?.type === 'CallExpression' && e.callee.name === 'card').map((e) => e.arguments[0]?.value)
      if (n.id.name === 'adminCompassCards') adminCards.push(...collect(n.init))
      else for (const p of n.init.properties) if (p.value?.type === 'ArrayExpression') cards[p.key.name ?? p.key.value] = collect(p.value)
    }
    if (n.type === 'CallExpression' && n.callee?.object?.name === 'searchParams' && n.callee.property?.name === 'get') params.push(n.arguments[0]?.value)
  })
  return { sections, cards, index, params, adminCards }
}

const S = shape(SRC)

describe('the Settings map (pick B)', () => {
  it('NON-VACUITY: the parse found the sections, the cards and the index', () => {
    expect(S.sections.length).toBeGreaterThan(5)
    expect(Object.keys(S.cards).length).toBeGreaterThan(5)
    expect(S.index.length).toBeGreaterThan(20)
  })

  it('ten places in three groups, in this order', () => {
    expect(S.sections.map((s) => s.id)).toEqual(
      ['account', 'billing', 'notifications', 'privacy', 'appearance', 'charts', 'alerts', 'compass', 'study', 'connections'])
    expect(S.sections.map((s) => s.group)).toEqual(
      ['you', 'you', 'you', 'you', 'tools', 'tools', 'tools', 'tools', 'tools', 'connected'])
  })

  it('no "Preferences" junk drawer: its cards live where they belong', () => {
    expect(S.cards.preferences).toBeUndefined()
    expect(S.cards.appearance).toContain('appearance')
    expect(S.cards.charts).toEqual(expect.arrayContaining(['chartDefaults', 'chartSettings', 'fasterCharts']))
    expect(S.cards.notifications).toEqual(['notifications', 'notifyKinds', 'notifyRouting', 'notifyLists'])
    expect(S.cards.charts[0]).toBe('chartPreview')
    expect(S.cards.charts).toContain('shortcuts')
    expect(S.cards.alerts).toEqual(['indicatorAlerts', 'filingWatches', 'digest', 'tags'])
    expect(S.cards.study).toEqual(['study', 'indicatorMemory'])
    expect(S.cards.privacy).toEqual(expect.arrayContaining(['privacy', 'deviceSync', 'prefsBackup', 'disclaimers']))
  })

  it("Compass's voice testing tools are not in Settings at all: they live in the Admin console", () => {
    // Moved 2026-12-09. They are operator tools (session traces, cost, hallucination audit, learning gaps), not a
    // preference, so Settings keeps only what a member sets. Admin.jsx is read for the other half.
    const internal = ['VoiceSessionsPanel', 'VoiceTelemetryPanel', 'VoiceHallucinationsPanel', 'VoiceLearningPanel']
    const admin = fs.readFileSync(path.join(HERE, 'Admin.jsx'), 'utf8')
    for (const name of internal) {
      expect(SRC, `${name} still in Settings`).not.toContain(name)
      expect(admin, `${name} missing from Admin`).toContain(`import('../components/voice/${name}')`)
    }
    expect(S.adminCards).toEqual([])
    expect(S.index.filter((e) => e.admin)).toEqual([])
    expect(S.cards.compass).toEqual(['compassPanel', 'voiceMemory', 'voiceDocs', 'voiceInsights'])
  })

  it('search finds every member card, and every entry points at a real card in its own section', () => {
    const where = {}
    for (const [sec, ids] of Object.entries(S.cards)) for (const id of ids) where[id] = sec
    for (const id of Object.keys(where)) expect(S.index.map((e) => e.card), `missing from search: ${id}`).toContain(id)
    for (const e of S.index) {
      if (e.admin) { expect(S.adminCards).toContain(e.card); continue }
      expect(where[e.card], `index entry ${e.card}`).toBe(e.section)
    }
  })

  // Help fix round 2 (2026-12-23): a member reads "request" and "reports" on the delete-account card, never "ticket".
  it('the delete-account card names what a member knows: the request we opened, and their reports', () => {
    const said = []
    walk(JsxParser.parse(SRC, { ecmaVersion: 'latest', sourceType: 'module' }), (n) => {
      if (n.type === 'JSXText' || (n.type === 'Literal' && typeof n.value === 'string')) said.push(String(n.value).replace(/\s+/g, ' ').trim())
    })
    expect(said.filter((s) => s === 'the request we opened')).toHaveLength(2)          // the link, and the plain words when there is none
    const removes = said.filter((s) => s.startsWith('Removes your journal'))
    expect(removes).toHaveLength(2)                                                    // the row's hint, and the confirm step
    for (const s of removes) expect(s).toBe("Removes your journal, watchlists, reports and broker connections, and cancels any subscription. This can't be undone.")
    expect(said.filter((s) => /support ticket|watchlists, tickets/i.test(s))).toEqual([])
  })

  it('a link can open one card: Settings reads ?card= as well as ?section=', () => {
    expect(S.params).toEqual(expect.arrayContaining(['section', 'card']))
  })
})
