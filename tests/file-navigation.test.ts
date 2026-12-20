import { expect, it } from 'vitest'
import { breadcrumbs } from '../src/files/paths'
import { parsePreferences, defaults } from '../src/terminal/preferences'
const paths = (path: string, local: boolean) => breadcrumbs(path, local).map((item) => item.path)
it('T156 preserves POSIX directory prefixes, spaces and colon characters', () => {
  expect(paths('/opt/日志/one:two/', false)).toEqual([
    '/',
    '/opt',
    '/opt/日志',
    '/opt/日志/one:two/',
  ])
  expect(paths('/', false)).toEqual(['/'])
  expect(paths('', false)).toEqual([])
})
it('T156 treats drive roots and UNC shares as indivisible, including extended paths', () => {
  expect(paths('C:\\Users\\dev\\日志', true)).toEqual([
    'C:\\',
    'C:\\Users',
    'C:\\Users\\dev',
    'C:\\Users\\dev\\日志',
  ])
  expect(paths('D:/temp/sub', true)).toEqual(['D:/', 'D:/temp', 'D:/temp/sub'])
  expect(paths('\\\\server\\share\\some\\folder', true)).toEqual([
    '\\\\server\\share\\',
    '\\\\server\\share\\some',
    '\\\\server\\share\\some\\folder',
  ])
  expect(paths('\\\\?\\UNC\\node\\share\\dir', true)).toEqual([
    '\\\\?\\UNC\\node\\share\\',
    '\\\\?\\UNC\\node\\share\\dir',
  ])
  expect(paths('\\\\?\\C:\\dir', true)).toEqual(['\\\\?\\C:\\', '\\\\?\\C:\\dir'])
})
it('T217 defaults to direct external editing and retains deliberate file actions', () => {
  expect(defaults().fileActivation).toBe('double')
  expect(defaults().remoteFileAction).toBe('external')
  expect(defaults().autoUploadExternalEdits).toBe(true)
  expect(
    parsePreferences('{"fileActivation":"single","remoteFileAction":"download"}'),
  ).toMatchObject({ fileActivation: 'double', remoteFileAction: 'external' })
  expect(
    parsePreferences('{"fileActivation":"double","remoteFileAction":"download"}'),
  ).toMatchObject({ fileActivation: 'double', remoteFileAction: 'download' })
  expect(
    parsePreferences(
      '{"externalEditor":{"kind":"notepad","path":""},"fileActivation":"single","remoteFileAction":"download"}',
    ),
  ).toMatchObject({ fileActivation: 'single', remoteFileAction: 'download' })
  expect(
    parsePreferences(
      '{"fileActivation":"double","directoryActivation":"double","remoteFileAction":"edit","localFileAction":"select"}',
    ),
  ).toMatchObject({
    fileActivation: 'double',
    directoryActivation: 'double',
    remoteFileAction: 'external',
    localFileAction: 'select',
  })
  expect(parsePreferences('{"remoteFileAction":"exec","localFileAction":"delete"}')).toEqual(
    defaults(),
  )
  expect(
    parsePreferences(
      '{"remoteFileAction":"edit","remoteFileActionPreferenceVersion":1,"autoUploadExternalEdits":false}',
    ),
  ).toMatchObject({ remoteFileAction: 'edit', autoUploadExternalEdits: false })
})

it('T197 retains the editor preference and validates remote file activation', () => {
  expect(parsePreferences('{}').externalEditor).toEqual({ kind: 'notepad', path: '' })
  const externalEditor = { kind: 'custom', path: 'C:\\Program Files\\Editor\\editor.exe' }
  expect(
    parsePreferences(JSON.stringify({ remoteFileAction: 'external', externalEditor })),
  ).toMatchObject({
    remoteFileAction: 'external',
    externalEditor,
  })
  expect(parsePreferences('{"externalEditor":{"kind":"shell","path":42}}').externalEditor).toEqual({
    kind: 'notepad',
    path: '',
  })
})
