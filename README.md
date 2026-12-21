# TideTerm

TideTerm 是面向 Windows 的桌面 SSH 客户端。它提供多会话终端、智能命令提示、SFTP 文件工作流及集中的运维和安全功能。

TideTerm is a desktop SSH client for Windows with multi-session terminals, command suggestions, file transfers, and operations tooling.

当前源码版本为 **1.1.10**。本版优化大量小文件传输和长队列渲染，传输中心支持搜索及等待任务优先调度，外部编辑支持筛选、差异导航与会话定位，终端输出支持级别和关键词筛选、行号定位及文件导出。新增常见运维命令参数提示，自动更新检查支持失败退避和网络恢复后的重新查询。[下载 Windows 安装包及便携 ZIP](https://github.com/pdbe361-png/TideTerm/releases)。

## 功能

- SSH 密码、私钥、键盘交互及 Windows OpenSSH Agent 认证，主机指纹管理、跳板连接和本机端口转发。
- 会话多选、批量普通或只读连接、分组与收藏、标签右键批量关闭、离线 Enter 重连、拖动排序、分屏、独立窗口和工作区恢复。
- Windows 托盘、可配置全局唤起热键、中英文界面、界面主题与缩放、窗口位置记忆、默认开启的启动版本提醒、快捷命令、历史提示及会话历史批量设置。
- SFTP 文件浏览、上传下载、双栏管理、远程文本编辑、VS Code 和其他本机编辑器、文件搜索、目录同步与断点续传，支持单击选中、双击外部编辑、保存后自动回传、文件类型图标、详细列表排序与列宽记忆。
- 自动重连、输入及网络延迟诊断、可选预测回显和分批输出渲染。
- JSON 语法与日志级别着色、Shell 命令语法高亮、紧凑终端输出时间和逻辑行号、可折叠命令输出视图，支持简洁日志、缩进文本和原文复制。
- 综合监控可选择现有 SSH 标签，查看 CPU、内存、Swap、磁盘、网络、负载、延迟、系统信息、进程、端口、容器和服务，支持暂停、后台监控、采样限流及可配置告警。
- 主密码、Windows Hello 与离机锁定、生产命令确认、只读连接、脱敏操作审计、加密配置备份和自动快照。
- 敏感终端内容遮罩、可选剪贴板过期清理、浅色/深色/系统主题、独立配置和便携数据目录。
- GitHub 在线检查与下载、绑定版本的 Tauri 更新签名及历史回退、本地安装管理、Authenticode 发布文件验证和配置快照。

## 构建

使用 Windows x64、Node.js 24、Rust stable、MSVC C++ 构建工具、Windows SDK 和 Microsoft Edge WebView2。请使用 PowerShell 在仓库根目录执行。

```powershell
npm ci
npm run desktop
```

创建正式签名安装包和便携 ZIP。发布环境需要项目更新密钥，使用 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 注入；开发运行与常规前端、Rust 测试可直接执行。

```powershell
./run.ps1 package
```

产物保存在 `artifacts/1.1.10/`，包括 NSIS 安装包、便携 ZIP、SHA-256 校验清单、版本绑定的签名与 `latest.json`。GitHub Actions 在推送对应版本标签后构建、测试和验证 Release 草稿，并发布验证通过的五项资产。

如当前 Windows 用户具有受信任的代码签名证书及私钥，可设置环境变量 `TIDETERM_SIGN_THUMBPRINT` 和 `TIDETERM_SIGN_TIMESTAMP`，分别提供证书指纹及 RFC 3161 时间戳服务，再构建签名包。

```powershell
./run.ps1 package-signed
```

该命令同时核验主程序和安装包的 Windows 发布者签名证书及时间戳。在线安装包始终使用项目更新签名认证。

默认启动使用 Windows 用户应用数据目录。若需要将配置独立保存在程序旁，运行 `TideTerm.exe --portable` 或压缩包内的 `TideTerm-Portable.cmd`。也可以使用 `--profile example` 创建命名配置，或在运维中心的“配置与版本”中打开独立窗口。记住的 SSH 凭据由当前 Windows 用户的系统凭据库管理。

在运维中心 → 配置与版本 → 安装与版本管理中选择本地安装包或历史归档。校验可信发布渠道的 SHA-256 后，可确认安装、升级、重装或回退；已安装程序可进入 Windows 卸载流程。

在运维中心 → 配置与版本 → 在线更新与回退中检查新版、查询历史 Release、下载安装包或取消下载。验证签名和目标版本通过后，确认安装及关闭会话。1.0.5 起支持应用内在线更新。

1.1.4 起默认检查启动更新，发现新版本时左上角显示更新按钮。点击按钮即可查看在线版本说明并下载，侧栏收起时使用顶部工具栏入口。终端设置 → 桌面功能中的“启动时检查发布版本”可关闭或再次开启。1.1.10 支持网络恢复后重新查询、5/15/60 秒失败退避以及每 30 分钟周期检查。

### 外部编辑与工作区记忆

终端设置 → 文件管理可选择 Windows 记事本、VS Code、Notepad++ 或自定义 Windows EXE，并设置远程文件激活操作。默认单击文件选中、双击直接打开本机编辑器，在编辑器中按 Ctrl+S 后自动回传，VS Code 可以复用编辑窗口。侧栏外部编辑入口显示每个文件的同步状态、最后同步时间、重试、重新打开和结束编辑。外部编辑适用于 8 MiB 以内的 UTF-8 普通文本，自动回传核对远程版本、内容、所有者及权限。远程冲突时可比较两端内容，选择确认使用本地版本。连接断开后可恢复同一认证目标的编辑，本地改动可保留为加密草稿。右键可使用内置编辑器，关闭自动回传后可以手动核对差异再保存。

本地和远程面板支持修改时间、类型、大小、权限、所有者与分组等详细列，点击表头切换升降序。表头分隔线支持拖动调整宽度、双击适应当前内容、方向键微调、Home 恢复单列以及右键恢复默认列宽。详细/紧凑视图、排序与各列宽度分别保存，单栏面板可以放大显示完整列表。UID/GID 在服务器不提供名称时作为显示备用值。

文件面板记住单栏或双栏、停靠位置和尺寸、本地目录以及已保存会话的远程目录。终端设置 → 工作区布局中可开启恢复上次打开的标签，正常退出记录已保存会话、标签顺序、活动标签、分屏和文件面板，启动后以离线标签恢复，重新连接后显示对应文件面板。空闲锁定窗口右上角直接退出，需保护的工作仍使用退出确认。

传输中心可按文件名、路径或会话搜索，为等待任务或整批任务设置及取消优先级。调度先处理优先文件所依赖的目录，并遵守暂停、冲突处理及窗口并发限制。文件面板队列分页，每页 80 项并附显示活动任务。外部编辑中心可按文件和状态筛选，将待处理的冲突置顶；对比远程版本时逐处查看差异，并能定位关联标签。

### 命令历史批量设置

命令历史管理显示已保存 SSH 会话的启用数量。使用项目或分组筛选，点击开启或关闭全部匹配会话，即可统一设置记录开关。各目标的已有历史、收藏、归档与保留期限独立管理。在终端设置 → 自动补全中可以开启新建并保存的 SSH 会话默认记录命令历史。

### JSON 与终端输出视图

终端设置 → 终端增强，可独立开启 JSON 自动高亮、命令语法高亮、输出时间与逻辑行号。普通 SSH 输入中的命令名、路径、参数、引号、变量及运算符会自动着色。方括号时间取本机处理输出的时间，紧凑编号随位数扩展，软换行共享所属逻辑行的时间和行号。工具栏大括号按钮提供简洁日志、JSON 缩进和原始文本阅读模式。识别出常见 Shell 命令提示符时，左栏折叠按钮进入该段输出的阅读视图，支持展开、复制原文、跟随最新输出或暂停。可通过关键词及日志级别联合筛选、定位逻辑行、复制或显式保存匹配内容。返回终端可继续输入。阅读范围为终端选区或有限的近期普通终端内容。`chown`、`chgrp`、`rsync`、`tar`、`journalctl`、`tmux` 与 `screen` 提供常用参数和用途提示；远端文件名补全继续通过对应连接的授权获取。

文件管理本地、远程隐藏项的勾选状态独立记忆，关闭面板、切换连接及重启后恢复。文件列表根据扩展名和常见配置文件名显示类型图标。

### 综合监控

打开左侧「综合监控」或运维中心的同名页面，选择已连接的 SSH 标签并点击开始监控。Linux 资源采样间隔可设为 5–60 秒，明细间隔为 15–120 秒，同时采样 1–4 路，单窗口可选择最多 50 个连接。查询复用现有认证连接，连接代次变化后重新选择。退出看板可以继续采样，暂停、停止或锁定应用时取消正在进行的采样。

主机详情包括最近 120 个资源曲线点、本地分区使用率、限定数量的进程/端口/Docker/服务列表。Docker 使用目标主机的本地 UNIX socket，包括标准 rootless socket；缺少工具或权限时显示相应的数据状态。监控设置保存到已有配置，采样内容与最近 200 条告警留在当前窗口内存中。Windows 监控通知可选开启。

## 测试

```powershell
npm test
npm run build
python -m pip install -r tests/requirements.txt
./run.ps1 test
./run.ps1 phase100-test
./run.ps1 phase102-test
./run.ps1 phase103-test
./run.ps1 phase104-test
./run.ps1 phase105-test
./run.ps1 phase110-test
./run.ps1 phase111-test
./run.ps1 phase112-test
./run.ps1 phase113-test
./run.ps1 phase114-test
./run.ps1 phase115-test
./run.ps1 phase116-test
./run.ps1 phase117-test
./run.ps1 phase118-test
./run.ps1 phase119-test
./run.ps1 stress119
./run.ps1 phase1110-test
./run.ps1 stress1110
```

原生集成测试需要 Microsoft Edge WebView2 和 Python，使用临时数据目录、合成会话及本机回环 SSH 服务。`tests/verify-package.ps1` 可核对安装包、ZIP、版本、更新清单及校验值。在线更新专项需要上一版归档及 Tauri NSIS 编译工具，测试使用临时签名密钥和本机发布服务。执行 `./tests/verify-install.ps1 -PreviousVersion 1.1.5` 可进行独立 QA 安装、升级、回退和卸载测试，`./tests/verify-maintenance-launch.ps1` 使用 Release 应用及隔离 NSIS 测试程序核验真实的退出交接。已安装 VS Code 时，执行 `node tests/verify-external-editor-release.mjs` 验证实际手动编辑器调用，执行 `node tests/verify-external-auto-release.mjs` 验证隔离 VS Code 窗口中实际保存后的自动回传。

监控专项覆盖多路 SSH、并发、暂停、断连、超时、超限、告警、锁定、页面重载及曲线主题。已有 WSL Linux 发行版时，可执行 `python tests/verify-monitor-linux.py Ubuntu-22.04`（使用本机实际发行版名），再设置 `TIDETERM_MONITOR_LINUX_FIXTURES` 为 `test-results` 的绝对路径并运行 Rust 测试，验证真实 Linux 输出。Windows Hello 真机验收和混合缩放物理显示器验收取决于本机硬件及系统设置。

进一步了解 [技术架构与发布状态](docs/architecture.md) 和 [发布与在线更新方案](docs/release-process.md)。

## 提交约定

提交可复现的源码、构建配置、通用文档和合成测试数据。个人会话数据库、本机备份、运行日志、终端内容、真实密钥、密码及编译产物属于本地数据。仓库忽略规则覆盖常见凭据、数据库和运行产物类别，提交前还应检查新增文件的实际内容。
