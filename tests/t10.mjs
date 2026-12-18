import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

await fixture(async (env) => {
  let directory
  const marker = 'BODY_' + Date.now()
  await desktop(
    async function save(page, root) {
      directory = root
      await output(page, '中文回显')
      assert.equal(await page.locator('.profile').count(), 0)
      await page.getByRole('button', { name: '新建 SSH 连接' }).click()
      await page.getByPlaceholder('IP 或域名').fill('127.0.0.1')
      await page.locator('input[type=number]').fill(String(env.port))
      await page.getByPlaceholder('登录用户').fill('user-test')
      await page.getByPlaceholder('默认使用主机地址').fill('重启验证')
      await page.getByText('保存会话', { exact: true }).click()
      await page.getByText('仅保存', { exact: true }).click()
      await page.locator('.profile').waitFor()
      await page.getByLabel('放大字号').click()
      await page.waitForFunction(
        async () => (await window.__TAURI_INTERNALS__.invoke('settings'))?.font === 16,
      )
      await login(page, env, 'password', true)
      await page.locator('.xterm-screen:visible').click()
      await page.keyboard.insertText(marker)
      await output(page, marker)
    },
    { graceful: true },
  )
  const attempts = await env.cmd('stats')
  await desktop(
    async function reopen(page) {
      await output(page, '中文回显')
      await page.getByText('重启验证', { exact: true }).waitFor()
      assert.equal(await page.locator('.size').innerText(), '16')
      await delay(1500)
      await tasks(page, 1)
      assert.equal(await page.locator('.tab').count(), 1)
      const stats = await env.cmd('stats')
      assert.equal(stats.auth, attempts.auth)
      assert.equal(stats.active, 0)
      const log = readFileSync(join(directory, 'diagnostics.log'), 'utf8')
      const db = readFileSync(join(directory, 'tideterm.db'))
      assert.equal(log.match(/Started/g)?.length, 2)
      for (const text of [env.password, env.key, marker, 'TEST password READY']) {
        assert.ok(!log.includes(text))
        assert.ok(!db.includes(text))
      }
      for (const text of ['127.0.0.1', 'user-test', '重启验证']) assert.ok(!log.includes(text))
      console.log(
        'T10 isolated data: native close, profile, font, offline startup, diagnostics clean',
      )
    },
    { directory, graceful: true },
  )
})
