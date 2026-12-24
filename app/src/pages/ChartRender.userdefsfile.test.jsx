// ⭐ (2026-12-21) `?userdefsfile=<name>`: the parity route reads its user definitions from
// `parityDefs/<name>.json`, so a long definition (a Deepvue port is 7-50 KB) never rides the URL
// (⚰️ a 49 KB one answered 431 and the capture drew a blank page). Read only with `?fixedbars=`,
// installed through the same door as `?userdefs=`, and reported on `window.__userDefinitions`.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import railDefs from './parityDefs/js_draw_rail.json'

// ONE ordered log of what happened, because the registry is global: whether a definition RESOLVES says nothing about
// which mount installed it. `install:<ids>` is each call into the real door; `bars` is each chart render handed bars.
const hoisted = vi.hoisted(() => ({ log: [] }))
vi.mock('../components/StockChart', () => ({
  default: (p) => {
    if (Array.isArray(p.barsOverride)) hoisted.log.push('bars')
    return <canvas data-testid="stock-chart" width={8} height={8} />
  },
}))
vi.mock('../components/chart/engine/nativeRegistry', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    installUserDefinitions: (docs, ...rest) => {
      hoisted.log.push(`install:${(docs || []).map((d) => d && d.id).join(',')}`)
      return real.installUserDefinitions(docs, ...rest)
    },
  }
})

const { default: ChartRender } = await import('./ChartRender')
const RAIL_ID = railDefs[0].id
const sawBars = () => hoisted.log.includes('bars')

function mount(query) {
  render(
    <MemoryRouter initialEntries={[`/r/chart?sym=PARITY&tf=D${query}`]}>
      <ChartRender />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  cleanup()
  hoisted.log = []
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('hermetic'))))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('ChartRender ?userdefsfile=', () => {
  it('installs the definitions the file holds', async () => {
    mount('&fixedbars=ramp200&userdefsfile=js_draw_rail')
    await waitFor(() => expect(window.__userDefinitions.installed).toEqual([RAIL_ID]))
    expect(window.__userDefinitions.errors).toEqual([])
  })

  it('before the very render that first hands the chart its bars', async () => {
    mount('&fixedbars=ramp200&userdefsfile=js_draw_rail')
    await waitFor(() => expect(sawBars()).toBe(true))
    // never "bars first, the definition a render later": the file's install precedes the first render with bars
    const installed = hoisted.log.indexOf(`install:${RAIL_ID}`)
    expect(installed).toBeGreaterThanOrEqual(0)
    expect(installed).toBeLessThan(hoisted.log.indexOf('bars'))
  })

  it('installs nothing from a name that is not a file, and SAYS the file could not be read', async () => {
    mount('&fixedbars=ramp200&userdefsfile=no_such_defs')
    await waitFor(() => expect(sawBars()).toBe(true))
    expect(window.__userDefinitions.installed).toEqual([])
    expect(window.__userDefinitions.errors).toEqual([expect.stringMatching(/^userdefsfile no_such_defs: ./)])
    expect(hoisted.log.filter((e) => e.startsWith('install:'))).toEqual([])
  })

  it('CONTROL: a render that names no file reports no error', async () => {
    mount('&fixedbars=ramp200')
    await waitFor(() => expect(sawBars()).toBe(true))
    expect(window.__userDefinitions).toEqual({ installed: [], errors: [] })
  })

  it('reads only a FILE NAME: a path is sanitised to a name that resolves to nothing', async () => {
    mount('&fixedbars=ramp200&userdefsfile=../parityDefs/js_draw_rail')
    await waitFor(() => expect(sawBars()).toBe(true))
    expect(window.__userDefinitions.installed).toEqual([])
    expect(hoisted.log.filter((e) => e.startsWith('install:'))).toEqual([])
  })

  it('is not read at all without ?fixedbars=', async () => {
    mount('&userdefsfile=js_draw_rail')
    await new Promise((r) => setTimeout(r, 100))
    expect('__userDefinitions' in window).toBe(false)
    expect(hoisted.log.filter((e) => e.startsWith('install:'))).toEqual([])
  })
})
