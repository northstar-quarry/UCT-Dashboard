// (2026-12-24, the coin logos) Is a loaded logo a WHITE mark on nothing? XRP's and Cardano's are, and a logo sits on a white
// circle, so they read as an empty one. Read from a 24 px copy of an image the page already holds (same origin); a doubt or a
// fault says no and the logo is drawn as ever.
const N = 24

/** Pure: RGBA bytes -> true when what is drawn is (nearly) all white and some of the picture is see-through. */
export function isWhiteMark(px) {
  let drawn = 0, white = 0
  const all = px.length / 4
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue
    drawn++
    if (px[i] > 232 && px[i + 1] > 232 && px[i + 2] > 232) white++
  }
  return drawn > all * 0.02 && drawn < all * 0.9 && white >= drawn * 0.97
}

export function imageIsWhiteMark(img) {
  try {
    const c = document.createElement('canvas')
    c.width = N; c.height = N
    const x = c.getContext('2d', { willReadFrequently: true })
    x.drawImage(img, 0, 0, N, N)
    return isWhiteMark(x.getImageData(0, 0, N, N).data)
  } catch { return false }
}
