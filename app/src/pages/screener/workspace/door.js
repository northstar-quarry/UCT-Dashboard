// The boards' one entrance (pages/Screener.jsx). It is a file of its own so that a phone, which has no boards, does not
// download the list of what they load: that list sits in the file that asks for them.
export const open = () => import('./ScreenerWorkspace')
// What the Options boards are made of, for a pointer on its way to the switch.
export const options = () => import('./options/widgets')
