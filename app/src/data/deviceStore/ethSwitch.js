// The extended-hours device packs' switch, alone (extHours.js has the rest): the page's shell asks it on every page load,
// so it is all that reaches the first open's bytes.
export const ETH_PACKS_KEY = 'uct.deviceStore.eth'
/** On for every browser that says nothing ('0' in localStorage turns one browser off). Taking it back is this line. */
export const ETH_PACKS_DEFAULT = true

let _switch = null           // read once per page load

/** Is the switch on in this browser? */
export function ethSwitchOn() {
  if (_switch == null) {
    let v = null
    try { v = localStorage.getItem(ETH_PACKS_KEY) } catch { v = null }
    _switch = v === '1' ? true : v === '0' ? false : ETH_PACKS_DEFAULT
  }
  return _switch
}

/** (tests) */
export function _setEthSwitch(on) { _switch = on }
