// (2026-12-11, lane V) the door's overlap advice (`door_self_verify.check_labels_overlap`) reads a mark's label from the
// meta `metaOf` hands it: its text, whether a number is written beside it (`textFrom`), and its side of the bar.
import { describe, it, expect } from 'vitest'
import { metaOf } from '../doorVerifyEntry.js'

describe('metaOf carries a mark label', () => {
  it('text, textFrom and position ride on a markers output', () => {
    const meta = metaOf({ plots: [
      { key: 'hs', style: 'markers', label: 'Hindenburg', marker: { text: 'HO', position: 'belowBar', textFrom: 'n' } },
    ] })
    expect(meta.outputs.hs).toEqual({ type: 'marker', label: 'Hindenburg', hidden: false, text: 'HO', textFrom: true,
      position: 'belowBar' })
  })
  // (2026-12-21) the shape of a mark that has a label: the door counts only an overlap the chart still shows
  it('a labelled mark carries its shape', () => {
    const meta = metaOf({ plots: [
      { key: 'x', style: 'markers', label: 'Loss', marker: { shape: 'xcross', position: 'aboveBar', textFrom: 'pct' } },
      { key: 'b', style: 'markers', label: 'BE', marker: { shape: 'circle', text: 'BE' } },
      { key: 'n', style: 'markers', label: 'N', marker: { text: 'N' } },
    ] })
    expect(meta.outputs.x).toEqual({ type: 'marker', label: 'Loss', hidden: false, textFrom: true, position: 'aboveBar', shape: 'xcross' })
    expect(meta.outputs.b.shape).toBe('circle')
    expect('shape' in meta.outputs.n).toBe(false)
  })
  it('a mark with no label and a line carry nothing new', () => {
    const meta = metaOf({ plots: [
      { key: 'm', style: 'markers', label: 'M', marker: { shape: 'circle' } },
      { key: 'l', style: 'line', label: 'L', marker: { text: 'no' } },
    ] })
    expect(meta.outputs.m).toEqual({ type: 'marker', label: 'M', hidden: false })
    expect(meta.outputs.l).toEqual({ type: 'line', label: 'L', hidden: false })
  })
})
