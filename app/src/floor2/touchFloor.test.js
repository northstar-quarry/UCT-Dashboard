// The Floor (Community) on a touch screen: every control of a post's and a comment's action row, Back to feed and
// the comment sort answer a 44px finger (phone and iPad UX audit 2026-12-27, #14).
//
// What the audit counted and what was true. It measured each control's own BOX: the feed's reactions, add
// reaction, comments, Bookmark, Share and Report are 30px tall (8 controls under 32px on a phone). Those have had
// 44px HIT AREAS since 2026-12-21: an invisible box, because the pills keep their drawn size. A box count cannot
// see a hit area, and nothing pinned them, so this file does. What WAS still under the floor is on the post's own
// page, which the audit did not open: Back to feed (32px), the comment sort (24px) and a comment's action row
// (Reply / Report / reactions 26px, the vote arrows 36px).
//
// jsdom lays nothing out and applies no stylesheet, so this pins the rules and the sums the layout comes from.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect } from 'vitest'

const read = (rel) => fs.readFileSync(path.join(process.cwd(), 'src', rel), 'utf8').replace(/\r\n/g, '\n')
const squash = (s) => s.replace(/\s+/g, ' ').trim()

/** The sheet in source order: `{ at: null, body }` for what applies everywhere, `{ at, body }` per at-rule block. */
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

/** Every `selector, selector { declarations }` of a block, the `.floorx ` scope taken off each selector. */
function rulesOf(body) {
  return [...body.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    sels: m[1].split(',').map((s) => squash(s).replace(/^\.floorx /, '')),
    body: squash(m[2]),
  }))
}

const px = (v) => (/^(-?\d+(?:\.\d+)?)px$/.exec(v || '') || [])[1]
const TAP = 44
// the two blocks a finger gets: the touch widths, and the same plus any touch screen (an iPad app in landscape)
const TOUCH = '@media (max-width: 1024px)'
const FINGER = '@media (max-width: 1024px), (hover: none) and (pointer: coarse)'

