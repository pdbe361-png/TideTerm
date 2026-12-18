import { login, fixture } from './fixture.mjs'
import { desktop } from './desktop.mjs'
import { click } from './ops.mjs'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
export const pathTo = async (p, side, path) => {
  const box = p.getByLabel(side + '目录', { exact: true })
  await box.fill(path)
  await box.press('Enter')
  await p.waitForFunction(
    (label) => !document.querySelector('input[aria-label="' + label + '目录"]').disabled,
    side,
  )
}
export async function filesTest(test) {
  await fixture((env) =>
    desktop(async function fileManager(p) {
      const local = join(env.root, '临时文件')
      mkdirSync(local)
      const remote = join(env.root, 'remote')
      const start = async () => {
        await login(p, env, 'password', true, false, true, '传输测试')
        await click(p, '远程文件')
        await p.getByRole('button', { name: '资料', exact: true }).waitFor()
        await click(p, '双栏文件管理')
        await pathTo(p, '本地', local)
      }
      await test({ p, local, remote, env, start, press: (name) => click(p, name) })
    }),
  )
}
