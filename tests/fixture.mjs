import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { output } from './desktop.mjs'
export async function fixture(test) {
  const s = spawn('python', ['-u', 'tests/fixture.py'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const it = createInterface({ input: s.stdout })[Symbol.asyncIterator]()
  const read = async () => JSON.parse((await it.next()).value)
  try {
    const env = await read()
    await test({
      ...env,
      cmd: async (cmd) => {
        s.stdin.write(cmd + '\n')
        return read()
      },
    })
  } finally {
    if (s.exitCode === null) {
      s.stdin.end('stop\n')
      await once(s, 'exit')
    }
  }
}
export async function login(
  page,
  env,
  auth = 'password',
  first = false,
  changed = false,
  save = false,
  name = '',
  remember = false,
  group = '',
  environment = '',
) {
  await page.getByRole('button', { name: '新建 SSH 连接' }).click()
  if (name) await page.getByPlaceholder('默认使用主机地址').fill(name)
  if (group) await page.getByPlaceholder('未分组', { exact: true }).fill(group)
  if (environment) {
    await page.locator('.extra-fields summary').click()
    await page.getByLabel('所属环境').selectOption({ label: environment })
  }
  await page.getByPlaceholder('IP 或域名').fill('127.0.0.1')
  await page.locator('input[type=number]').fill(String(env.port))
  await page.getByPlaceholder('登录用户').fill('test')
  await page.getByLabel('认证方式').selectOption(auth)
  if (save) await page.getByText('保存会话', { exact: true }).click()
  if (save && remember)
    await page.getByLabel(auth === 'key' ? '在系统凭据库记住口令' : '在系统凭据库记住密码').check()
  if (auth === 'key') await page.getByPlaceholder('选择本机密钥文件').fill(env.key)
  await page.getByRole('button', { name: '连接', exact: true }).click()
  if (changed) {
    await page
      .locator('.tools')
      .getByText(/主机指纹已变化/)
      .waitFor()
    return
  }
  if (first) await page.getByText('信任并保存', { exact: true }).click()
  if (auth !== 'key') await page.locator('form input[type=password]').fill(env.password)
  await page.getByText('登录', { exact: true }).click()
  await output(page, 'TEST ' + auth + ' READY')
}
