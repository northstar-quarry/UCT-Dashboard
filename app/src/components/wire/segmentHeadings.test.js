import { markSegmentHeadings } from './segmentHeadings'

test('every segment label becomes a level-2 heading, once', () => {
  const root = document.createElement('div')
  root.innerHTML = '<section class="rd-seg" data-seg="tape"><div class="rd-seg-label">THE TAPE</div><p>x</p></section>'
    + '<section class="rd-seg" data-seg="macro"><div class="rd-seg-label">MACRO</div></section>'
    + '<div class="rd-subsection-label">Top 5</div><p class="rd-pick-narrative">not a heading</p>'
  expect(markSegmentHeadings(root)).toBe(3)
  expect(markSegmentHeadings(root)).toBe(3)
  const heads = [...root.querySelectorAll('[role="heading"]')]
  expect(heads.map((h) => h.textContent)).toEqual(['THE TAPE', 'MACRO', 'Top 5'])
  expect(heads.every((h) => h.getAttribute('aria-level') === '2')).toBe(true)
  expect(root.querySelector('.rd-pick-narrative').getAttribute('role')).toBeNull()
})

test('no root, no work', () => {
  expect(markSegmentHeadings(null)).toBe(0)
})
