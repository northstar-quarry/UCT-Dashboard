// (2026-12-24) THE DOOR'S COPY OF THE CUSTOM-TIMEFRAME RULE GIVES THE CHART'S BARS. The door's self-check builds a custom
// minutes chart's bars on the server (api/services/door_chart_buckets.py); tests/test_door_chart_buckets.py holds that
// copy to the hand-computed bars of tests/fixtures/door_chart_buckets_parity.json. This holds the chart's OWN rule
// (`resampleSpec` + `resampleForSpec`, the very functions the chart builds a custom series with) to the same bars, so
// the two cannot drift apart without one of the two failing.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { resampleForSpec } from './resampleBars'
import { resampleSpec } from '../components/chart/timeframes'

const DOC = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/door_chart_buckets_parity.json'), 'utf8'))
const strip = (rows) => rows.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }))

describe('the door\'s custom-timeframe fixture is the chart\'s own answer', () => {
  it.each(DOC.specs)('%s on the %s view: base %s, anchored at minute %s', (code, view, base, anchor) => {
    const spec = resampleSpec(code, { extended: view === 'extended' })
    expect(spec).toMatchObject({ kind: 'intradaySession', base, minutes: Number(code), anchorMin: anchor })
  })

  it.each(DOC.cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    const spec = resampleSpec(c.tf, { extended: c.view === 'extended' })
    expect(resampleForSpec(strip(c.rows), spec)).toEqual(strip(c.expected))
  })

  it('(control) the regular cases change when the rows are bucketed on the extended anchor', () => {
    const c = DOC.cases.find((x) => x.view === 'regular')
    expect(resampleForSpec(strip(c.rows), resampleSpec(c.tf, { extended: true }))).not.toEqual(strip(c.expected))
  })
})
