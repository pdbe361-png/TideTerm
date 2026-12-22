// Exercise the exact portable release binary in an isolated directory.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { login } from './fixture.mjs'
import { back, center, click, ipc } from './ops.mjs'
import {
  bindings,
  digest,
  finished,
  fixtures,
  gate,
  remoteFile,
  save,
  template,
} from './deploy.mjs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const program = resolve(process.env.TIDE_PUBLIC_PROGRAM || join('artifacts', version, 'TideTerm'))
const portable = mkdtempSync(join(tmpdir(), 'TideTerm-deployment-release-'))
for (const name of ['TideTerm.exe', 'WebView2Loader.dll'])
  if (existsSync(join(program, name))) copyFileSync(join(program, name), join(portable, name))
process.env.TIDE_EXE = join(portable, 'TideTerm.exe')
await fixtures(1, ([env]) =>
  desktop(
    async function packagedDeployment(p, root) {
      assert.equal((await ipc(p, 'scope_info')).version, version)
      await output(p, '中文回显')
      assert.equal(await p.locator('.brand-version').textContent(), version)
      const remote = remoteFile(env, 'deploy-app/app.tar.gz')
      const input = join(root, 'package.tar.gz')
      writeFileSync(remote, 'previous release')
      writeFileSync(input, 'packaged rollout')
      await login(p, env, 'password', true, false, true, 'Release deployment fixture')
      const targets = await bindings(p)
      await save(
        p,
        template(targets, {
          name: 'Release automation fixture',
          approvePublish: false,
          health: [
            {
              check: { kind: 'port', port: 8080 },
              attempts: 1,
              intervalSeconds: 1,
              timeoutSeconds: 5,
            },
          ],
        }),
      )
      await center(p, '自动化部署')
      await click(p, '使用此版本发起部署')
      await p.getByLabel('发布版本标识').fill('release-fixture')
      await p.getByLabel('本地发布文件路径').fill(input)
      await click(p, '预览自动化部署')
      await p.getByRole('heading', { name: /部署执行预览/ }).waitFor()
      await click(p, '确认并开始部署预检')
      let confirm = await gate(p, 'batchApproval')
      await click(p, '确认继续本批部署')
      // The helper's read queries work in release, but native save dialogs are not bypassed.
      const release = await finished(p, confirm.header.run)
      assert.equal(release.rows[0].phase, 'succeeded')
      assert.equal(release.rows[0].facts.published.sha256, digest('packaged rollout'))
      assert.equal(readFileSync(remote, 'utf8'), 'packaged rollout')
      await click(p, '部署历史')
      await click(p, '查看部署记录')
      await click(p, '发起回滚')
      await p.getByLabel('回滚目标 Release deployment fixture').check()
      await click(p, '预览回滚')
      await p.getByRole('heading', { name: /回滚执行预览/ }).waitFor()
      await click(p, '确认并开始回滚预检')
      confirm = await gate(p, 'rollbackApproval')
      await click(p, '确认继续本批回滚')
      const recovered = await finished(p, confirm.header.run)
      assert.equal(recovered.rows[0].facts.published.sha256, digest('previous release'))
      assert.equal(recovered.header.parent, release.header.run)
      assert.equal(readFileSync(remote, 'utf8'), 'previous release')
      await back(p)
      await click(p, '终端设置')
      await p.getByLabel('界面语言').selectOption('en-US')
      await click(p, '保存设置')
      await click(p, 'Operations center')
      await click(p, 'Automated deployment')
      await p.getByRole('button', { name: 'Deployment templates', exact: true }).waitFor()
      await click(p, 'Deployment history')
      await p.getByRole('button', { name: 'View deployment record', exact: true }).first().waitFor()
      console.log(
        version +
          ' release portable: real deployment, SFTP backup and restore, health, parent history, and English navigation OK',
      )
    },
    {
      args: ['--portable'],
      dataDirectory: join(portable, 'TideTerm-data'),
      graceful: true,
      startupTimeout: 30000,
    },
  ),
)
