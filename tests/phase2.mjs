import { execFileSync } from 'node:child_process'
function check(file, ...args) {
  execFileSync(process.execPath, ['tests/' + file + '.mjs', ...args], {
    windowsHide: true,
    stdio: 'inherit',
    timeout: 115000,
  })
}
for (let n = 11; n <= 20; n++) check('t' + n)
for (const shell of ['powershell', 'cmd', 'wsl']) check('local', shell)
check('workspace')
check('upgrade')
console.log('T11–T23 and multi-session workspace OK')
