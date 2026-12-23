import type { PanelName, WorkspaceState } from './model'
export type Zone = 'left' | 'right' | 'bottom'
export const panelLabels: Record<PanelName, string> = {
  history: '命令历史',
  snippets: '快捷命令',
  files: '文件面板',
  assistant: 'AI 助手',
}
export const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max))
export function dockLayout(
  state: WorkspaceState,
  active: PanelName[],
  priority: PanelName[],
  width: number,
  height: number,
  split = { columns: 1, rows: 1 },
) {
  const zones: Record<Zone, PanelName[]> = { left: [], right: [], bottom: [] }
  for (const panel of active) {
    const preferred = state[panel].side
    if (preferred !== 'dialog') zones[preferred].push(panel)
  }
  const rank = (panel: PanelName) => {
    const i = priority.indexOf(panel)
    return i < 0 ? priority.length : i
  }
  const front = (names: PanelName[]) => names.slice().sort((a, b) => rank(a) - rank(b))[0]
  // Keep a usable terminal area; a temporarily narrow window stacks panels
  // at the bottom, leaving their chosen positions and dimensions intact.
  const centerWidth =
    split.columns > 1
      ? Math.min(500, Math.max(260, Math.floor(width * 0.65)))
      : Math.min(300, Math.max(130, Math.floor(width * 0.55)))
  const sideBudget = Math.max(0, width - centerWidth)
  const moveToBottom = (zone: 'left' | 'right') => {
    zones.bottom.push(...zones[zone])
    zones[zone] = []
  }
  if (sideBudget < 220) {
    moveToBottom('left')
    moveToBottom('right')
  } else if (sideBudget < 440 && zones.left.length && zones.right.length) {
    moveToBottom(rank(front(zones.left)) <= rank(front(zones.right)) ? 'right' : 'left')
  }
  const selected: Record<Zone, PanelName | undefined> = {
    left: front(zones.left),
    right: front(zones.right),
    bottom: front(zones.bottom),
  }
  const sides = (['left', 'right'] as const).filter((zone) => selected[zone])
  const desired = sides.map((zone) => state[selected[zone]!].width)
  const minimums = sides.length * 220
  const available = Math.max(0, sideBudget - minimums)
  const extras = desired.map((n) => Math.max(0, n - 220))
  const requested = extras.reduce((a, b) => a + b, 0)
  const sizes: Record<Zone, number> = { left: 0, right: 0, bottom: 0 }
  sides.forEach((zone, i) => {
    sizes[zone] =
      220 +
      Math.floor(
        requested > available && requested ? (extras[i] * available) / requested : extras[i],
      )
  })
  const centerHeight =
    split.rows > 1
      ? Math.min(300, Math.max(100, height - 110))
      : Math.min(180, Math.max(60, height - 110))
  const bottomLimit = Math.max(0, Math.floor(height - centerHeight))
  if (selected.bottom) sizes.bottom = Math.min(state[selected.bottom].height, bottomLimit)
  const limits: Record<Zone, number> = {
    left: Math.max(0, Math.min(960, Math.floor(sideBudget) - (selected.right ? 220 : 0))),
    right: Math.max(0, Math.min(960, Math.floor(sideBudget) - (selected.left ? 220 : 0))),
    bottom: Math.min(560, bottomLimit),
  }
  const zoneFor: Partial<Record<PanelName, Zone>> = {}
  for (const zone of ['left', 'right', 'bottom'] as const)
    for (const panel of zones[zone]) zoneFor[panel] = zone
  return { zones, selected, zoneFor, sizes, limits }
}
