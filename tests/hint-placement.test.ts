import { expect, it } from 'vitest'
import { placeHints } from '../src/terminal/hintPlacement'
it('T144 keeps dropdown within the terminal with room below or above the caret', () => {
  const bounds = { left: 4, top: 24, width: 710, height: 420 }
  const top = placeHints(bounds, { x: 699, y: 26, height: 20 }, 490, 5)
  expect(top).toMatchObject({ width: 490, above: false, top: 49 })
  expect(top.left + top.width).toBeLessThanOrEqual(710)
  const bottom = placeHints(bounds, { x: 40, y: 408, height: 20 }, 490, 8)
  expect(bottom.above).toBe(true)
  expect(bottom.top - bottom.maxHeight).toBeGreaterThanOrEqual(bounds.top)
  const narrow = placeHints(
    { ...bounds, width: 180, height: 220 },
    { x: 177, y: 100, height: 20 },
    600,
    10,
  )
  expect(narrow).toMatchObject({ width: 172, compact: true })
  expect(narrow.maxHeight).toBeGreaterThan(0)
  expect(narrow.left + narrow.width).toBeLessThanOrEqual(184)
})
