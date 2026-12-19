export const editorNames = {
  notepad: 'Windows 记事本',
  vscode: 'Visual Studio Code',
  notepadPlusPlus: 'Notepad++',
  custom: '自定义编辑器',
} as const

export type EditorKind = keyof typeof editorNames
export type ExternalEditor = { kind: EditorKind; path: string }
export type AvailableEditors = Record<Exclude<EditorKind, 'custom'>, boolean>

export function defaultExternalEditor(): ExternalEditor {
  return { kind: 'notepad', path: '' }
}

export function readExternalEditor(value: unknown): ExternalEditor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultExternalEditor()
  const { kind, path } = value as Partial<ExternalEditor>
  return {
    kind: typeof kind === 'string' && Object.hasOwn(editorNames, kind) ? kind : 'notepad',
    path: typeof path === 'string' && path.length <= 1024 ? path : '',
  }
}

export function configuredEditor(value: ExternalEditor) {
  return value.kind !== 'custom' || value.path.length > 0
}
