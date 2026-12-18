// Small, auditable nearest-neighbour classifier. Only in-memory term vectors are built.
// Training examples are synthetic. Do not learn from user logs or persist their vectors.
type Topic = { title: string; advice: string; examples: string[] }
const topics: Topic[] = [
  {
    title: '磁盘空间或配额',
    advice:
      '先核对报错路径所在分区的可用空间、inode 余量和账户配额，确认占用来源后再决定如何处理。',
    examples: [
      'no space left on device',
      'disk quota exceeded',
      'ENOSPC write failed',
      '磁盘空间不足',
      '设备上没有空间',
      '磁盘配额已满',
    ],
  },
  {
    title: '域名解析异常',
    advice:
      '核对主机名拼写和当前网络的 DNS 设置。如果通过跳板连接，请确认跳板所在网络能解析目标名称。',
    examples: [
      'temporary failure in name resolution',
      'could not resolve hostname',
      'name or service not known',
      'getaddrinfo ENOTFOUND',
      '无法解析主机名',
      '域名解析失败',
    ],
  },
  {
    title: '连接超时',
    advice: '先核对配置中的地址和端口，确认当前网络或跳板路径可用，再检查服务负载和超时记录。',
    examples: [
      'connection timed out',
      'connect ETIMEDOUT',
      'operation timed out',
      'context deadline exceeded',
      '连接超时',
      '请求超时',
    ],
  },
  {
    title: '连接被拒绝',
    advice: '确认选中的是预期服务与端口，查看服务当前的运行状态、监听地址和最近启动日志。',
    examples: [
      'connection refused',
      'connect ECONNREFUSED',
      '目标计算机积极拒绝',
      '连接被拒绝',
      '拒绝连接',
    ],
  },
  {
    title: '权限或身份验证',
    advice:
      '核对当前账户、认证方式和访问对象。若涉及文件，查看属主与权限。请勿把密码或私钥粘贴到分析框。',
    examples: [
      'permission denied',
      'authentication failed',
      'access denied',
      'operation not permitted',
      '权限不足',
      '权限被拒绝',
      '身份验证失败',
      '没有权限',
    ],
  },
  {
    title: '内存压力',
    advice: '查看该时刻的系统内存和容器内存限制，对照服务退出状态，确认是否发生内存不足终止。',
    examples: [
      'out of memory',
      'cannot allocate memory',
      'oomkilled',
      'oom killer',
      '内存不足',
      '无法分配内存',
    ],
  },
  {
    title: '路径或文件缺失',
    advice: '核对工作目录和路径大小写。如果程序运行在容器中，请同时确认挂载路径和文件是否存在。',
    examples: [
      'no such file or directory',
      'file not found',
      'ENOENT open',
      '没有那个文件或目录',
      '找不到指定的文件',
      '文件不存在',
    ],
  },
]
type Vector = Map<string, number>
function terms(line: string) {
  const words = line.toLowerCase().match(/[a-z][a-z0-9_]*|[\u3400-\u9fff]+/gu) ?? []
  return words.flatMap((w) =>
    /^[a-z]/.test(w) ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)),
  )
}
const docs = topics.flatMap((t) =>
  t.examples.map((example) => ({
    title: t.title,
    advice: t.advice,
    example,
    tokens: terms(example),
  })),
)
const df = new Map<string, number>()
for (const d of docs) for (const token of new Set(d.tokens)) df.set(token, 1 + (df.get(token) ?? 0))
function vector(tokens: string[]): Vector {
  const v = new Map<string, number>()
  let norm = 0
  for (const token of new Set(tokens)) {
    const weight = Math.log((1 + docs.length) / (1 + (df.get(token) ?? 0))) + 1
    v.set(token, weight)
    norm += weight * weight
  }
  for (const [k, w] of v) v.set(k, w / Math.sqrt(norm))
  return v
}
const corpus = docs.map((d) => ({ ...d, v: vector(d.tokens) }))
export type Finding = {
  title: string
  advice: string
  example: string
  score: number
  line: number
}
export function diagnose(text: string): Finding[] {
  const best = new Map<string, Finding>()
  const lines = text.slice(0, 16384).split(/\r?\n/).slice(0, 200)
  for (const [index, line] of lines.entries()) {
    const tokens = terms(line.slice(0, 2048))
    const v = vector(tokens)
    if (!v.size) continue
    let winner: Finding | undefined
    for (const d of corpus) {
      let score = 0,
        matches = 0
      for (const [key, w] of d.v)
        if (v.has(key)) {
          matches++
          score += v.get(key)! * w
        }
      if (matches < Math.min(2, d.v.size) || score < 0.42 || score <= (winner?.score ?? 0)) continue
      winner = { title: d.title, advice: d.advice, example: d.example, score, line: index + 1 }
    }
    if (winner && winner.score > (best.get(winner.title)?.score ?? 0))
      best.set(winner.title, winner)
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 3)
}
