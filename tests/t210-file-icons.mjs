import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'

const examples = {
  'create-table.js': 'javascript',
  'ecosystem.config.js': 'javascript',
  'instrumentation.ts': 'typescript',
  'medusa-config.ts': 'typescript',
  'package-lock.json': 'lock',
  'package.json': 'json',
  'README.md': 'markdown',
  'tsconfig.json': 'json',
  'yarn.lock': 'lock',
  core: 'binary',
  'image.PNG': 'image',
  'archive.tar.gz': 'archive',
  'sample.sh': 'shell',
  'database.sqlite': 'database',
  'sample.pdf': 'pdf',
  'unknown.ext': 'file',
  'folder.js': 'folder',
}
function populate(directory) {
  for (const [name, kind] of Object.entries(examples)) {
    if (kind === 'folder') mkdirSync(join(directory, name))
    else
      writeFileSync(
        join(directory, name),
        name.endsWith('.js') ? 'const fixture = true;\n' : 'fixture',
      )
  }
}
const local = mkdtempSync(join(tmpdir(), 'TideTerm-icons-210-'))
populate(local)
await fixture(async (env) => {
  populate(join(env.root, 'remote'))
  await desktop(async function fileTypeIcons(p) {
    await output(p, '中文回显')
    await login(p, env, 'password', true, false, false, 'File icons fixture')
    await click(p, '远程文件')
    const remote = p.locator('.directory:not(.local):visible')
    const entry = (side, name) => side.getByRole('button', { name, exact: true })
    for (const [name, kind] of Object.entries(examples)) {
      await entry(remote, name).waitFor()
      assert.equal(
        await entry(remote, name).locator('[data-file-kind]').getAttribute('data-file-kind'),
        kind,
      )
    }
    assert.equal(await entry(remote, 'create-table.js').locator('.kind-badge').textContent(), 'JS')
    assert.equal(
      await entry(remote, 'instrumentation.ts').locator('.kind-badge').textContent(),
      'TS',
    )
    await p.screenshot({ path: 'test-results/phase113-file-icons.png' })
    await remote.getByRole('button', { name: '编辑 create-table.js', exact: true }).click()
    await p.getByRole('heading', { name: '远程编辑', exact: true }).waitFor()
    assert.equal(await p.getByLabel('远程文本').inputValue(), 'const fixture = true;\n')
    await click(p, '关闭')
    await p.locator('.text-editor').waitFor({ state: 'hidden' })
    await click(p, '双栏文件管理')
    const path = p.getByLabel('本地目录', { exact: true })
    await path.fill(local)
    await path.press('Enter')
    const left = p.locator('.directory.local:visible')
    for (const [name, kind] of Object.entries(examples)) {
      await entry(left, name).waitFor()
      assert.equal(
        await entry(left, name).locator('[data-file-kind]').getAttribute('data-file-kind'),
        kind,
      )
    }
    console.log(
      'T210 local and remote file icons, names, language badges, directory priority and built-in edit behavior OK',
    )
  })
})
