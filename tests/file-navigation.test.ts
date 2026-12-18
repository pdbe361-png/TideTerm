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
it('T156 retains legacy clicks and validates new double-click settings', () => {
  expect(defaults().fileActivation).toBe('single')
  expect(
    parsePreferences(
      '{"fileActivation":"double","directoryActivation":"double","remoteFileAction":"edit","localFileAction":"select"}',
    ),
  ).toMatchObject({
    fileActivation: 'double',
    directoryActivation: 'double',
    remoteFileAction: 'edit',
    localFileAction: 'select',
  })
  expect(parsePreferences('{"remoteFileAction":"exec","localFileAction":"delete"}')).toEqual(
    defaults(),
  )
})
