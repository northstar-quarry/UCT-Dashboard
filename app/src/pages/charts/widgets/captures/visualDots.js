// Some 4,700 dots in a note's own text, so each is four characters: 10 bits across, 10 up, 4 of color.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
export const packDot = (x, y, c) => { const n = (x << 14) | (y << 4) | c; return B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63] }
export function unpackDots(s) {
  const at = Object.fromEntries([...B64].map((c, i) => [c, i]))
  return Array.from({ length: Math.floor(String(s || '').length / 4) }, (_, i) => {
    const n = [0, 1, 2, 3].reduce((a, k) => a * 64 + (at[s[i * 4 + k]] || 0), 0)
    return [(n >> 14) / 1023, ((n >> 4) & 1023) / 1023, n & 15]
  })
}
