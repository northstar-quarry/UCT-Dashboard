// X7 (2026-12-20): the Morning Wire at an issue and a section, as a URL.
import { test, expect } from 'vitest'
import { sectionSlug, sectionId, wireLinkPath, readWireDate, findWireSection } from './wireLink'
import { markSegmentHeadings } from '../components/wire/segmentHeadings'

test('a segment label becomes a stable id', () => {
  expect(sectionSlug('TOP PICKS ★')).toBe('top-picks')
  expect(sectionSlug('Earnings & Guidance')).toBe('earnings-and-guidance')
  expect(sectionId('THE TAPE')).toBe('wire-the-tape')
  expect(sectionId('★')).toBe('')
})

test('the link: date only when it is a real day, section short or long', () => {
  expect(wireLinkPath({})).toBe('/morning-wire')
  expect(wireLinkPath({ date: '2026-12-18', section: 'Top Picks' })).toBe('/morning-wire?date=2026-12-18#wire-top-picks')
  expect(wireLinkPath({ date: '2026-02-30' })).toBe('/morning-wire')
  expect(wireLinkPath({ section: 'wire-macro' })).toBe('/morning-wire#wire-macro')
})

test('readWireDate refuses what is not a calendar date', () => {
  expect(readWireDate('?date=2026-12-18')).toBe('2026-12-18')
  expect(readWireDate('?date=2026-13-01')).toBeNull()
  expect(readWireDate('?date=yesterday')).toBeNull()
  expect(readWireDate('')).toBeNull()
})

test('the rundown gets ids from its labels, and a hash finds its section (short or long, repeated label -2)', () => {
  const root = document.createElement('div')
  root.innerHTML = '<div class="rd-seg-label">THE TAPE</div><div class="rd-seg-label">TOP PICKS</div><div class="rd-subsection-label">Top Picks</div>'
  document.body.appendChild(root)
  expect(markSegmentHeadings(root)).toBe(3)
  const labels = root.querySelectorAll('[role="heading"]')
  expect([...labels].map((e) => e.id)).toEqual(['wire-the-tape', 'wire-top-picks', 'wire-top-picks-2'])
  expect(findWireSection(root, '#top-picks')).toBe(labels[1])
  expect(findWireSection(root, '#wire-the-tape')).toBe(labels[0])
  expect(findWireSection(root, '#nope')).toBeNull()
  expect(findWireSection(root, '#"]x')).toBeNull()
  expect(findWireSection(root, '#%E0%A4%A')).toBeNull()
  root.remove()
})
