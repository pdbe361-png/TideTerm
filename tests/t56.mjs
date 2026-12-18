import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
const program = readFileSync('src/terminal/shell.ts', 'utf8')
  .split('String.raw' + String.fromCharCode(96))[1]
  .split(String.fromCharCode(96))[0]
  .replaceAll('@{', '$' + '{')
const home = mkdtempSync(join(tmpdir(), 'TideTerm-bash-test-'))
const git = spawnSync('where.exe', ['git.exe'], { windowsHide: true, encoding: 'utf8' }).stdout?.trim().split(/\r?\n/)[0]
const gitBash = git ? join(dirname(dirname(git)), 'bin', 'bash.exe') : ''
const bash =
  process.env.TIDE_BASH ||
  [gitBash, 'C:/Program Files/Git/bin/bash.exe'].find(existsSync) ||
  'bash'
const result = spawnSync(bash, ['--noprofile', '--norc', '-i'], {
  cwd: home,
  windowsHide: true,
  encoding: 'utf8',
  env: {
    ...process.env,
    HOME: home,
    HISTFILE: '/dev/null',
    BASH_ENV: '',
    ENV: '',
    TERM: 'dumb',
    PS1: 'test$ ',
    PROMPT_COMMAND: '',
  },
  input: program + '\nprintf "OK\\n"\nfalse\nexit 0\n',
})
assert.equal(result.status, 0)
assert.match(result.stdout, /OK/)
const combined = result.stdout + result.stderr
for (const marker of ['A', 'B', 'C', 'D;0', 'D;1'])
  assert.ok(combined.includes('\x1b]133;' + marker + '\x07'), 'missing ' + marker)
console.log('T56 interactive Bash in empty temp HOME: A/B/C/D, success, failure OK')
