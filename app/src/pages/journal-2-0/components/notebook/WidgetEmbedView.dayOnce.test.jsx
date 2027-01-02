// A kept card says its day once. Until 2027-01-01 a note's History said "UCT Terminal: Oct 21, 2026 · as of Oct 21, 2026".
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

vi.mock('@tiptap/react', async (orig) => ({ ...(await orig()), NodeViewWrapper: (props) => <div {...props} /> }))

import WidgetEmbedView from './WidgetEmbedView'
import { buildWidgetEmbedAttrs } from '../../lib/widgetEmbedCore'

const caption = (widgetId, params) => {
  const attrs = { ...buildWidgetEmbedAttrs(widgetId, params, { fallback: { url: '/api/x.png', w: 800, h: 400 } }), capturedAt: '2026-10-21T14:00:00Z' }
  return render(<WidgetEmbedView node={{ attrs }} selected={false} />).container.querySelector('figcaption').textContent
}

describe('the words under a kept picture', () => {
  it('where the name has the day in it, the day is not said again', () => {
    const said = caption('calendar', { date: '2026-10-21' })
    expect(said).toMatch(/^Saved picture · .*Oct 21, 2026$/)
    expect(said.match(/Oct 21/g)).toHaveLength(1)
  })

  it('another day, or none, in the name: the day it was kept stands behind it', () => {
    expect(caption('calendar', { date: '2026-10-22' })).toMatch(/Oct 22, 2026 · as of Oct 21, 2026$/)
    expect(caption('breadth', {})).toMatch(/ · as of Oct 21, 2026$/)
  })
})
