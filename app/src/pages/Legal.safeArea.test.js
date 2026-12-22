// QA pass 4 (2026-12-22): Help, Privacy and Terms have no top bar, and inside the phone apps the page owns the safe
// areas. #5823 added the insets to `.page`'s base padding and missed that the phone rule REPLACES that padding, so on a
// phone (the only screens with a notch) nothing had changed. Every padding `.page` is given must carry all four insets.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'Legal.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
const pagePaddings = (src) => [...src.matchAll(/\.page\s*\{([^}]*)\}/g)]
  .flatMap((m) => [...m[1].matchAll(/(?:^|;|\s)padding\s*:\s*([^;]+);/g)].map((p) => p[1].replace(/\s+/g, ' ').trim()))

describe('Help / Privacy / Terms keep clear of the notch and the home indicator', () => {
  it('the probe finds both paddings of .page (the base rule and the phone rule)', () => {
    expect(pagePaddings(css).length).toBeGreaterThanOrEqual(2)
  })
  it('every padding of .page carries all four safe-area insets', () => {
    for (const p of pagePaddings(css)) {
      for (const side of ['top', 'right', 'bottom', 'left']) {
        expect(p, `a .page padding without the ${side} inset: ${p}`).toContain(`env(safe-area-inset-${side}, 0px)`)
      }
    }
  })
  it('the probe can tell: the phone rule as #5823 left it fails', () => {
    const asShipped = '.page { padding: calc(40px + env(safe-area-inset-top, 0px)) 24px; } @media (max-width: 640px) { .page { padding: 24px 16px 60px; } }'
    const bare = pagePaddings(asShipped).filter((p) => !p.includes('env(safe-area-inset-top, 0px)'))
    expect(bare).toEqual(['24px 16px 60px'])
  })
})
