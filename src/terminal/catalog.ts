import { historyOptions } from './learned'
import { commandLine, ownershipPosition } from './commandLine'
import { permitted } from './privacy'
import { uiMessage, uiText } from '../i18n'
export type Entry = {
  text: string
  help: string
  source: string
  count?: number
  last?: number
  star?: boolean
  category?: string
}

export function displayHintHelp(entry: Entry) {
  const help = entry.help || entry.category || ''
  if (entry.source === '快捷') return help
  if (entry.source === '历史') {
    if (help.startsWith('来自 ')) return uiText('来自 ') + help.slice(3)
    return ['本标签记录', '本次连接'].includes(help) ? uiText(help) : help
  }
  if (entry.source === '历史参数') {
    for (const label of ['选项', '参数']) {
      const suffix = ' · 常用' + label
      if (help.endsWith(suffix)) return help.slice(0, -suffix.length) + uiText(suffix)
    }
  }
  return uiMessage(help)
}
const rows = [
  ['pwd', '查看当前目录'],
  ['ls -la', '显示全部文件及权限'],
  ['ls -lh', '按易读大小列出文件'],
  ['cd ..', '返回上级目录'],
  ['df -h', '查看磁盘空间使用情况'],
  ['du -sh .', '当前目录大小'],
  ['du -sh *', '查看各文件与子目录大小'],
  ['free -h', '内存和 Swap 使用情况'],
  ['ss -lntp', '查看监听端口与进程'],
  ['ip addr', '查看网络地址'],
  ['ip route', '查看路由'],
  ['uptime', '运行时间与平均负载'],
  ['whoami', '当前登录身份'],
  ['date', '系统时间'],
  ['uname -a', '查看系统内核'],
  ['ps aux', '查看进程'],
  ['top', '实时进程负载'],
  ['tail -f ', '持续查看文件新增内容'],
  ['tail -n 100 ', '显示最后 100 行'],
  ['less ', '分页阅读文件'],
  ['grep -n ', '按行搜索文本'],
  ['journalctl -f', '实时查看系统日志'],
  ['journalctl -u ', '按服务查看日志'],
  ['journalctl -xe', '近期系统事件及说明'],
  ['systemctl status ', '查看服务运行状态'],
  ['systemctl list-units --type=service', '列出系统服务'],
  ['systemctl --failed', '列出失败的单元'],
  ['docker ps -a', '列出全部容器'],
  ['docker logs -f ', '持续查看容器日志'],
  ['docker compose ps', '查看 Compose 服务'],
  ['docker compose logs -f', '跟踪 Compose 日志'],
  ['docker images', '列出本地镜像'],
  ['docker stats', '实时查看容器资源占用'],
  ['docker inspect ', '查看容器或镜像详情'],
  ['docker version', 'Docker 版本'],
  ['nginx -t', '检查 Nginx 配置'],
  ['nginx -v', '查看 Nginx 版本'],
  ['tail -f /var/log/nginx/access.log', '跟踪 Nginx 访问日志'],
  ['mysql --version', 'MySQL 客户端版本'],
  ['mysqladmin status', '查看 MySQL 状态'],
  ['redis-cli ping', '检查 Redis 响应'],
  ['python3 --version', 'Python 版本'],
  ['python3 -m pip list', 'Python 依赖'],
  ['python3 -m pip show ', '查看 Python 包详情'],
  ['java -version', 'Java 版本'],
  ['jps -l', '查看 Java 进程'],
  ['node -v', 'Node.js 版本'],
  ['npm ls --depth=0', '列出项目直接依赖'],
  ['git status', '查看工作区改动'],
  ['git log --oneline -10', '最近十次提交'],
  ['git diff', '查看改动详情'],
  ['git branch', '查看本地分支'],
  ['Get-Location', 'PowerShell 当前目录'],
  ['Get-ChildItem', 'PowerShell 列出目录'],
  ['Get-Date', 'PowerShell 时间'],
  ['dir', '列出目录'],
  ['echo ', '输出文本'],
  ['ls -ltr', '按修改时间从早到晚列出文件'],
  ['cd /var/log/', '进入系统日志目录'],
  ['cd /etc/', '进入系统配置目录'],
  ['cd /opt/', '进入附加软件目录'],
  ['cd ~', '返回用户主目录'],
  ['cd -', '返回上次所在目录'],
  ['cat ', '查看文件内容'],
  ['cat /etc/os-release', '查看 Linux 发行版'],
  ['cat /proc/loadavg', '查看系统平均负载'],
  ['head -n 50 ', '查看开头 50 行'],
  ['tail -n 200 -f ', '查看最后 200 行并跟踪'],
  ['find . -type f -name ', '按文件名查找普通文件'],
  ['find . -type d', '查找子目录'],
  ['find . -mtime -1', '查找近一天修改的文件'],
  ['grep -rn ', '递归搜索并显示行号'],
  ['grep -i ', '忽略大小写搜索'],
  ['rg -n ', '用 ripgrep 搜索并标注行号'],
  ['wc -l ', '统计行数'],
  ['sort -n ', '按数值排序'],
  ['uniq -c', '统计相邻重复行'],
  ['diff -u ', '比较文件差异'],
  ['file ', '识别文件类型'],
  ['stat ', '查看时间和权限等元数据'],
  ['chmod ', '修改文件或目录权限'],
  ['chmod 644 ', '属主读写，组及其他用户只读'],
  ['chmod 755 ', '属主读写执行，组及其他用户读执行'],
  ['chmod u+x ', '给属主添加执行权限'],
  ['chmod -R ', '递归修改目录及其内容的权限'],
  ['chown ', '修改文件或目录的所有者'],
  ['chgrp ', '修改文件或目录的所属组'],
  ['rsync -av ', '归档模式同步文件并显示详情'],
  ['rsync -av --dry-run ', '预览同步操作'],
  ['tar -czf ', '创建 gzip 压缩归档'],
  ['tar -xzf ', '解压 gzip 归档'],
  ['readlink -f ', '解析符号链接的真实路径'],
  ['sha256sum ', '计算文件 SHA256 摘要'],
  ['tar -tf ', '查看归档文件列表'],
  ['unzip -l ', '查看 ZIP 内容'],
  ['df -i', '查看 inode 使用率'],
  ['du -h --max-depth=1', '统计一级子目录大小'],
  ['lsblk -f', '查看磁盘和文件系统'],
  ['findmnt', '查看挂载关系'],
  ['lscpu', '查看 CPU 型号和核心数'],
  ['vmstat 1 5', '每秒采集一次，共五次'],
  ['iostat -xz 1 3', '采集磁盘 I/O 指标'],
  ['ps -ef', '查看完整进程列表'],
  ['ps -eo pid,comm,%cpu,%mem --sort=-%cpu', '按 CPU 占用排列进程'],
  ['pgrep -af ', '按名称匹配进程及参数'],
  ['lsof -i ', '查询网络连接的进程'],
  ['htop', '交互查看系统负载'],
  ['hostname -I', '列出本机网络地址'],
  ['hostnamectl', '主机和系统信息'],
  ['timedatectl', '时间、时区与时钟同步'],
  ['id', '当前用户和用户组'],
  ['who', '当前登录列表'],
  ['last -n 10', '最近十次登录'],
  ['which ', '查找程序路径'],
  ['command -v ', '定位 Shell 命令'],
  ['type -a ', '查看命令所有定义'],
  ['ip -br addr', '简要查看网络地址'],
  ['ip link show', '查看网络接口状态'],
  ['ss -s', '连接数量概览'],
  ['ss -lnup', '查看 UDP 监听端口'],
  ['ping -c 4 ', '发送四次连通性探测'],
  ['curl -I ', '仅请求 HTTP 响应头'],
  ['curl -fsSL ', '跟随重定向并显示失败信息'],
  ['dig +short ', '查询 DNS 简要结果'],
  ['getent hosts ', '使用系统解析器查询主机'],
  ['systemctl is-active ', '检查服务是否活动'],
  ['systemctl is-enabled ', '查看开机启动状态'],
  ['systemctl list-timers', '列出定时任务'],
  ['systemctl show ', '查看单元属性'],
  ['systemctl cat ', '查看单元配置'],
  ['journalctl -b', '本次开机日志'],
  ['journalctl -k', '查看内核日志'],
  ['journalctl --since today', '查看今天的日志'],
  ['journalctl -n 100 --no-pager', '直接显示最近 100 条日志'],
  ['dmesg -T', '按可读时间查看内核消息'],
  ['docker logs --tail 200 ', '查看容器最近 200 条日志'],
  ['docker ps', '查看运行中的容器'],
  ['docker info', 'Docker 引擎概况'],
  ['docker compose ls', '列出 Compose 项目'],
  ['docker compose config --services', '列出 Compose 服务名'],
  ['docker compose top', '查看服务进程'],
  ['docker container ls -a', '列出全部容器'],
  ['docker network ls', '列出容器网络'],
  ['docker volume ls', '列出数据卷'],
  ['docker system df', '查看 Docker 磁盘占用'],
  ['docker top ', '查看容器进程'],
  ['docker exec -it ', '进入指定容器执行命令'],
  ['podman ps -a', '列出 Podman 容器'],
  ['podman logs -f ', '跟踪 Podman 日志'],
  ['kubectl get pods', '查看工作负载实例'],
  ['kubectl get nodes', '查看集群节点'],
  ['kubectl get svc', '列出集群服务'],
  ['kubectl get deployments', '列出部署'],
  ['kubectl get events', '查看集群事件'],
  ['kubectl get namespaces', '查看命名空间'],
  ['kubectl logs -f ', '跟踪 Pod 日志'],
  ['kubectl describe pod ', '查看 Pod 详情和事件'],
  ['kubectl config current-context', '当前集群上下文'],
  ['kubectl top pods', '查看 Pod 资源使用量'],
  ['kubectl rollout status ', '查看发布进度'],
  ['helm list', '列出 Helm 发布'],
  ['git status -sb', '简看分支与改动'],
  ['git diff --stat', '查看文件改动统计'],
  ['git diff --cached', '查看暂存区改动'],
  ['git branch -a', '列出本地和远程分支'],
  ['git log --graph --oneline', '显示提交关系图'],
  ['git show --stat', '查看提交摘要'],
  ['git tag --list', '列出标签'],
  ['git rev-parse --short HEAD', '当前提交短编号'],
  ['git stash list', '列出暂存工作'],
  ['git worktree list', '查看工作树'],
  ['npm run ', '选择项目脚本'],
  ['npm -v', '查看 npm 版本'],
  ['python3 -m pip check', '检查依赖兼容性'],
  ['go version', '查看 Go 版本'],
  ['java -XshowSettings:vm -version', '查看 JVM 设置'],
  ['tmux ls', '查看终端复用会话'],
  ['tmux attach -t ', '连接指定 tmux 会话'],
  ['tmux new-session -s ', '创建命名 tmux 会话'],
  ['screen -ls', '查看 Screen 会话'],
  ['screen -r ', '恢复指定 Screen 会话'],
  ['crontab -l', '查看当前用户的计划任务'],
]
const parameters: Record<string, string[][]> = {
  'docker compose logs': [
    ['-f ', '持续跟踪服务日志'],
    ['--tail 100 ', '最近 100 行'],
    ['--timestamps ', '添加时间戳'],
    ['--since 1h ', '最近一小时'],
  ],
  'docker exec': [
    ['-it ', '交互式终端'],
    ['--user ', '容器用户'],
    ['--workdir ', '工作目录'],
  ],
  'docker stats': [
    ['--no-stream', '一次性输出'],
    ['--all', '包括已停止容器'],
  ],
  'git log': [
    ['--oneline ', '每次提交一行'],
    ['--graph ', '绘制分支关系'],
    ['--stat ', '文件修改统计'],
    ['--since ', '限定起始时间'],
    ['-n 10 ', '最近十条'],
  ],
  'git diff': [
    ['--stat', '文件修改统计'],
    ['--cached', '查看暂存区'],
    ['--name-only', '只列出文件名'],
  ],
  'git status': [
    ['-sb', '简洁显示分支与改动'],
    ['--short', '简要输出'],
  ],
  'kubectl get pods': [
    ['-A', '所有命名空间'],
    ['-n ', '指定命名空间'],
    ['-o wide', '显示节点和地址'],
    ['--watch', '跟踪状态变化'],
    ['--show-labels', '显示标签'],
  ],
  'kubectl logs': [
    ['-f ', '跟踪日志'],
    ['-n ', '指定命名空间'],
    ['--tail 100 ', '最后 100 行'],
    ['--previous ', '上次容器实例'],
    ['-c ', '指定容器'],
  ],
  'kubectl describe pod': [
    ['-n ', '指定命名空间'],
    ['--show-events', '包括事件'],
  ],
  'podman logs': [
    ['-f ', '跟踪日志'],
    ['--tail 100 ', '最近 100 行'],
  ],
  find: [
    ['-name ', '文件名模式'],
    ['-type f ', '普通文件'],
    ['-type d ', '仅目录'],
    ['-mtime -1 ', '一天内改动'],
  ],
  curl: [
    ['-I ', '只查看响应头'],
    ['--connect-timeout 5 ', '连接超时五秒'],
    ['--max-time 30 ', '总超时三十秒'],
    ['-L ', '跟随重定向'],
  ],
  df: [
    ['-h', '可读容量'],
    ['-i', 'inode 使用率'],
    ['-T', '文件系统类型'],
  ],
  du: [
    ['-sh ', '汇总大小'],
    ['--max-depth=1 ', '只展开一级目录'],
  ],
  'docker logs': [
    ['-f ', '持续显示日志'],
    ['--follow ', '跟踪日志输出'],
    ['--tail 200 ', '显示最后 200 行'],
    ['--since 1h ', '最近一小时'],
    ['--until ', '截止时间'],
    ['--timestamps ', '显示时间戳'],
  ],
  'docker ps': [
    ['-a', '显示所有容器'],
    ['--filter ', '筛选容器'],
    ['--format ', '指定输出格式'],
  ],
  journalctl: [
    ['-f', '跟踪日志'],
    ['-u ', '指定服务'],
    ['--unit ', '指定服务'],
    ['-b', '本次开机日志'],
    ['-k', '查看内核日志'],
    ['-xe', '近期系统事件及说明'],
    ['--since today', '当日日志'],
    ['-n 100', '最后 100 行'],
    ['--no-pager', '直接打印'],
    ['--until ', '截止时间'],
    ['--priority ', '按优先级过滤'],
    ['-p ', '按优先级过滤'],
    ['-o ', '指定输出格式'],
    ['--output ', '指定输出格式'],
  ],
  ls: [
    ['-la', '包括隐藏文件及权限'],
    ['-lh', '按易读大小显示'],
    ['-lt', '按修改时间排序'],
  ],
  chmod: [
    ['-R ', '递归修改目录及其内容的权限'],
    ['--recursive ', '递归修改目录及其内容的权限'],
    ['-v ', '显示每个处理项目的详情'],
    ['-c ', '仅显示权限发生变化的项目'],
    ['--preserve-root ', '递归时保护根目录'],
    ['--help', '显示 chmod 用法'],
  ],
  chown: [
    ['-R ', '递归修改目录及其内容的所有者'],
    ['--recursive ', '递归修改目录及其内容的所有者'],
    ['-h ', '修改符号链接本身'],
    ['-v ', '显示每个处理项目的详情'],
    ['-c ', '仅显示发生变化的项目'],
    ['--from ', '仅修改匹配原所有者的项目'],
    ['--reference ', '沿用参考文件的所有者'],
    ['--preserve-root ', '递归时保护根目录'],
  ],
  chgrp: [
    ['-R ', '递归修改目录及其内容的所属组'],
    ['--recursive ', '递归修改目录及其内容的所属组'],
    ['-h ', '修改符号链接本身'],
    ['-v ', '显示每个处理项目的详情'],
    ['-c ', '仅显示发生变化的项目'],
    ['--reference ', '沿用参考文件的所属组'],
    ['--preserve-root ', '递归时保护根目录'],
  ],
  rsync: [
    ['-a ', '归档模式，保留常用属性'],
    ['-av ', '归档模式同步文件并显示详情'],
    ['-v ', '显示详细信息'],
    ['-z ', '压缩传输数据'],
    ['-P ', '保留部分文件并显示进度'],
    ['--progress ', '显示传输进度'],
    ['--dry-run ', '预览同步操作'],
    ['-n ', '预览同步操作'],
    ['--exclude ', '排除匹配的文件'],
    ['--include ', '包含匹配的文件'],
    ['--bwlimit ', '限制传输速率'],
    ['-e ', '指定远程 Shell'],
  ],
  tar: [
    ['-czf ', '创建 gzip 压缩归档'],
    ['-xzf ', '解压 gzip 归档'],
    ['-tf ', '查看归档文件列表'],
    ['-cf ', '创建未压缩归档'],
    ['-xf ', '解开归档文件'],
    ['-C ', '切换归档操作目录'],
    ['-f ', '指定归档文件'],
    ['--file ', '指定归档文件'],
    ['--exclude ', '排除匹配的文件'],
    ['-v ', '显示详细信息'],
  ],
  'tmux attach': [
    ['-t ', '指定目标 tmux 会话'],
    ['-d ', '分离其他客户端'],
  ],
  'tmux new-session': [
    ['-s ', '指定新 tmux 会话名称'],
    ['-c ', '指定初始工作目录'],
    ['-d ', '在后台创建会话'],
  ],
  screen: [
    ['-ls', '查看 Screen 会话'],
    ['-r ', '恢复指定 Screen 会话'],
    ['-S ', '指定 Screen 会话名称'],
    ['-x ', '连接已有 Screen 会话'],
  ],
  tail: [
    ['-f ', '持续跟踪'],
    ['-n 100 ', '最后 100 行'],
  ],
  'systemctl status': [
    ['--no-pager ', '禁用分页'],
    ['--full ', '显示完整信息'],
  ],
  grep: [
    ['-n ', '显示行号'],
    ['-i ', '忽略大小写'],
    ['-F ', '按字面量搜索'],
  ],
}
export const catalog: Entry[] = rows.map(([text, help]) => ({ text, help, source: '内置' }))
const optionValues: Record<string, string[][]> = {
  '--tail': [
    ['100 ', '最近 100 行'],
    ['200 ', '最近 200 行'],
    ['50 ', '最近 50 行'],
  ],
  '--since': [
    ['1h ', '最近一小时'],
    ['30m ', '最近 30 分钟'],
    ['24h ', '最近一天'],
  ],
  'journalctl --since': [
    ['today ', '今天'],
    ['yesterday ', '昨天'],
  ],
  'journalctl -n': [
    ['100 ', '最近 100 条'],
    ['50 ', '最近 50 条'],
  ],
  'journalctl --priority': [
    ['err ', '错误及更高级别'],
    ['warning ', '警告及更高级别'],
    ['info ', '信息及更高级别'],
    ['debug ', '包含调试日志'],
  ],
  'journalctl -o': [
    ['short-iso ', 'ISO 时间格式'],
    ['json ', 'JSON 日志'],
    ['json-pretty ', '缩进 JSON 日志'],
    ['cat ', '仅输出消息内容'],
  ],
  'tail -n': [
    ['100 ', '末尾 100 行'],
    ['50 ', '末尾 50 行'],
  ],
  'kubectl get pods -o': [
    ['wide', '显示节点和地址'],
    ['yaml', '使用 YAML 格式'],
    ['json', '使用 JSON 格式'],
  ],
  'find -type': [
    ['f ', '普通文件'],
    ['d ', '目录'],
    ['l ', '符号链接'],
  ],
}
const parameterBases = Object.keys(parameters).sort((a, b) => b.length - a.length)
function baseFor(words: string[], bases: string[]) {
  return bases.find((base) => base.split(' ').every((word, i) => words[i] === word))
}
export function optionsFor(input: string): Entry[] {
  const line = commandLine(input)
  if (!line) return []
  const { done, fragment, prefix } = line
  const base = baseFor(done, parameterBases)
  if (!base || done.includes('--')) return []
  if ((base === 'chown' || base === 'chgrp') && ownershipPosition(done) !== 'identity') return []
  if (base === 'chmod') {
    const args = done.slice(1)
    // Once a mode is complete, the remaining operands are file paths.
    if (args.some((arg) => !arg.startsWith('-'))) return []
    const flags = parameters.chmod.filter(([flag]) => {
      const name = flag.trim()
      return (
        !args.includes(name) &&
        !(
          ['-R', '--recursive'].includes(name) &&
          args.some((arg) => ['-R', '--recursive'].includes(arg))
        )
      )
    })
    const modes = [
      ['755 ', '属主读写执行，组及其他用户读执行'],
      ['644 ', '属主读写，组及其他用户只读'],
      ['600 ', '仅属主读写'],
      ['700 ', '仅属主读写执行'],
      ['u+x ', '给属主添加执行权限'],
      ['640 ', '属主读写，同组只读'],
      ['664 ', '属主和组读写，其他用户只读'],
      ['775 ', '属主和组读写执行，其他用户读执行'],
      ['a+X ', '为目录及已有执行权限的文件添加执行权限'],
      ['o-rwx ', '移除其他用户的读写执行权限'],
    ]
    const choices = fragment.startsWith('-')
      ? flags
      : [...modes.slice(0, 4), ...flags.slice(0, 1), ...modes.slice(4)]
    return choices
      .filter(([value]) => value.startsWith(fragment))
      .map(([value, help]) => ({ text: prefix + value, help, source: '参数' }))
  }
  const last = done.at(-1)!
  const values =
    optionValues[base + ' ' + last] ??
    (base === 'journalctl' && last === '-p' ? optionValues['journalctl --priority'] : undefined) ??
    (base === 'journalctl' && last === '--output' ? optionValues['journalctl -o'] : undefined) ??
    (parameters[base].some(([s]) => s.startsWith(last + ' ')) ? optionValues[last] : undefined)
  if (values)
    return values
      .filter(([v]) => v.startsWith(fragment))
      .map(([v, help]) => ({ text: prefix + v, help, source: '参数' }))
  if (
    ['--format', '--filter', '--until', '--user', '--workdir', '--priority', '-u'].includes(last) ||
    (last === '-n' && base.startsWith('kubectl')) ||
    (extendedBases.has(base) && !!argumentType(base, last)) ||
    (base === 'journalctl' && last === '--unit')
  )
    return []
  return parameters[base]
    .filter(([s]) => s.startsWith(fragment) && !done.includes(s.split(' ')[0]))
    .map(([s, help]) => ({ text: prefix + s, help, source: '参数' }))
}
export type ParameterHelp = { label: string; detail: string }
const argumentTypes: Record<string, [string, string]> = {
  '--tail': ['行数', '限制输出末尾的行数'],
  '--since': ['起始时间', '只显示指定时间之后的记录'],
  '--until': ['截止时间', '只显示指定时间之前的记录'],
  '--user': ['用户', '用指定用户身份运行容器内命令'],
  '--workdir': ['目录', '设置容器内命令的工作目录'],
  '--format': ['模板', '用指定格式显示结果'],
  '--filter': ['条件', '按指定条件过滤对象'],
  '--priority': ['级别', '按日志优先级过滤'],
  '--connect-timeout': ['秒数', '限制建立连接的等待时间'],
  '--max-time': ['秒数', '限制操作总时长'],
  '-u': ['服务', '限制到指定服务的日志'],
  '-n': ['行数', '限制返回的记录行数'],
  'kubectl get pods -n': ['命名空间', '在指定的 Kubernetes 命名空间内查询'],
  'kubectl logs -n': ['命名空间', '在指定的 Kubernetes 命名空间内查询'],
  'kubectl describe pod -n': ['命名空间', '在指定的 Kubernetes 命名空间内查询'],
  '-c': ['容器', '指定 Pod 中的容器'],
  '-o': ['格式', '指定结果的输出格式'],
  '-name': ['模式', '匹配文件名称'],
  '-type': ['类型', '匹配文件类型'],
  '-mtime': ['天数', '按文件修改时间筛选'],
  'journalctl --unit': ['服务', '限制到指定服务的日志'],
  'journalctl -p': ['级别', '按日志优先级过滤'],
  'journalctl --output': ['格式', '指定结果的输出格式'],
  'chown --from': ['原用户或组', '仅修改匹配原所有者的项目'],
  'chown --reference': ['参考文件', '沿用参考文件的所有者'],
  'chgrp --reference': ['参考文件', '沿用参考文件的所属组'],
  'rsync --exclude': ['模式', '排除匹配的文件'],
  'rsync --include': ['模式', '包含匹配的文件'],
  'rsync --bwlimit': ['速率', '限制传输速率'],
  'rsync -e': ['命令', '指定远程 Shell'],
  'tar -czf': ['归档文件', '指定归档文件'],
  'tar -xzf': ['归档文件', '指定归档文件'],
  'tar -tf': ['归档文件', '指定归档文件'],
  'tar -cf': ['归档文件', '指定归档文件'],
  'tar -xf': ['归档文件', '指定归档文件'],
  'tar -f': ['归档文件', '指定归档文件'],
  'tar --file': ['归档文件', '指定归档文件'],
  'tar -C': ['目录', '切换归档操作目录'],
  'tar --exclude': ['模式', '排除匹配的文件'],
  'tmux attach -t': ['会话', '指定目标 tmux 会话'],
  'tmux new-session -s': ['会话名', '指定新 tmux 会话名称'],
  'tmux new-session -c': ['目录', '指定初始工作目录'],
  'screen -r': ['会话', '恢复指定 Screen 会话'],
  'screen -S': ['会话名', '指定 Screen 会话名称'],
  'screen -x': ['会话', '连接已有 Screen 会话'],
}
const positionalHelp: Record<string, ParameterHelp[]> = {
  'docker exec': [
    { label: '<容器>', detail: '容器名称或 ID' },
    { label: '<命令>', detail: '要在该容器内运行的命令' },
  ],
  'docker logs': [{ label: '<容器>', detail: '要读取日志的容器名称或 ID' }],
  'docker inspect': [{ label: '<对象>', detail: '要查看的容器或镜像名称' }],
  'docker compose logs': [{ label: '<服务>', detail: 'Compose 项目内的服务名称' }],
  'podman logs': [{ label: '<容器>', detail: '要读取日志的容器名称或 ID' }],
  'systemctl status': [{ label: '<单元>', detail: '要查看状态的服务或其他 systemd 单元' }],
  'systemctl restart': [{ label: '<单元>', detail: '要重新启动的服务或其他 systemd 单元' }],
  'systemctl stop': [{ label: '<单元>', detail: '要停止的服务或其他 systemd 单元' }],
  'systemctl start': [{ label: '<单元>', detail: '要启动的服务或其他 systemd 单元' }],
  'kubectl logs': [{ label: '<Pod>', detail: '工作负载实例名称' }],
  'kubectl describe pod': [{ label: '<Pod>', detail: '工作负载实例名称' }],
  cd: [{ label: '<目录>', detail: '要切换到的目录' }],
  cat: [{ label: '<文件>', detail: '要查看内容的文件' }],
  tail: [{ label: '<文件>', detail: '要查看末尾内容的文件' }],
  less: [{ label: '<文件>', detail: '要分页查看的文件' }],
  chmod: [
    { label: '<权限>', detail: '八进制数字（如 755、644）或符号权限（如 u+x）' },
    { label: '<文件或目录>', detail: '要修改权限的文件或目录路径' },
  ],
  rsync: [
    { label: '<源路径>', detail: '要同步的文件或目录' },
    { label: '<目标路径>', detail: '同步目标，可为本地路径或远程地址' },
  ],
  tar: [{ label: '<文件或目录>', detail: '要归档或解包的路径' }],
}
const positionalBases = Object.keys(positionalHelp).sort((a, b) => b.length - a.length)
const extendedBases = new Set([
  'chown',
  'chgrp',
  'rsync',
  'tar',
  'tmux attach',
  'tmux new-session',
  'screen',
])
const argumentType = (base: string, flag: string) =>
  base === 'chmod' || extendedBases.has(base)
    ? argumentTypes[base + ' ' + flag]
    : (argumentTypes[base + ' ' + flag] ?? argumentTypes[flag])

