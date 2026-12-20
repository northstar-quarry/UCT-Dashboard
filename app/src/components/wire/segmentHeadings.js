// App defect D19 (2026-12-19): the Morning Wire had one heading (the page h1); its segment titles ("THE TAPE",
// "MACRO", ...) were plain divs in the injected rundown HTML, so VoiceOver's heading rotor could not step through the
// brief. Each segment label is announced as a level-2 heading. Idempotent; the HTML is the engine's, so this marks it
// after it is written rather than changing the engine.
export const SEGMENT_LABEL_SELECTOR = '.rd-seg-label, .rd-subsection-label'

export function markSegmentHeadings(root) {
  if (!root) return 0
  let n = 0
  root.querySelectorAll(SEGMENT_LABEL_SELECTOR).forEach((el) => {
    if (el.getAttribute('role') !== 'heading') {
      el.setAttribute('role', 'heading')
      el.setAttribute('aria-level', '2')
    }
    n++
  })
  return n
}
