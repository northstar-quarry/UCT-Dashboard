// ⭐⭐ (2026-12-07 visual P0) THE ONE STYLE TABLE IS THE RENDERER'S OWN: every list it holds equals the list the chart
// draws from, so the honesty sentences it generates (`api/services/style_capabilities.py`) can never drift from it.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import TABLE from './styleCapabilities.json'
import { MARKER_SHAPES, MARKER_POSITIONS } from '../../engine/defSchema'
import { MARKER_SHAPES as JS_SHAPES } from '../../engine/jsLane/scriptDrawings.js'
import { PINE_MARKER_SHAPES, PINE_MARKER_LOCATIONS } from '../../engine/ast/pine.js'

const PRELUDE = fs.readFileSync(path.resolve(__dirname, '../../engine/jsLane/prelude.js'), 'utf8')

describe('styleCapabilities.json is the renderer\'s own table', () => {
  it('names the marker shapes and positions the chart draws, in every lane', () => {
    expect(TABLE.markerShapes).toEqual([...MARKER_SHAPES])
    expect(TABLE.markerShapes).toEqual([...JS_SHAPES])
    expect(TABLE.markerPositions).toEqual([...MARKER_POSITIONS])
    const m = PRELUDE.match(/var __SHAPES = (\[[^\]]*\]);/)
    expect(m).not.toBeNull()
    expect(JSON.parse(m[1])).toEqual(TABLE.markerShapes)
  })
  it('holds the Pine translation\'s shape and location maps exactly, approximations included', () => {
    expect(TABLE.pineMarkerShapes).toEqual(JSON.parse(JSON.stringify(PINE_MARKER_SHAPES)))
    expect(TABLE.pineMarkerLocations).toEqual(JSON.parse(JSON.stringify(PINE_MARKER_LOCATIONS)))
  })
  it('has a cell for every lane in every row, and a sentence for each', () => {
    for (const row of TABLE.rows) {
      for (const lane of TABLE.lanes) expect(['Y', 'P', 'N']).toContain(row[lane])
      expect(row.said).toMatch(/\{name\}/)
    }
  })
})
