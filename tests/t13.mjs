import { desktop, output } from './desktop.mjs'
import assert from 'node:assert/strict'
let directory
await desktop(
  async function snippets(page, root) {
    directory = root
    await output(page, '中文回显')
    await page.getByLabel('命令栏', { exact: true }).click()
    await page.getByLabel('快捷命令', { exact: true }).click()
    await page.getByText('新建命令').click()
    await page.getByPlaceholder('例如 查看当前目录').fill('目录')
    await page.getByLabel('命令内容').fill('pwd')
    await page.getByText('保存命令').click()
    await page.getByTitle('修改快捷命令').click()
    await page.getByLabel('命令内容').fill('pwd -P')
    await page.getByText('保存命令').click()
    await page.getByTitle('修改快捷命令').waitFor()
  },
  { graceful: true },
)
await desktop(
  async function reopenLibrary(page) {
    await output(page, '中文回显')
    await page.getByLabel('命令栏', { exact: true }).click()
    await page.getByLabel('快捷命令', { exact: true }).click()
    await page.getByPlaceholder('搜索快捷命令').fill('目录')
    await page.getByText('pwd -P', { exact: true }).click()
    assert.equal(await page.getByLabel('命令输入').inputValue(), 'pwd -P')
    assert.ok(!(await page.locator('.xterm-rows').innerText()).includes('pwd -P'))
    await page.getByLabel('快捷命令', { exact: true }).click()
    await page.getByTitle('删除快捷命令').click()
    await page.getByText('确认删除').click()
    await page.getByText('暂无匹配的快捷命令').waitFor()
    console.log('T13 OK: create, edit, restart, filter, insert without execution, delete')
  },
  { directory, graceful: true },
)