describe('The Floor on a touch screen: a 44px finger on every action', () => {
  const sheet = segments(read('floor2/styles.css').replace(/\/\*[\s\S]*?\*\//g, ''))
  const wide = sheet.filter((s) => !s.at).flatMap((s) => rulesOf(s.body))
  const finger = sheet.filter((s) => s.at === FINGER).flatMap((s) => rulesOf(s.body))
  const touch = sheet.filter((s) => s.at === TOUCH || s.at === FINGER).flatMap((s) => rulesOf(s.body))

  /** The last value `rules` give `prop` of the plain selector `sel`. */
  const valueIn = (rules, sel, prop) => {
    let v = null
    for (const r of rules) {
      if (!r.sels.includes(sel)) continue
      const m = new RegExp(`(?:^|; ?)${prop}: ([^;]+)`).exec(r.body)
      if (m) v = m[1].trim()
    }
    return v
  }

  /** The hit areas grown with an invisible box, by the control that owns each. */
  const hitAreas = finger
    .filter((r) => r.sels.every((s) => s.endsWith('::after')) && /position: absolute/.test(r.body) && /var\(--tap-min\)/.test(r.body))
    .flatMap((r) => r.sels.map((s) => ({ owner: s.slice(0, -'::after'.length), body: r.body })))
  const owners = hitAreas.map((h) => h.owner).sort()

  it('the post actions the audit named keep their hit area: reactions, add reaction, comments, Bookmark, Share, Report, Delete', () => {
    expect(owners).toEqual(expect.arrayContaining(['.reaction', '.act-btn']))
    // every button of a post's action row is one of those two classes, on the feed card and on the post page
    for (const file of ['floor2/PostCard.jsx', 'floor2/PostDetail.jsx']) {
      const jsx = read(file)
      const start = jsx.indexOf('<div className="actions">')
      expect(start, file).toBeGreaterThan(0)
      const row = jsx.slice(start, jsx.indexOf('</div>', start))
      const classes = [...row.matchAll(/<button className=(?:"([^"]+)"|\{`([^`$ ]+))/g)].map((m) => (m[1] || m[2]).split(' ')[0])
      expect(classes.length, file).toBeGreaterThanOrEqual(2)
      expect(classes.every((c) => c === 'act-btn'), `${file}: ${classes.join(', ')}`).toBe(true)
      expect(row).toContain('<Reactions')
      expect(row).toContain('<ShareButton')
    }
    expect(read('floor2/PostCard.jsx')).toMatch(/<button className=\{`act-btn \$\{confirm \? 'danger' : ''\}`\}/)
    expect(read('floor2/ShareButton.jsx')).toContain('<button type="button" className="act-btn"')
    expect(read('floor2/Reactions.jsx')).toContain("const pill = size === 'mini' ? 'mini-react' : 'reaction'")
    expect(read('floor2/Reactions.jsx')).toContain("className={size === 'mini' ? 'mini-btn' : 'reaction add-react'}")
  })

  it('every hit area is 44px both ways and is placed against its OWN control', () => {
    expect(owners).toEqual(['.act-btn', '.back-btn', '.c-vote button', '.mini-react', '.reaction', '.sort-mini button'])
    for (const { owner, body } of hitAreas) {
      expect(body, `${owner}::after`).toMatch(/content: ''/)
      expect(body, `${owner}::after height`).toMatch(/(?:^|; )height: var\(--tap-min\)/)
      expect(body, `${owner}::after width`).toMatch(/(?:^|; )width: max\(100%, var\(--tap-min\)\)/)
      expect(body, `${owner}::after is centred on its control`).toMatch(/left: 50%; top: 50%;.*transform: translate\(-50%, -50%\)/)
      // an absolute box sits against the nearest ancestor that positions its children: its own control must
      expect(valueIn(finger, owner, 'position'), `${owner} must be position: relative`).toBe('relative')
    }
  })

  it('a post action never takes its neighbour\u2019s tap: the row\u2019s gap is at least what the narrowest pill reaches past its box', () => {
    const gap = Number(px(valueIn(wide, '.actions', 'gap')))
    const pillH = Number(px(valueIn(wide, '.reaction', 'height')))
    const actH = Number(px(valueIn(wide, '.act-btn', 'height')))
    const addW = Number(px(valueIn(wide, '.add-react', 'width')))
    expect([gap, pillH, actH, addW].every((n) => n > 0)).toBe(true)
    // sideways: the add-reaction pill is the narrowest thing in the row; only one of two neighbours reaches (the
    // other is wider than 44px or reaches the same few px), so the reach must fit in the gap
    expect((TAP - addW) / 2).toBeLessThanOrEqual(gap)
    // up and down, when the row wraps on a phone: a line reaches (44 - its height) / 2 towards the other line,
    // which must fit in the gap, so a reach can meet the other line's reach but never lands on its pills
    expect((TAP - Math.min(pillH, actH)) / 2).toBeLessThanOrEqual(gap)
  })

  it('a comment\u2019s action row is a 44px band and each control answers inside its own band, so wrapped lines cannot take each other\u2019s taps', () => {
    // a text button draws no box of its own: its box IS the band
    expect(valueIn(finger, '.mini-btn', 'min-height')).toBe('var(--tap-min)')
    expect(valueIn(finger, '.mini-btn', 'min-width')).toBe('var(--tap-min)')       // the add-reaction "+" is icon only
    expect(valueIn(finger, '.mini-btn', 'justify-content')).toBe('center')
    // a reaction pill keeps its drawn height and sits in the middle of the band
    const pill = Number(px(valueIn(wide, '.mini-react', 'height')))
    const inset = Number(px(valueIn(finger, '.mini-react', 'margin-block')))
    expect(pill).toBeGreaterThan(0)
    expect(pill + 2 * inset).toBe(TAP)
    // the vote arrows keep their drawn size on every touch screen, and reach exactly the band
    const vote = Number(px(valueIn(finger, '.c-vote button', 'height')))
    expect(valueIn(finger, '.c-vote button', 'width')).toBe(`${vote}px`)
    expect(vote).toBeGreaterThan(0)
    expect(vote).toBeLessThanOrEqual(TAP)
    // sideways an arrow reaches (44 - its width) / 2 past its box: no further than the gap to the next control
    const gap = Number(px(valueIn(wide, '.c-actions', 'gap')))
    expect((TAP - vote) / 2).toBeLessThanOrEqual(gap)
    // every control of the row is one of the three kinds above
    const jsx = read('floor2/Comment.jsx')
    const row = jsx.slice(jsx.indexOf('<div className="c-actions">'), jsx.indexOf('{replying && ('))
    const kinds = [...row.matchAll(/<button className=(?:"([^"]+)"|\{`([^`$ ]+))/g)].map((m) => (m[1] || m[2]).split(' ')[0])
    expect(kinds.length).toBeGreaterThanOrEqual(5)
    expect([...new Set(kinds)].sort()).toEqual(['down', 'mini-btn', 'up'])
    expect(row).toContain('<span className="c-vote">')
    expect(row).toContain('<Reactions size="mini"')
  })

  it('Back to feed and the comment sort keep their drawn size and answer 44px; a sort word is at least 44px wide', () => {
    expect(owners).toEqual(expect.arrayContaining(['.back-btn', '.sort-mini button']))
    expect(valueIn(finger, '.sort-mini button', 'min-width')).toBe('var(--tap-min)')
    // they are not made taller: the invisible box does the reaching
    for (const sel of ['.back-btn', '.sort-mini button']) {
      expect(valueIn(finger, sel, 'min-height'), sel).toBe(null)
      expect(valueIn(finger, sel, 'height'), sel).toBe(null)
    }
    const jsx = read('floor2/PostDetail.jsx')
    expect(jsx).toContain('<button className="back-btn" onClick={onBack}>')
    expect(jsx).toContain('<div className="sort-mini">')
  })

  it('none of it reaches a mouse on a wide screen: outside the touch blocks nothing is sized to a finger', () => {
    const outside = sheet.filter((s) => s.at !== TOUCH && s.at !== FINGER).map((s) => squash(s.body)).join(' ')
    expect(outside).not.toMatch(/--tap-min/)
    // and the drawn sizes a mouse sees are the ones the sums above start from
    expect(valueIn(wide, '.mini-btn', 'height')).toBe('26px')
    expect(valueIn(wide, '.mini-react', 'height')).toBe('26px')
    expect(valueIn(wide, '.c-vote button', 'height')).toBe('22px')
    expect(valueIn(wide, '.reaction', 'height')).toBe('30px')
    expect(valueIn(wide, '.act-btn', 'height')).toBe('30px')
    expect(touch.length).toBeGreaterThan(10)
  })
})
