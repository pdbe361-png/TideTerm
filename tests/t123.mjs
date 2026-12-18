import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { choice, enableRemote, interruptLine } from './remote-hints.mjs'
await fixture((env) =>
  desktop(async function remotePaths(p) {
    const root = join(env.root, 'remote')
    mkdirSync(join(root, 'app'))
    mkdirSync(join(root, 'app', 'tide docs'))
    writeFileSync(join(root, 'app', 'tide-file'), 'fixture')
    writeFileSync(join(root, '资料', 'report one.txt'), 'fixture')
    writeFileSync(join(root, 'tide-home'), 'fixture')
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await enableRemote(p, '文件与目录')
    await p.keyboard.type('cd ti')
    await choice(p, 'tide\\ docs/').waitFor()
    assert.equal(await choice(p, 'tide-file').count(), 0)
    await p.screenshot({ path: 'test-results/091-paths.png' })
    await p.keyboard.press('Tab')
    await output(p, 'cd tide\\ docs/')
    await interruptLine(p)
    await p.keyboard.type('cat ~/tide')
    await choice(p, '~/tide-home').waitFor()
    await interruptLine(p)
    await p.keyboard.type('cd /')
    await choice(p, '资料/').waitFor()
    await interruptLine(p)
    await p.keyboard.type('cwd-ok')
    await p.keyboard.press('Enter')
    await output(p, 'sample output')
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('cat ./rep')
    await choice(p, './report\\ one.txt').waitFor()
    const before = (await env.cmd('stats')).typed
    await p.keyboard.press('Control+ArrowRight')
    await output(p, 'cat ./report\\ one.txt')
    const stats = await env.cmd('stats')
    assert.equal(stats.typed - before, 'ort\\ one.txt'.length)
    assert.ok(stats.hints.length >= 3 && stats.hints.every((v) => v === 'paths'))
    console.log(
      'T123 SFTP only, home, relative, absolute, OSC 7, Chinese, escaping, directory-only and suffix OK',
    )
  }),
)
