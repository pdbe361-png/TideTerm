import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { seed, click, ipc } from './ops.mjs'

await desktop(
  async function dpiDesktopLayout(p) {
    const rows = await seed(p, 5)
    const cdp = await p.context().newCDPSession(p)
    const visibleRect = async (locator) => {
      const bounds = await locator.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return {
          x: rect.x,
          y: rect.y,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
          viewportWidth: innerWidth,
          viewportHeight: innerHeight,
        }
      })
      assert.ok(bounds.width > 0 && bounds.height > 0, JSON.stringify(bounds))
      assert.ok(
        bounds.x >= -1 &&
          bounds.y >= -1 &&
          bounds.right <= bounds.viewportWidth + 1 &&
          bounds.bottom <= bounds.viewportHeight + 1,
        JSON.stringify(bounds),
      )
      return bounds
    }
    const metrics = async (width, height, deviceScaleFactor) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor,
        mobile: false,
      })
      await p.waitForFunction(
        ({ width, height, deviceScaleFactor }) =>
          innerWidth === width &&
          innerHeight === height &&
          Math.abs(devicePixelRatio - deviceScaleFactor) < 0.01,
        { width, height, deviceScaleFactor },
      )
      await p.waitForTimeout(200)
      await visibleRect(p.locator('.shell'))
      await visibleRect(p.locator('.terminal-host:visible'))
    }
    const zoom = async (value) => {
      await click(p, '终端设置')
      await click(p, '终端增强')
      await p.getByLabel('界面缩放').selectOption(String(value))
      await click(p, '保存设置')
      await p.waitForFunction(
        (value) => Number(getComputedStyle(document.querySelector('.shell')).zoom) === value / 100,
        value,
      )
    }
    const checkCenterSize = async (capture = false) => {
      await click(p, '运维中心')
      const center = p.locator('.ops-center')
      await center.waitFor()
      const original = await visibleRect(center)
      if (capture) await p.screenshot({ path: 'test-results/phase114-ops-project.png' })
      for (const name of [
        '综合监控',
        '批量操作',
        '配置与版本',
        '日志分析',
        'AI 辅助',
        '配置备份',
        '插件管理',
        '项目管理',
      ]) {
        await center.getByRole('button', { name, exact: true }).click()
        await center.locator('.op-detail > header h2').filter({ hasText: name }).waitFor()
        const current = await visibleRect(center)
        for (const key of ['x', 'y', 'width', 'height'])
          assert.ok(Math.abs(current[key] - original[key]) < 1, `${name} ${key} changed`)
        if (capture && name === '综合监控')
          await p.screenshot({ path: 'test-results/phase114-ops-monitor.png' })
      }
      await click(p, '关闭运维中心')
    }
    try {
      await metrics(1220, 780, 1)
      const wide = await p.locator('.terminal-host:visible').boundingBox()
      await checkCenterSize(true)
      await metrics(820, 530, 1.25)
      const compact = await p.locator('.terminal-host:visible').boundingBox()
      assert.ok(compact.width < wide.width)
      await zoom(125)
      await metrics(900, 600, 1.5)
      await checkCenterSize()
      await click(p, '终端设置')
      await visibleRect(p.locator('.preferences'))
      await click(p, '桌面功能')
      await p.getByLabel('启用系统托盘').waitFor()
      await visibleRect(p.getByRole('button', { name: '保存设置' }))
      await click(p, '取消')
      await zoom(150)
      await metrics(820, 530, 2)
      await click(p, '终端设置')
      await visibleRect(p.locator('.preferences'))
      await click(p, '终端外观')
      const range = p.getByLabel('背景不透明度')
      await range.press('Home')
      assert.equal(await range.inputValue(), '30')
      await range.press('End')
      assert.equal(await range.inputValue(), '100')
      await click(p, '取消')

      await click(p, '会话管理')
      const library = p.locator('.library')
      await visibleRect(library)
      const row = (index) =>
        library.locator('[data-library-profile="' + rows[index].id + '"] strong')
      await row(0).click()
      await row(1).click({ modifiers: ['Control'] })
      await row(1).click({ button: 'right' })
      const menu = library.getByRole('menu', { name: '会话右键菜单' })
      await menu.waitFor()
      await visibleRect(menu)
      await menu.getByRole('menuitem', { name: '批量收藏' }).waitFor()
      await p.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      assert.equal(await library.locator('.line.selected').count(), 2)
      await click(p, '关闭会话管理')
      await p.locator('.tab-label').first().click({ button: 'right' })
      const tabMenu = p.getByRole('menu', { name: '标签右键菜单' })
      await visibleRect(tabMenu)
      await p.keyboard.press('Escape')
      await p.locator('.terminal-host:visible .xterm-screen').click()
      await p.keyboard.insertText('dpi-input')
      await output(p, 'dpi-input')
      await zoom(100)
      await metrics(1220, 780, 1)
      await p.locator('.terminal-host:visible .xterm-screen').click()
      await p.keyboard.insertText('-restored')
      await output(p, 'dpi-input-restored')
      await tasks(p, 1)
      assert.equal((await ipc(p, 'profiles')).length, 5)
      console.log(
        'T175/T215 WebView2 device scales 100/125/150/200%, narrow viewport, interface zoom 125/150%, consistent operations center, settings, Library/context menus and terminal input OK',
      )
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
      await cdp.detach()
    }
  },
  { graceful: true },
)
