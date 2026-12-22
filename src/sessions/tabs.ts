import type { Tab } from './store'
import { displayTabName, tabStatus } from './navigation'
import { uiMessage, uiText } from '../i18n'
export function hasCloseRisk(t: Tab) {
  return !!(
    t.pinned ||
    t.protected ||
    t.transfer ||
    t.forward ||
    t.tunnels?.length ||
    t.pendingTunnels?.length ||
    t.lastResult === '运行中' ||
    t.fileQueue?.rows.some((j) => !['cancelled', 'done', 'failed'].includes(j.status))
  )
}
export function retained(t: Tab) {
  return hasCloseRisk(t) || !!t.fileManager || !['online', 'offline'].includes(t.phase)
}
export type CloseScope = 'other' | 'left' | 'right' | 'all' | 'offline'
export const bulkCloseLabels: Record<CloseScope, string> = {
  other: '关闭其他标签',
  left: '关闭左侧标签',
  right: '关闭右侧标签',
  all: '关闭全部标签',
  offline: '关闭离线标签',
}
export function candidates(
  tabs: Tab[],
  keep: string,
  scope: CloseScope = 'other',
  editorConnection?: string | readonly string[],
) {
  const anchor = tabs.findIndex((t) => t.tabId === keep)
  if (anchor < 0) return []
  return tabs.filter((t, index) => {
    const editing =
      typeof editorConnection === 'string'
        ? t.connectionId === editorConnection
        : editorConnection?.includes(t.connectionId)
    if (retained(t) || editing) return false
    if (scope === 'all') return true
    if (scope === 'offline') return t.phase === 'offline'
    if (scope === 'left') return index < anchor
    if (scope === 'right') return index > anchor
    return index !== anchor
  })
}
export function closePlan(
  tabs: Tab[],
  keep: string,
  scope: CloseScope = 'other',
  editorConnection?: string | readonly string[],
) {
  return candidates(tabs, keep, scope, editorConnection).map((t) => ({
    tabId: t.tabId,
    connectionId: t.connectionId,
    name: t.name,
    phase: t.phase,
  }))
}
export function orderTab(tabs: Tab[], source: string, target: string) {
  const a = tabs.findIndex((t) => t.tabId === source),
    b = tabs.findIndex((t) => t.tabId === target)
  if (a < 0 || b < 0 || a === b || !!tabs[a].pinned !== !!tabs[b].pinned) return false
  tabs.splice(b, 0, ...tabs.splice(a, 1))
  return true
}
export function adjacentTab(tabs: Tab[], source: string, step: -1 | 1) {
  const index = tabs.findIndex((t) => t.tabId === source)
  if (index < 0) return
  const neighbor = tabs[index + step]
  if (neighbor && !!neighbor.pinned === !!tabs[index].pinned) return neighbor
}
export function tabLatency(t: Tab) {
  if (t.dormant || t.phase !== 'online' || t.target.type !== 'ssh') return ''
  if (t.missed) return uiText('心跳超时')
  return t.ping != null && Number.isFinite(t.ping) && t.ping >= 0
    ? Math.round(t.ping) + ' ms'
    : uiText('待检测')
}
export function tabPreviewInfo(t: Tab) {
  return {
    name: displayTabName(t),
    type: uiText(
      t.target.type === 'ssh' ? 'SSH' : t.target.type === 'local' ? '本地终端' : '本地回显',
    ),
    status: tabStatus(t),
    latency: tabLatency(t),
    dimensions: t.cols && t.rows ? t.cols + ' × ' + t.rows : '',
    environment: t.target.type === 'ssh' ? uiText(t.target.profile.meta?.env) : '',
    protected: !!t.protected,
    pinned: !!t.pinned,
    transfer: !!t.transfer,
    unread: !!t.unread,
  }
}
export function requiresCloseGuard(
  t: Tab,
  activeId: string,
  confirmInactive: boolean,
  confirmOrdinary = true,
) {
  return (
    hasCloseRisk(t) ||
    (confirmOrdinary &&
      ((!t.dormant && t.target.type !== 'echo') || (confirmInactive && t.tabId !== activeId)))
  )
}
export function tabTitle(t: Tab) {
  return [
    t.target.type === 'ssh' ? uiText(t.target.profile.meta?.env) : '',
    t.cols && t.rows ? t.cols + ' × ' + t.rows : '',
    uiMessage(t.lastResult),
    t.transfer ? uiText('正在传输') : '',
    t.unread ? uiText('有新输出') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
