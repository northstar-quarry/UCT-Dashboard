// Windows and macOS treat `MoreDoor.jsx` and `moreDoor.js` as one name: there `import './MoreDoor'` opened the other
// file, and the app could not be built or run (2026-12-23). Railway builds on Linux, which cannot notice.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { expect, it } from 'vitest'

const SRC = path.join(process.cwd(), 'src')
// What an import may leave out: the ending of a script. Two names that differ only in capitals are one import.
const clashes = files => {
  const seen = new Map()
  for (const f of files) {
    if (!/\.jsx?$/.test(f)) continue // a folder beside its page (Admin.jsx, admin/) is no trouble
    const name = f.split(path.sep).join('/').replace(/\.jsx?$/, ''), key = name.toLowerCase()
    seen.set(key, new Set([...(seen.get(key) || []), name]))
  }
  return [...seen.values()].filter(names => names.size > 1).map(names => [...names].sort())
}

it('no two files of the app have names that differ only in capitals', () => {
  const files = fs.readdirSync(SRC, { recursive: true }).map(String)
  expect(files.length).toBeGreaterThan(1000) // it did read the app
  expect(clashes(files)).toEqual([])
})
it('CONTROL: finds the pair that broke the build, and leaves a component\'s styles and a folder of its name alone', () => {
  expect(clashes(['m/MoreDoor.jsx', 'm/moreDoor.js', 'm/MoreDoor.module.css', 'm/Other.jsx', 'm/other'])).toEqual([['m/MoreDoor', 'm/moreDoor']])
})
