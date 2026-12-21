import assert from 'node:assert/strict'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc } from './ops.mjs'

await fixture((env) =>
  desktop(async function batchTemplatePreview(p) {
    await login(p, env, 'password', true, false, true, 'Batch template A')
    await login(p, env, 'password', false, false, true, 'Batch template B')
    await center(p, '批量运维')
    await click(p, '选中结果')
    await p.getByLabel('任务名称', { exact: true }).fill('Fixture parameter template')
    await p.getByLabel('任务脚本').fill('printf "%s" "$TIDE_PARAM_TEXT"')
    await p.locator('.parameter-section summary').click()
    await p.getByRole('button', { name: /添加参数/ }).click()
    await p.getByLabel('参数标识 1').fill('TEXT')
    await p.getByLabel('参数名称 1').fill('Text')
    await p.getByRole('button', { name: /添加参数/ }).click()
    await p.getByLabel('参数标识 2').fill('SECRET')
    await p.getByLabel('参数名称 2').fill('Secret')
    await p.getByLabel('参数类型 2').selectOption('secret')
    await p.getByLabel('运行参数 TEXT').fill("x';$(printf injected)")
    await p.getByLabel('运行参数 SECRET').fill('fixture-batch-secret')
    await click(p, '保存任务模板')
    await p.getByText('任务模板已保存', { exact: true }).waitFor()
    const catalog = (await ipc(p, 'batch_catalog_list')).find(
      (item) => item.detail.kind === 'template',
    )
    assert.equal(catalog.detail.template.parameters[1].default, '')
    assert.ok(!JSON.stringify(catalog).includes('fixture-batch-secret'))
    await p.getByText('按目标覆盖参数', { exact: true }).click()
    await p.getByLabel('参数覆盖目标').selectOption({ label: 'Batch template B' })
    await p.getByLabel('覆盖参数 TEXT').check()
    await p.getByLabel('目标参数 TEXT').fill('override')
    await click(p, '预览批量任务')
    const review = p.getByRole('region', { name: '批量任务预览' })
    await review.waitFor()
    const entries = review.locator('details')
    assert.equal(await entries.count(), 2)
    for (const entry of await entries.all()) await entry.locator('summary').click()
    const text = await review.innerText()
    assert.ok(text.includes("TIDE_PARAM_TEXT='x'\\'';$(printf injected)'"))
    assert.ok(text.includes("TIDE_PARAM_TEXT='override'"))
    assert.ok(text.includes("TIDE_PARAM_SECRET='[hidden]'"))
    assert.ok(!text.includes('fixture-batch-secret'))
    assert.ok(text.includes('SHA256:'))
    assert.equal((await env.cmd('batchStats')).requests.length, 0)
    await click(p, '取消预览')
    assert.equal((await env.cmd('batchStats')).requests.length, 0)
    await p.getByLabel('运行参数 SECRET').fill('')
    await click(p, '预览批量任务')
    await p.getByText('请填写有效的运行参数。', { exact: true }).waitFor()
    assert.equal((await env.cmd('batchStats')).requests.length, 0)
    console.log(
      'T256 saved typed templates, POSIX quoting, per-target overrides, exact authenticated host preview, secret masking and missing-value rejection OK',
    )
  }),
)
