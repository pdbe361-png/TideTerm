import { expect, it } from 'vitest'
import { defaultWorkspace, changeWorkspace } from '../src/workspace/model'
import { dockLayout } from '../src/workspace/layout'
it('T157 side docks and stacks reserve a central area and narrow windows stack panels without changing settings', () => {
  let state = defaultWorkspace()
  state = changeWorkspace(state, {
    op: 'dock',
    panel: 'history',
    side: 'left',
    width: 440,
    open: true,
  })
  state = changeWorkspace(state, {
    op: 'dock',
    panel: 'snippets',
    side: 'right',
    width: 390,
    open: true,
  })
  const before = JSON.stringify(state)
  const large = dockLayout(state, ['history', 'snippets', 'files'], ['files'], 1280, 650)
  expect(large.zones).toEqual({ left: ['history'], right: ['snippets', 'files'], bottom: [] })
  expect(large.selected.right).toBe('files')
  expect(large.sizes.left).toBe(440)
  expect(large.sizes.right).toBe(330)
  const bottom = changeWorkspace(state, { op: 'dock', panel: 'snippets', side: 'bottom' })
  const grid = dockLayout(bottom, ['history', 'snippets', 'files'], ['files'], 945, 450, {
    columns: 2,
    rows: 2,
  })
  expect(grid.sizes.bottom).toBe(150)
  expect(945 - grid.sizes.left - grid.sizes.right).toBeGreaterThanOrEqual(500)
  expect(450 - grid.sizes.bottom).toBeGreaterThanOrEqual(300)
  const narrow = dockLayout(state, ['history', 'snippets', 'files'], ['history'], 510, 230)
  expect(narrow.zoneFor.history).toBe('left')
  expect(narrow.zoneFor.files).toBe('bottom')
  expect(narrow.sizes.bottom).toBeLessThanOrEqual(120)
  const tiny = dockLayout(state, ['history', 'snippets', 'files'], ['snippets'], 350, 240)
  expect(tiny.zones.bottom).toHaveLength(3)
  expect(tiny.selected.bottom).toBe('snippets')
  expect(JSON.stringify(state)).toBe(before)
})
it('T157 persists independent panel dimensions and resets layout without clearing closed groups', () => {
  let state = changeWorkspace(defaultWorkspace(), { op: 'group', path: '组', collapsed: true })
  state = changeWorkspace(state, {
    op: 'dock',
    panel: 'history',
    side: 'bottom',
    height: 230,
    open: true,
  })
  state = changeWorkspace(state, {
    op: 'dock',
    panel: 'snippets',
    side: 'left',
    width: 430,
    open: true,
  })
  state = changeWorkspace(state, { op: 'sidebar', width: 310 })
  expect(state).toMatchObject({
    sidebarWidth: 310,
    history: { open: true, height: 230, side: 'bottom' },
    snippets: { open: true, width: 430, side: 'left' },
  })
  expect(
    changeWorkspace(state, { op: 'dock', panel: 'history', side: 'dialog' }).history.open,
  ).toBe(false)
  expect(changeWorkspace(state, { op: 'resetLayout' })).toEqual({
    ...defaultWorkspace(),
    closedGroups: ['组'],
  })
})

it('T282 AI workspace has independent dock size, floating state and narrow-window stacking', () => {
  const before = defaultWorkspace()
  const state = changeWorkspace(before, {
    op: 'dock',
    panel: 'assistant',
    side: 'right',
    width: 510,
    open: true,
  })
  expect(before.assistant.open).toBe(false)
  expect(dockLayout(state, ['assistant', 'files'], ['assistant'], 1100, 650).selected.right).toBe(
    'assistant',
  )
  const narrow = dockLayout(state, ['assistant'], ['assistant'], 300, 480)
  expect(narrow.selected.bottom).toBe('assistant')
  const floating = changeWorkspace(state, { op: 'dock', panel: 'assistant', side: 'dialog' })
  expect(floating.assistant).toMatchObject({ side: 'dialog', open: true, width: 510 })
  expect(changeWorkspace(floating, { op: 'resetLayout' }).assistant).toEqual(before.assistant)
})
