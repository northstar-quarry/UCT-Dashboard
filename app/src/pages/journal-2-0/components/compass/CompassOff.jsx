/** Compass is turned off for this account: that, and the way to its switch (hooks/useCompassOff.js). `children`: what can be
    done without Compass. */
import { OFF, SWITCH } from '../../lib/coachWords'
import w from '../CoachWriting.module.css'
import c from './compass.module.css'

export default function CompassOff({ openSettings, children = null }) {
  return (
    <div className={c.none} data-off="">
      <p>{OFF}{!openSettings && <> <br />{SWITCH}</>}</p>
      {openSettings && <button type="button" className={w.act} onClick={openSettings}>Open Account settings</button>}
      {children}
    </div>
  )
}
