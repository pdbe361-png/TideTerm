import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
// Only the local recorder drives Bash. The disposable SSH server compares
// client traffic with the trace and replays the original PTY response.
const trace = JSON.parse(
  execFileSync('wsl.exe', ['--cd', '/tmp', '--exec', '/usr/bin/python3', '-I', '-'], {
    input: readFileSync('tests/prompt_trace.py'),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 25000,
  }),
)
assert.ok(Buffer.from(trace[0][1], 'hex').includes('[lab@node ~]'))
await fixture((env) =>
  desktop(async function readLineReplay(p) {
    await env.cmd('trace ' + JSON.stringify(trace))
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('echo Tide-demo')
    await output(p, '$ echo Tide-demo')
    await p.keyboard.press('Enter')
    await p.waitForFunction(() =>
      Array.from(document.querySelectorAll('.xterm-rows')).some(
        (el) => el.textContent.split('[lab@node ~]').length === 3,
      ),
    )
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('echo Ti')
    await p.waitForFunction(() => document.querySelector('.ghost-hint')?.textContent === 'de-demo')
    assert.equal(await p.locator('.shell-status').count(), 0)
    console.log(
      'T73 T75 WSL Bash PTY trace replayed through SSH, no shell integration, Readline echo OK',
    )
  }),
)
