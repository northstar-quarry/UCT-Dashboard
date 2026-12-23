// Top-tier audit round 2, Lane E2: a failed Journal settings read is said in member words with Try again (the
// Journal's one inline failure block, components/LoadFailed.jsx). It printed "Failed to load Journal 2.0 settings: "
// followed by the caught error's own text (a status code or a server detail).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = fs.readFileSync(path.join(HERE, 'JournalLayout.jsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('JournalLayout: the settings read failure', () => {
  it('renders LoadFailed with a retry, and never the raw error text', () => {
    expect(SRC).toMatch(/<LoadFailed what="your journal settings" error=\{error\} onRetry=\{refreshSettings\}/)
    expect(SRC).toMatch(/refresh: refreshSettings/)
    expect(SRC).not.toMatch(/Failed to load Journal 2\.0 settings/)
    expect(SRC).not.toMatch(/String\(error\.message/)
  })
})
