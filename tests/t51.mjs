import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { fixture, login } from './fixture.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function catalog(p) {
    await login(p, env, 'password', true, false, false, '容器集群')
    await click(p, '命令栏')
    const input = p.getByLabel('命令输入')
    await input.fill('磁盘空间')
    const first = p.locator('.suggestions button').first()
    assert.match(await first.textContent(), /df -h/)
    await first.click()
    assert.equal(await input.inputValue(), 'df -h')
    await input.fill('docker logs --t')
    assert.match(await first.textContent(), /--tail 200/)
    await input.press('Tab')
    assert.equal((await input.inputValue()).trim(), 'docker logs --tail 200')
    await click(p, '关闭命令栏')
    assert.doesNotMatch(await p.locator('.xterm-rows:visible').innerText(), /--tail|df -h/)
    await click(p, 'Shell 集成')
    await click(p, '仅在本次 Bash 启用')
    await p.locator('.shell-status').waitFor()
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.press('Control+Space')
    const top = p.locator('.live-hints button').first()
    assert.match(await top.innerText(), /^docker/)
    await p.keyboard.press('Escape')
    await p.keyboard.type('docker logs --t')
    await output(p, 'tester$ docker logs --t')
    await p.waitForFunction(() =>
      document.querySelector('.ghost-hint')?.textContent.startsWith('ail 200'),
    )
    await top.click()
    await output(p, 'docker logs --tail 200')
    assert.doesNotMatch(await p.locator('.xterm-rows:visible').innerText(), /sample output/)
    console.log(
      'T51 T54 Chinese intent, parameter hints, host-specific ordering, keyboard and mouse insertion OK',
    )
  }),
)
