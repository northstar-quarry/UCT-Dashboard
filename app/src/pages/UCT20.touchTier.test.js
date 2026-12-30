// UCT 20 on the touch tier (phone and iPad, 1024px and under): every control answers a finger across 44px,
// and no text of the page is set under 12px (phone and iPad UX audit 2026-12-27, #14).
//
// What the audit counted and what was true. It measured each control's own BOX (14x21 expand chevrons, 18px
// column headers: 27 of 58 controls under 32px on an iPad). Those controls already had 44px HIT AREAS, grown
// with a pseudo-element so the dense table keeps its rows (the repo's touch-tier primitive: styles/qaPass2Touch
// .test.js). A box count cannot see a hit area, and nothing pinned these, so this file does. What WAS still
// wrong: the ticker's hit area was not placed against its ticker inside a UCT Terminal panel, Retry had no
// hit area, and 55 text nodes were 10 and 11px on an iPad (the column headers and the badges 11px on a phone).
//
// jsdom lays nothing out and applies no stylesheet, so this pins the rules the layout comes from.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect } from 'vitest'

const read = (rel) => fs.readFileSync(path.join(process.cwd(), 'src', rel), 'utf8').replace(/\r\n/g, '\n')
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const squash = (s) => s.replace(/\s+/g, ' ').trim()

/** The sheet in source order: `{ at: null, body }` for what applies at every width, `{ at, body }` per at-rule block. */
function segments(css) {
  const out = []
  let i = 0
  while (i < css.length) {
    const at = css.indexOf('@', i)
    const plain = css.slice(i, at < 0 ? css.length : at)
    if (plain.trim()) out.push({ at: null, body: plain })
    if (at < 0) break
    const open = css.indexOf('{', at)
    let depth = 1
    let j = open + 1
    for (; j < css.length && depth > 0; j += 1) {
      if (css[j] === '{') depth += 1
      else if (css[j] === '}') depth -= 1
    }
    out.push({ at: squash(css.slice(at, open)), body: css.slice(open + 1, j - 1) })
    i = j
  }
  return out
}

/** Every `selector, selector { declarations }` of a block. */
function rulesOf(body) {
  return [...body.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    sels: m[1].split(',').map(squash),
    body: squash(m[2]),
  }))
}

/** Does this block apply on a screen `width` px wide? A container block follows the table, not the screen. */
function applies(at, width) {
  if (!at) return true
  if (at.startsWith('@container')) return true
  const max = /max-width: (\d+)px/.exec(at)
  const min = /min-width: (\d+)px/.exec(at)
  return (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]))
}

const TOUCH = '@media (max-width: 1024px)'
const PHONE = '@media (max-width: 640px)'
const TABLET_W = 820
const PHONE_W = 390

