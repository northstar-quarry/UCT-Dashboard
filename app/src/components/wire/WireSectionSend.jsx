// Send to my phone, per segment of the Morning Wire (Lane P, roadmap X8).
//
// The brief is the engine's HTML written into the page, so its controls are injected, not React (the feedback thumbs
// do the same, pages/MorningWire.jsx). This adds ONE small phone button to each segment title: a press sends that
// segment (`/morning-wire[?date=…]#wire-<slug>`, lib/wireLink.js) to the member's own phones.
//
// ⛔ Adds nothing unless the control may be drawn at all (components/SendToPhoneButton.jsx `useCanSendToPhone`: signed
// in, not on a phone, a phone connected, push on), and takes its buttons away again when that stops being true.
// The buttons sit in a `.rd-fb` span, the feedback controls' own class, so they need no CSS of their own.
import { useEffect } from 'react'
import { uiconSvgString } from '../ui/UIcon'
import { useCanSendToPhone } from '../SendToPhoneButton'
import { markSegmentHeadings } from './segmentHeadings'
import { showAppToast } from '../../lib/appToast'
import { wireSectionLabel, wireSectionTitle } from '../../lib/places'
import { sendToPhone } from '../../lib/sendToPhone'
import { readWireDate, wireLinkPath } from '../../lib/wireLink'

export const SECTION_LABEL = 'Send this section to my phone'
const BAR = 'data-send-phone-bar'

/** What a segment title's button sends: `{ url, title }`. Pure given the element and the page's query string. */
export function wireSectionTarget(label, search = '') {
  if (!label?.id) return null
  return { url: wireLinkPath({ date: readWireDate(search), section: label.id }), title: wireSectionTitle(wireSectionLabel(label)) }
}

export default function WireSectionSend({ rootRef, html }) {
  const can = useCanSendToPhone()
  useEffect(() => {
    const root = rootRef?.current
    if (!root || !html || !can) return undefined
    // A child's effect runs before the page's own: the segment ids may not be written yet. Idempotent.
    markSegmentHeadings(root)
    const icon = uiconSvgString('sendToPhone', { size: 14 })
    root.querySelectorAll('.rd-seg-label[id]').forEach((label) => {
      if (label.querySelector(`[${BAR}]`)) return
      label.insertAdjacentHTML('beforeend',
        `<span class="rd-fb" ${BAR}><button type="button" data-send-phone aria-label="${SECTION_LABEL}" title="Send to my phone">${icon}</button></span>`)
    })
    const onClick = async (e) => {
      const btn = e.target?.closest?.('[data-send-phone]')
      if (!btn || btn.disabled) return
      const target = wireSectionTarget(btn.closest('.rd-seg-label'), window.location.search)
      if (!target) return
      btn.disabled = true
      try {
        const out = await sendToPhone(target)
        showAppToast(out.message, out.tone)
      } finally {
        btn.disabled = false
      }
    }
    root.addEventListener('click', onClick)
    return () => {
      root.removeEventListener('click', onClick)
      root.querySelectorAll(`[${BAR}]`).forEach((n) => n.remove())
    }
  }, [rootRef, html, can])
  return null
}
