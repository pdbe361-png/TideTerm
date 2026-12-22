import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc, eventually } from './ops.mjs'

const content = 'fixture deployment package v1'
await fixture((a) =>
  fixture(async (b) => {
    let directory, id
    await desktop(
      async function deployTemplateVersioning(p, root) {
        directory = root
        const artifact = join(root, 'build-package.tar.gz')
        writeFileSync(artifact, content)
        mkdirSync(join(a.root, 'remote', 'deploy-app'))
        mkdirSync(join(b.root, 'remote', 'deploy-app'))
        await login(p, a, 'password', true, false, true, 'Deploy fixture A')
        await login(p, b, 'password', true, false, true, 'Deploy fixture B')
        await center(p, '自动化部署')
        await p.getByLabel('部署模板名称').fill('Fixture release')
        await p.getByLabel('远端部署目录').fill('/deploy-app')
        await p.getByLabel('发布文件名').fill('app.tar.gz')
        await click(p, '选中结果')
        const parameters = p.locator('details.deploy-section').filter({ hasText: '部署参数定义' })
        if (!(await parameters.evaluate((el) => el.open)))
          await parameters.locator('summary').click()
        await click(p, '添加部署参数')
        await p.getByLabel('参数标识 1').fill('TEXT')
        await p.getByLabel('参数名称 1').fill('Text')
        await click(p, '添加部署参数')
        await p.getByLabel('参数标识 2').fill('SECRET')
        await p.getByLabel('参数名称 2').fill('Secret')
        await p.getByLabel('参数类型 2').selectOption('secret')
        await click(p, '添加部署脚本步骤')
        await p.getByLabel('步骤名称 1').fill('Fixture apply')
        await p.getByLabel('部署步骤脚本 1').fill('printf "%s" "$TIDE_PARAM_TEXT"')
        await click(p, '保存部署模板版本')
        await p.getByText('部署模板版本已保存。', { exact: true }).waitFor()
        const first = (await ipc(p, 'deploy_template_list'))[0]
        id = first.id
        assert.equal(first.rev, 1)
        const v1 = await ipc(p, 'deploy_template_read', { id, rev: 1 })
        assert.equal(v1.members.length, 2)
        assert.equal(v1.artifactName, 'app.tar.gz')
        assert.equal(v1.parameters[1].default, '')
        await p.getByLabel('发布文件名').fill('app-v2.tar.gz')
        await click(p, '保存部署模板版本')
        await p.getByText('部署模板版本已保存。', { exact: true }).waitFor()
        const versions = await ipc(p, 'deploy_template_versions', { id })
        assert.deepEqual(
          versions.map((v) => v.rev),
          [2, 1],
        )
        assert.equal(
          (await ipc(p, 'deploy_template_read', { id, rev: 1 })).artifactName,
          'app.tar.gz',
        )
        await assert.rejects(ipc(p, 'deploy_template_save', { template: v1 }))
        // A version is immutable and remains deliberately selectable for deployment.
        await p.getByLabel('部署模板版本').selectOption('1')
        await p.getByLabel('发布文件名').waitFor()
        await click(p, '使用此版本发起部署')
        await p.getByLabel('发布版本标识').fill('fixture-v1')
        await p.getByLabel('本地发布文件路径').fill(artifact)
        await p.getByLabel('Text (TEXT)').fill("x';$(printf injected)")
        await p.getByLabel('Secret (SECRET)').fill('fixture-deploy-secret')
        await click(p, '预览自动化部署')
        const section = p
          .locator('.deploy-section')
          .filter({ has: p.getByRole('heading', { name: '已核验部署目标 · 2', exact: true }) })
        await section.waitFor()
        for (const target of await section.locator('details').all())
          await target.locator('summary').click()
        const text = await p.locator('.deployment').innerText()
        assert.ok(text.includes(createHash('sha256').update(content).digest('hex')))
        assert.ok(text.includes('/deploy-app/app.tar.gz'))
        assert.ok(text.includes('SHA256:'))
        assert.ok(text.includes("TIDE_PARAM_TEXT='x'\\'';$(printf injected)'"))
        assert.ok(text.includes("TIDE_PARAM_SECRET='[hidden]'"))
        assert.ok(!text.includes('fixture-deploy-secret'))
        assert.equal((await a.cmd('batchStats')).requests.length, 0)
        assert.equal((await b.cmd('batchStats')).requests.length, 0)
        await click(p, '返回修改')
        await p.getByLabel('Secret (SECRET)').fill('')
        await click(p, '预览自动化部署')
        await p.getByText('请输入有效的运行参数。', { exact: true }).waitFor()
        const db = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
        try {
          const records = db.prepare('select body from deploy_template_versions where id=?').all(id)
          assert.equal(records.length, 2)
          for (const record of records)
            assert.ok(!Buffer.from(record.body).includes(Buffer.from('Fixture release')))
        } finally {
          db.close()
        }
        console.log(
          'T265 immutable template revisions, saved targets, exact identity/path, local package SHA-256, parameter quoting/secret mask and stale/missing guards verified',
        )
      },
      { graceful: true },
    )
    await desktop(
      async function deployTemplateRestart(p) {
        await output(p, '中文回显')
        const versions = await ipc(p, 'deploy_template_versions', { id })
        assert.equal(versions.length, 2)
        await center(p, '自动化部署')
        await eventually(
          async () => (await p.getByLabel('部署模板名称').inputValue()) === 'Fixture release',
          'restored latest deployment template',
        )
        assert.equal(await p.getByLabel('部署模板名称').inputValue(), 'Fixture release')
        assert.equal(await p.getByLabel('发布文件名').inputValue(), 'app-v2.tar.gz')
        assert.equal((await a.cmd('stats')).auth, 1)
        assert.equal((await b.cmd('stats')).auth, 1)
        console.log(
          'T265 encrypted versions retained across restart without connecting or executing',
        )
      },
      { directory, graceful: true },
    )
  }),
)
