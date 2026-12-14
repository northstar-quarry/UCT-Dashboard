// Pure geometry of brand/Mark3D (kept apart so the component file exports only the component).

/** The mark fills its box exactly: the square the intro's flight lands on is the whole box. */
export const MARK3D_FRAME = { cx: 0.5, cy: 0.5, side: 1 }

const DEPTH = 0.075          // edge depth as a fraction of the mark's size
const MAX_SLICES = 28        // GPU layers are full-size squares: enough for a solid edge, no more
/** The Z offsets of the slices, back to front, for a mark `size` px wide. First and last are the lit faces. */
export function mark3dSlices(size) {
  const depth = size * DEPTH
  const n = Math.min(MAX_SLICES, Math.max(5, Math.round(depth / 0.6) + 2))
  const out = []
  for (let i = n - 1; i >= 0; i--) out.push({ z: depth / 2 - (i * depth) / (n - 1), face: i === 0 || i === n - 1 })
  return out
}
