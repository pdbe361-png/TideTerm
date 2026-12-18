import { execFileSync } from 'node:child_process'
for (const file of [
  ...Array.from({ length: 10 }, (_, i) => 't' + (24 + i)),
  'ops-workspace',
  'backup-extra',
  'selection',
  ...(process.env.TIDE_PTY_TEST === '1' ? ['script-stdin'] : []),
]) {
  execFileSync(process.execPath, ['tests/' + file + '.mjs'], {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 100000,
  })
}
console.log('T24–T33, disconnected operations and selective restore OK')
