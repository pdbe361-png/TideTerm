import { defaultFileView, readFileView, type FileColumnKey, type FileView } from '../files/listing'

export type DockSide = 'dialog' | 'left' | 'right' | 'bottom'
export type PanelName = 'history' | 'snippets' | 'files' | 'assistant'
export type QuickSection = 'pinned' | 'recent'
export type DockState = { side: DockSide; width: number; height: number; open: boolean }
export type WorkspaceState = {
  closedGroups: string[]
  closedQuick: QuickSection[]
  sidebarWidth: number
  history: DockState
  snippets: DockState
  files: DockState
  assistant: DockState
  filesDual: boolean
  filesExpanded: boolean
  filesLocalDirectory: string
  filesRemoteHidden: boolean
  filesLocalHidden: boolean
  filesRemoteView: FileView
  filesLocalView: FileView
}
export type WorkspaceChange =
  | { op: 'group'; path: string; collapsed: boolean }
  | { op: 'quick'; section: QuickSection; collapsed: boolean }
  | { op: 'sidebar'; width: number }
  | ({ op: 'dock'; panel: PanelName } & Partial<DockState>)
  | { op: 'fileMode'; dual: boolean }
  | { op: 'fileExpanded'; expanded: boolean }
  | { op: 'localDirectory'; path: string }
  | { op: 'fileHidden'; local: boolean; shown: boolean }
  | ({ op: 'fileView'; local: boolean } & Partial<FileView>)
  | { op: 'fileWidth'; local: boolean; column: FileColumnKey | null; width: number | null }
  | { op: 'resetLayout' }

export const defaultWorkspace = (): WorkspaceState => ({
  closedGroups: [],
  closedQuick: [],
  sidebarWidth: 235,
  history: { side: 'dialog', width: 405, height: 280, open: false },
  snippets: { side: 'dialog', width: 350, height: 245, open: false },
  files: { side: 'right', width: 330, height: 270, open: false },
  assistant: { side: 'right', width: 430, height: 360, open: false },
  filesDual: false,
  filesExpanded: false,
  filesLocalDirectory: '',
  filesRemoteHidden: false,
  filesLocalHidden: false,
  filesRemoteView: defaultFileView(),
  filesLocalView: defaultFileView(),
})
const integer = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback
const object = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const sides: DockSide[] = ['dialog', 'left', 'right', 'bottom']
export function readWorkspace(raw: unknown): WorkspaceState {
  const v = object(raw)
  const next = defaultWorkspace()
  next.filesDual = v.filesDual === true
  next.filesExpanded = v.filesExpanded === true
  next.filesRemoteHidden = v.filesRemoteHidden === true
  next.filesLocalHidden = v.filesLocalHidden === true
  next.filesRemoteView = readFileView(v.filesRemoteView)
  next.filesLocalView = readFileView(v.filesLocalView)
  if (
    typeof v.filesLocalDirectory === 'string' &&
    v.filesLocalDirectory.length <= 4096 &&
    !/[\x00-\x1f\x7f]/.test(v.filesLocalDirectory)
  )
    next.filesLocalDirectory = v.filesLocalDirectory
  if (Array.isArray(v.closedGroups))
    next.closedGroups = [
      ...new Set(
        v.closedGroups.filter(
          (s): s is string =>
            typeof s === 'string' && s.length <= 4096 && !/[\x00-\x1f\x7f]/.test(s),
        ),
      ),
    ].slice(0, 4096)
  if (Array.isArray(v.closedQuick))
    next.closedQuick = [
      ...new Set(v.closedQuick.filter((s): s is QuickSection => s === 'pinned' || s === 'recent')),
    ]
  next.sidebarWidth = integer(v.sidebarWidth, 180, 480, next.sidebarWidth)
  for (const panel of ['history', 'snippets', 'files', 'assistant'] as const) {
    const item = object(v[panel]),
      state = next[panel]
    if (sides.includes(item.side as DockSide) && !(panel === 'files' && item.side === 'dialog'))
      state.side = item.side as DockSide
    state.width = integer(item.width, 220, 960, state.width)
    state.height = integer(item.height, 110, 560, state.height)
    state.open =
      panel !== 'files' && (panel === 'assistant' || state.side !== 'dialog') && item.open === true
  }
  return next
}
function toggle<T>(values: T[], item: T, closed: boolean) {
  return closed ? [...new Set([...values, item])] : values.filter((v) => v !== item)
}
export function changeWorkspace(current: WorkspaceState, change: WorkspaceChange): WorkspaceState {
  const next = readWorkspace(current)
  if (change.op === 'group')
    next.closedGroups = toggle(next.closedGroups, change.path, change.collapsed)
  else if (change.op === 'quick')
    next.closedQuick = toggle(next.closedQuick, change.section, change.collapsed)
  else if (change.op === 'sidebar') next.sidebarWidth = change.width
  else if (change.op === 'fileMode') next.filesDual = change.dual
  else if (change.op === 'fileExpanded') next.filesExpanded = change.expanded
  else if (change.op === 'localDirectory') next.filesLocalDirectory = change.path
  else if (change.op === 'fileHidden') {
    if (change.local) next.filesLocalHidden = change.shown
    else next.filesRemoteHidden = change.shown
  } else if (change.op === 'fileView') {
    const field = change.local ? 'filesLocalView' : 'filesRemoteView'
    const { op, local, ...view } = change
    next[field] = readFileView({ ...next[field], ...view })
  } else if (change.op === 'fileWidth') {
    const field = change.local ? 'filesLocalView' : 'filesRemoteView'
    const widths = { ...next[field].widths }
    if (change.column === null) next[field] = readFileView({ ...next[field], widths: {} })
    else {
      if (change.width === null) delete widths[change.column]
      else widths[change.column] = change.width
      next[field] = readFileView({ ...next[field], widths })
    }
  } else if (change.op === 'dock') {
    const { op, panel, ...patch } = change
    next[panel] = { ...next[panel], ...patch }
  } else {
    const defaults = defaultWorkspace()
    next.sidebarWidth = defaults.sidebarWidth
    next.history = defaults.history
    next.snippets = defaults.snippets
    next.files = defaults.files
    next.assistant = defaults.assistant
    next.filesDual = defaults.filesDual
    next.filesExpanded = defaults.filesExpanded
    next.filesRemoteView = readFileView({
      ...next.filesRemoteView,
      widths: {},
      columns: [],
      hiddenColumns: [],
    })
    next.filesLocalView = readFileView({
      ...next.filesLocalView,
      widths: {},
      columns: [],
      hiddenColumns: [],
    })
  }
  return readWorkspace(next)
}