describe('UCT 20 on the touch tier', () => {
  const jsx = read('pages/UCT20.jsx')
  const sheet = segments(noComments(read('pages/UCT20.module.css')))
  const wide = sheet.filter((s) => !s.at).flatMap((s) => rulesOf(s.body))
  const touch = sheet.filter((s) => s.at === TOUCH).flatMap((s) => rulesOf(s.body))
  const all = sheet.flatMap((s) => rulesOf(s.body))

  /** The value the cascade ends on for `prop` of the plain selector `sel`, on a screen `width` px wide. */
  const valueAt = (sel, prop, width) => {
    let v = null
    for (const seg of sheet) {
      if (!applies(seg.at, width)) continue
      for (const r of rulesOf(seg.body)) {
        if (!r.sels.includes(sel)) continue
        const m = new RegExp(`(?:^|; ?)${prop}: ([^;]+)`).exec(r.body)
        if (m) v = m[1].trim()
      }
    }
    return v
  }

  /** The hit areas grown with a pseudo-element, by the control that owns each. */
  const hitAreas = touch
    .filter((r) => r.sels.every((s) => s.endsWith('::after')) && /position: absolute/.test(r.body) && /var\(--tap-min\)/.test(r.body))
    .flatMap((r) => r.sels.map((s) => ({ owner: s.slice(0, -'::after'.length), body: r.body })))

  it('the sheet only speaks of the two screen tiers the app has (the reading below depends on it)', () => {
    const medias = [...new Set(sheet.filter((s) => s.at && s.at.startsWith('@media')).map((s) => s.at))].sort()
    expect(medias).toEqual([TOUCH, PHONE].sort())
  })

  it('each hit area is placed against its OWN control: the ticker (also inside a Terminal panel), the chevron, a sort header and Retry', () => {
    expect(hitAreas.map((h) => h.owner).sort()).toEqual(['.caret', '.retryBtn', '.sortHead', '.tickerInner > :first-child'])
    // an absolutely placed box sits against the nearest ancestor that positions its children: if its own control
    // does not, the hit area leaves the row (inside a Terminal panel the ticker is a plain button, not the chip)
    for (const { owner } of hitAreas) {
      const anchored = all.some((r) => r.sels.includes(owner) && /position: relative/.test(r.body))
      expect(anchored, `${owner}::after is absolute, so ${owner} must be position: relative`).toBe(true)
    }
  })

  it('each hit area is 44px both ways, and the rows that hold them are a 44px band', () => {
    for (const { owner, body } of hitAreas) {
      expect(body, `${owner}::after height`).toMatch(/(?:^|; )height: var\(--tap-min\)/)
      expect(body, `${owner}::after width`).toMatch(/(?:^|; )width: (?:var\(--tap-min\)|max\(100%, var\(--tap-min\)\))/)
      expect(body, `${owner}::after is an empty box`).toMatch(/content: ''/)
    }
    for (const sel of ['.row', '.headerRow', '.methodBtn']) {
      expect(valueAt(sel, 'min-height', TABLET_W), `${sel} on a tablet`).toBe('var(--tap-min)')
      expect(valueAt(sel, 'min-height', PHONE_W), `${sel} on a phone`).toBe('var(--tap-min)')
    }
  })

  it('no text is set under 12px on a phone or an iPad: every small-token class has the floor, and still follows its token', () => {
    // derived, not listed: whatever this sheet sets on the two small type tokens (10 and 11px on an iPad)
    const small = [...new Set(wide
      .filter((r) => /(?:^|; )font-size: var\(--text-(?:xs|sm)\)/.test(r.body))
      .flatMap((r) => r.sels))].sort()
    expect(small.length).toBeGreaterThanOrEqual(14)
    expect(small).toEqual(expect.arrayContaining(['.headerRow', '.tag', '.rsBadge', '.newBadge', '.erBadge', '.contextStrip', '.methodBtn']))
    for (const sel of small) {
      for (const width of [TABLET_W, PHONE_W]) {
        expect(valueAt(sel, 'font-size', width), `${sel} at ${width}px`).toMatch(/^max\(12px, var\(--text-(?:xs|sm)\)\)$/)
      }
    }
    // and nothing else goes under it: no small token bare inside a touch or phone block, no literal under 12px anywhere
    for (const seg of sheet.filter((s) => s.at)) {
      for (const r of rulesOf(seg.body)) {
        expect(r.body, `${seg.at} ${r.sels.join(', ')}`).not.toMatch(/font-size: var\(--text-(?:xs|sm)\)/)
      }
    }
    const literals = all.flatMap((r) => [...r.body.matchAll(/font-size: (\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1])))
    expect(literals.filter((px) => px < 12)).toEqual([])
    expect(jsx).not.toMatch(/fontSize/)
  })

  it('the labels in fixed-width columns do not get wider: the tracking gives back what the size adds, and the desktop keeps both', () => {
    expect(valueAt('.headerRow', 'letter-spacing', TABLET_W)).toBe('0.4px')
    expect(valueAt('.headerRow', 'letter-spacing', PHONE_W)).toBe('0.4px')
    expect(valueAt('.tag', 'letter-spacing', TABLET_W)).toBe('0.4px')
    // 1440px: the wide page is the page it was
    expect(valueAt('.headerRow', 'font-size', 1440)).toBe('var(--text-sm)')
    expect(valueAt('.headerRow', 'letter-spacing', 1440)).toBe('1px')
    expect(valueAt('.tag', 'font-size', 1440)).toBe('var(--text-xs)')
    expect(valueAt('.tag', 'letter-spacing', 1440)).toBe('1.3px')
  })

  it('Retry, in the could-not-read sentence, carries the class its hit area hangs on', () => {
    expect(jsx).toContain('<button type="button" className={styles.retryBtn} onClick={() => retryRows()}>Retry</button>')
    expect((jsx.match(/styles\.retryBtn\b/g) || []).length).toBe(1)
  })

  it('none of it reaches a screen wider than 1024px: no floor, no hit area and no finger height outside the touch blocks', () => {
    const outside = sheet.filter((s) => s.at !== TOUCH && s.at !== PHONE).map((s) => squash(s.body)).join(' ')
    expect(outside).not.toMatch(/max\(12px/)
    expect(outside).not.toMatch(/--tap-min/)
    expect(outside).not.toMatch(/::after/)
    expect(outside).not.toMatch(/\.retryBtn/)
  })
})
