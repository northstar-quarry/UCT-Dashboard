// SIGN OUT WHAT A DEAD SWEEP LEFT (2026-12-21). A sweep signs its own session out when it closes (speed-rig/launch.mjs
// close()). One that was killed first (a cancelled job, a crash) leaves a live session of the bench member, whose cookie
// sits in the browser profile it was using. This opens that profile once more, asks the site whether it is still signed
// in, and if so POSTs /api/auth/logout FROM THE PAGE: the cookie is never read, printed or copied by this script.
//   node signout.mjs --profile DIR [--port N] [--chrome-version X.Y.Z.W]
// Prints one line: `leftover session: me <status> -> logout <status>` (or `me 401: already signed out`). The profile
// is left for the caller (pair.py) to delete. The 2026-11-17 incident class: 301 live sessions left on a synthetic account.
import { existsSync } from 'node:fs'
import { chromeBinary, startApp } from '../speed-rig/launch.mjs'
import { chromeVersionOf, headlessArgs, rigToken } from './isolate.mjs'

const arg = (k, d = '') => { const i = process.argv.indexOf(`--${k}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d }
const profile = arg('profile'), port = Number(arg('port', '9359'))
if (!profile || !existsSync(profile)) { console.log('leftover session: no-profile'); process.exit(0) }
const headless = process.platform !== 'win32'
let app = null, code = 0
try {
  app = await startApp('chrome', port, headless ? headlessArgs(arg('chrome-version') || chromeVersionOf(chromeBinary()), rigToken('cloud', 'signout')) : [], { profile, signIn: false })
  const me = await app.run(`fetch('/api/auth/me',{credentials:'include',cache:'no-store'}).then(r=>r.status)`)
  if (me !== 200) console.log(`leftover session: me ${me}: already signed out`)
  else {
    const out = await app.run(`fetch('/api/auth/logout',{method:'POST',credentials:'include'}).then(r=>r.status)`)
    const after = await app.run(`fetch('/api/auth/me',{credentials:'include',cache:'no-store'}).then(r=>r.status)`)
    console.log(`leftover session: me 200 -> logout ${out} (then me ${after})`)
    if (out !== 200 || after === 200) code = 1
  }
} catch (e) {
  console.log(`leftover session: failed (${String(e && e.message).split('\n')[0].slice(0, 100)})`)
  code = 1
} finally {
  if (app) await app.close().catch(() => {})
}
process.exit(code)
