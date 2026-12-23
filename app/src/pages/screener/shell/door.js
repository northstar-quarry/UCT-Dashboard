// The older page's one entrance (pages/Screener.jsx), a file of its own for the reason the boards have one
// (../workspace/door.js): the list of everything the older page loads sits in the file that asks for it, and
// pages/Screener.jsx is downloaded by every phone.
export const open = () => import('./ScannerShell')
