// The report sheet arrives on the press (phone bytes budget for /community, App Store lane I4): closed it renders
// nothing; open it renders the real sheet. The byte line itself is tools/phone_perf_budgets.py (mobile webkit audit).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen } from '@testing-library/react'
import LazyReportSheet from './LazyReportSheet'

describe('LazyReportSheet', () => {
  it('closed: nothing at all', () => {
    const { container } = render(<LazyReportSheet open={false} target={null} onClose={() => {}} />)
    expect(container.innerHTML).toBe('')
  })

  it('open: the real sheet, once its chunk has loaded', async () => {
    render(<LazyReportSheet open target={{ kind: 'thread', id: 1 }} authorId="u" onClose={() => {}} />)
    expect(await screen.findByText('Report this post')).toBeInTheDocument()
  })

  it('no /community surface imports the sheet statically', () => {
    for (const f of ['floor2/Floor2.jsx', 'pages/community/ChatView.jsx', 'pages/community/ThreadView.jsx']) {
      const src = readFileSync(join(process.cwd(), 'src', f), 'utf8')
      expect(src, f).not.toMatch(/from '[./]+(?:components\/community\/)?ReportSheet'/)
      expect(src, f).toMatch(/LazyReportSheet'/)
    }
    expect(readFileSync(join(process.cwd(), 'src', 'floor2/Floor2.jsx'), 'utf8')).toMatch(/lazy\(\(\) => import\('\.\/Composer'\)\)/)
  })
})
