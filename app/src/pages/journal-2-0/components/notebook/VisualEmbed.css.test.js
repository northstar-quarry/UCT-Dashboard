import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 2026-12-23: a height dragged on the desktop was also forced on a phone, where "Who is crowded" then showed 4 of its 8
// readings and the COT heat map 3 of its 8 groups. A card made of rows is never shorter than its rows.
const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/VisualEmbed.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => [sel.trim(), body])

describe('picture cards made of rows', () => {
  it.each(['week', 'cotmap', 'crowded', 'similar', 'indexes'])('%s: a dragged height adds room and never cuts rows', (view) => {
    const mine = rules.filter(([sel]) => sel.startsWith('.root') && sel.includes(`[data-visual='${view}']`))
    expect(mine.filter(([sel, body]) => !sel.includes('[data-sized]') && /(^|[\s;])height:\s*auto/.test(body))).toHaveLength(1)
    expect(mine.filter(([sel, body]) => sel.includes('[data-sized]') && /(^|[\s;])height:/.test(body))).toEqual([])
    expect(mine.some(([sel, body]) => sel.endsWith('[data-sized]') && body.includes('min-height: var(--h)'))).toBe(true)
  })
})
