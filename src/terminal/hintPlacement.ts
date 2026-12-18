// All coordinates are relative to the terminal pane. Reserve the caret row
// and choose the side with room for the whole list or the most available space.
export function placeHints(
  bounds: { left: number; top: number; width: number; height: number },
  caret: { x: number; y: number; height: number },
  desiredWidth: number,
  rows: number,
) {
  const margin = 4
  const width = Math.max(1, Math.min(Math.max(430, desiredWidth), 640, bounds.width - margin * 2))
  const leftLimit = bounds.left + margin
  const rightLimit = Math.max(leftLimit, bounds.left + bounds.width - width - margin)
  const above = Math.max(0, caret.y - bounds.top - 3 - margin)
  const below = Math.max(0, bounds.top + bounds.height - caret.y - caret.height - 3 - margin)
  const wanted = rows * 32 + 40
  const flip = below < wanted && above > below
  return {
    width,
    left: Math.max(leftLimit, Math.min(caret.x, rightLimit)),
    top: flip ? caret.y - 3 : caret.y + caret.height + 3,
    above: flip,
    maxHeight: Math.max(0, flip ? above : below),
    compact: width < 365,
  }
}