// Static descriptions only. No shell evaluation and no argument values are kept.
export function parameterHelp(input: string): ParameterHelp | undefined {
  if (!input.includes(' ') || !permitted(input)) return
  const line = commandLine(input)
  if (!line) return
  const { done, fragment } = line
  const base = baseFor(done, parameterBases)
  const ownership = base === 'chown' || base === 'chgrp' ? ownershipPosition(done) : undefined
  if (base === 'chown' || base === 'chgrp') {
    if (!ownership) return
    if (!fragment.startsWith('-') || done.includes('--')) {
      if (ownership === 'from')
        return { label: '--from <原用户或组>', detail: '仅修改匹配原所有者的项目' }
      if (ownership === 'reference')
        return { label: '--reference <参考文件>', detail: argumentType(base, '--reference')![1] }
      if (ownership === 'path')
        return { label: '<文件或目录>', detail: '要修改所有者或所属组的路径' }
      return base === 'chown'
        ? { label: '<用户[:组]>', detail: '指定新的所有者或所属组' }
        : { label: '<组>', detail: '指定新的所属组' }
    }
    if (ownership !== 'identity') return
  }
  if (done.includes('--')) return
  const flags = base
    ? parameters[base].map(([example, detail]) => ({ flag: example.split(' ')[0], detail }))
    : []
  const current = fragment.startsWith('-')
    ? flags.filter((item) => item.flag.startsWith(fragment))
    : flags.filter((item) => item.flag === done.at(-1) && !!argumentType(base!, item.flag))
  const exact = current.find((item) => item.flag === fragment)
  const item = exact ?? (current.length === 1 ? current[0] : undefined)
  if (item) {
    const arg = argumentType(base!, item.flag)
    return {
      label: item.flag + (arg ? ' <' + arg[0] + '>' : ''),
      detail: arg?.[1] ?? item.detail,
    }
  }
  if (fragment.startsWith('-')) return
  const positional = baseFor(done, positionalBases)
  if (!positional) return
  let count = 0
  const words = done.slice(positional.split(' ').length)
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (word.startsWith('-')) {
      const known = flags.find((flag) => flag.flag === word)
      if (!known) return
      if (argumentType(base!, word)) i++
    } else count++
  }
  return positionalHelp[positional][count]
}
function contextual(input: string): Entry[] {
  const line = commandLine(input)
  if (!line || (!line.lead && !input.includes('  '))) return []
  const { done, prefix, fragment } = line
  const pre = done.length ? done.join(' ') + ' ' : ''
  return catalog
    .filter((v) => v.text.startsWith(pre + fragment))
    .map((v) => ({ ...v, text: prefix + v.text.slice(pre.length) }))
}
const roles: Record<string, RegExp> = {
  docker: /docker|容器|compose/i,
  nginx: /nginx|web|网关/i,
  mysql: /mysql|数据库/i,
  redis: /redis|缓存/i,
  java: /java|spring|后端/i,
  python: /python|django|flask/i,
}
export function suggest(
  input: string,
  owned: Entry[] = [],
  context = '',
  limit = 7,
  features = { hintBuiltin: true, hintParams: true, prefixOnly: false },
) {
  const q = input.toLowerCase()
  const words = q.trim().split(/\s+/)
  const map = new Map<string, { entry: Entry; score: number }>()
  const active = Object.keys(roles).filter((k) => roles[k].test(context))
  const builtin = features.hintBuiltin
    ? [...optionsFor(input), ...contextual(input), ...catalog]
    : []
  const learned = features.hintParams ? historyOptions(input, owned) : []
  for (const entry of [...builtin, ...learned, ...owned]) {
    if (features.prefixOnly && !entry.text.startsWith(input)) continue
    if (entry.text === input || /[\r\n\x00-\x1f\x7f]/.test(entry.text)) continue
    const text = entry.text.toLowerCase()
    const info = [text, entry.help, entry.category].join(' ').toLowerCase()
    let match = 0
    if (text.startsWith(q)) match = 500
    else if (q.trim() && words.every((w) => info.includes(w))) match = 260
    else if (q.length >= 2 && !/\s/.test(q)) {
      let cursor = 0
      for (const c of text) if (c === q[cursor]) cursor++
      if (cursor === q.length) match = 80
    }
    if (!match) continue
    const score =
      match +
      (entry.source === '参数' ? 150 : entry.source === '历史参数' ? 55 : 0) +
      (entry.star ? 110 : 0) +
      (entry.source === '历史' ? 44 : 0) +
      (entry.source === '快捷' ? 32 : 0) +
      (active.some((k) => info.includes(k)) ? 24 : 0) +
      Math.min(36, Math.log2((entry.count ?? 0) + 1) * 6) +
      (entry.last ? Math.max(0, 14 - (Date.now() - entry.last) / 86400000) : 0)
    if ((map.get(text)?.score ?? -1) < score) map.set(text, { entry, score })
  }
  return [...map.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((v) => v.entry)
}
