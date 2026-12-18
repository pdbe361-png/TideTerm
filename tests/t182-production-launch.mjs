import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop } from './desktop.mjs'
import { center, ipc, seed } from './ops.mjs'

const version = process.env.TIDE_LAUNCH_FIXTURE_VERSION
const marker = resolve(process.env.TIDE_LAUNCH_FIXTURE_MARKER)
const data = resolve(process.env.TIDE_LAUNCH_FIXTURE_DATA)
assert.match(marker, /TideTerm-launch-qa-[a-f0-9]+[\\/].+marker\.txt$/i)
assert.match(
  data,
  /TideTerm-launch-qa-[a-f0-9]+[\\/]artifacts[\\/][^\\/]+[\\/]TideTerm[\\/]TideTerm-data$/i,
)
assert.ok(!existsSync(marker))

await desktop(
  async function productionMaintenanceHandoff(p, _root, process, stopping) {
    await seed(p, 1)
    const status = await ipc(p, 'maintenance_status')
    assert.equal(status.currentVersion, version)
    assert.equal(status.portableData, true)
    assert.ok(status.archives.some((entry) => entry.directory === version))
    await center(p, '配置与版本')
    const manager = p.locator('.version-management')
    await manager.getByLabel('本地已归档版本').selectOption(version)
    await manager.getByRole('button', { name: '选择归档版本' }).click()
    await manager.getByText('SHA-256 一致', { exact: true }).waitFor()
    await manager.getByLabel('我已核对安装包及 SHA-256 来自可信的发布渠道。').check()
    await manager.locator('.setup-preview button.primary').click()
    await p.locator('.window-guard').waitFor()
    stopping()
    await p
      .locator('.window-guard')
      .getByRole('button', { name: '备份并退出' })
      .click()
      .catch((error) => {
        if (!error.message.includes('Target page, context or browser has been closed')) throw error
      })
    for (let i = 0; i < 100 && (process.exitCode === null || !existsSync(marker)); i++)
      await delay(100)
    assert.equal(process.exitCode, 0)
    assert.ok(
      existsSync(marker),
      'The Windows process created by the production launcher did not run',
    )
    assert.ok(readdirSync(join(data, 'snapshots')).some((file) => file.endsWith('.bin')))
    console.log(
      'T184 actual Release handoff opened the verified isolated Windows fixture installer after snapshot and graceful exit',
    )
  },
  { args: ['--portable'], dataDirectory: data, graceful: true, startupTimeout: 30000 },
)
