import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
// Fixed, non-mutating probes of the deployment shell contract on the local WSL distro.
const run = (input) =>
  spawnSync('wsl.exe', ['--exec', '/bin/sh', '-se'], {
    input,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  })
const success = run("printf 'ok\\n'\n")
assert.equal(success.status, 0)
assert.equal(success.stdout.trim(), 'ok')
const failed = run("printf 'fixture-error\\n' >&2\nexit 7\n")
assert.equal(failed.status, 7)
assert.ok(failed.stderr.includes('fixture-error'))
const early = run("false\nprintf 'continued\\n'\n")
assert.equal(early.status, 1)
assert.ok(!early.stdout.includes('continued'))
console.log('WSL sh -se: stdin, exit status, stderr and early stop OK')
