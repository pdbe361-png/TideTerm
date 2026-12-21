import assert from 'node:assert/strict'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { testPaste } from './paste.mjs'

await fixture((env) =>
  desktop(async function pasteEnter(p) {
    await login(p, env, 'password', true)
    await testPaste(p)
    assert.equal((await env.cmd('stats')).paste_ok, true)
    console.log(
      'T247 Enter confirmed one multiline paste, Escape cancelled, switching session discarded stale confirmation',
    )
  }),
)
