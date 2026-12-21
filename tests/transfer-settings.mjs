import { click, eventually, ipc } from './ops.mjs'

const names = {
  perSession: '每会话并发',
  window: '窗口总并发',
  taskRate: '单任务限速',
  totalRate: '总量限速',
  uploadRate: '上传限速',
  downloadRate: '下载限速',
  adaptive: '根据传输反馈自动调整并发',
  autoResume: '重连后自动恢复中断队列',
}

export async function configureTransfers(p, changes, opened = false) {
  if (!opened) await click(p, '传输中心')
  const center = p.getByRole('dialog', { name: '传输中心' })
  for (const [key, value] of Object.entries(changes)) {
    const input = center.getByLabel(names[key], { exact: true })
    if (typeof value === 'boolean') await input.setChecked(value)
    else await input.fill(String(value))
  }
  await click(p, '应用限速')
  await center.getByText('传输设置已保存', { exact: true }).waitFor()
  await eventually(async () => {
    const config = await ipc(p, 'transfer_preferences')
    return Object.entries(changes).every(([key, value]) => config[key] === value)
  }, 'persisted transfer settings')
  if (!opened) await click(p, '关闭传输中心')
}

export async function uploadBatch(p, files) {
  for (const name of files) await p.getByLabel('选择本地 ' + name, { exact: true }).check()
  await click(p, '上传所选')
  await p.getByRole('button', { name: '确认加入队列' }).waitFor()
  await click(p, '确认加入队列')
}
