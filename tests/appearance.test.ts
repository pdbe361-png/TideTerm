import { expect, it } from 'vitest'
import {
  defaults,
  parsePreferences,
  terminalColors,
  terminalBackground,
  terminalOptions,
  colorValue,
} from '../src/terminal/preferences'

it('T155 retains old defaults, stores independent spacing and safe customized colors, clamps invalid preference fields', () => {
  const p = parsePreferences(
    JSON.stringify({
      theme: 'forest',
      customTheme: true,
      customColors: {
        background: '#123456',
        foreground: '#abcdef',
        brightRed: '#ff2222',
        evil: '#000000',
        blue: 'url(evil)',
      },
      opacity: 65,
      letterSpacing: 3,
      height: 144,
      hiddenToolbar: ['clear', 'clear', 'bad'],
      hiddenStatus: ['encoding', 'bad'],
    }),
  )
  expect(p.customColors).toEqual({
    background: '#123456',
    foreground: '#abcdef',
    brightRed: '#ff2222',
  })
  expect(p.hiddenToolbar).toEqual(['clear'])
  expect(p.hiddenStatus).toEqual(['encoding'])
  expect(terminalOptions(p)).toMatchObject({
    letterSpacing: 3,
    lineHeight: 1.44,
    theme: { background: '#123456', foreground: '#abcdef' },
  })
  expect(terminalBackground(p)).toBe('rgba(18, 52, 86, 0.65)')
  expect(terminalColors({ ...p, customTheme: false }).background).toBe('#0e1918')
  expect(colorValue(defaults(), 'brightRed')).toBe('#ef2929')
  expect(parsePreferences(JSON.stringify({ opacity: 0, letterSpacing: 12 }))).toEqual(defaults())
})
