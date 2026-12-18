# TideTerm

TideTerm 是面向 Windows 的桌面 SSH 客户端。它提供多会话终端、智能命令提示、SFTP 文件工作流及集中的运维和安全功能。

TideTerm is a desktop SSH client for Windows with multi-session terminals, command suggestions, file transfers, and operations tooling.

当前源码版本为 **1.0.3 桌面功能收尾候选版**。新增 Windows Hello 应用解锁、简体中文和 English 界面、跨显示器窗口位置及最大化状态恢复，并支持 Windows Authenticode 发布文件验证。现有会话选择、批量操作、智能提示、自动重连及文件管理继续可用。

## 功能

- SSH 密码、私钥、键盘交互及 Windows OpenSSH Agent 认证，主机指纹管理、跳板连接和本机端口转发。
- 会话多选、批量普通或只读连接、分组与收藏、标签右键批量关闭、离线 Enter 重连、拖动排序、分屏、独立窗口和工作区恢复。
- Windows 托盘、可配置全局唤起热键、中英文界面、界面主题与缩放、窗口位置记忆、可选启动版本提醒、快捷命令和历史提示。
- SFTP 文件浏览、上传下载、双栏管理、远程文本编辑、文件搜索、目录同步与断点续传。
- 自动重连、输入及网络延迟诊断、可选预测回显和分批输出渲染。
- 主密码、Windows Hello 与离机锁定、生产命令确认、只读连接、脱敏操作审计、加密配置备份和自动快照。
- 敏感终端内容遮罩、可选剪贴板过期清理、浅色/深色/系统主题、独立配置和便携数据目录。

## 构建

使用 Windows x64、Node.js 24、Rust stable、MSVC C++ 构建工具、Windows SDK 和 Microsoft Edge WebView2。请使用 PowerShell 在仓库根目录执行。

```powershell
npm ci
npm run desktop
```

创建安装包和便携 ZIP：

```powershell
./run.ps1 package
```

产物保存在 `artifacts/1.0.3/`，包括 NSIS 安装包、免安装程序、便携启动脚本和 SHA-256 校验清单。

如当前 Windows 用户具有受信任的代码签名证书及私钥，可设置环境变量 `TIDETERM_SIGN_THUMBPRINT` 和 `TIDETERM_SIGN_TIMESTAMP`，分别提供证书指纹及 RFC 3161 时间戳服务，再构建签名包。

```powershell
./run.ps1 package-signed
```

签名打包会核验主程序及安装包的签名证书和时间戳。普通候选包提供 SHA-256 校验。

默认启动使用 Windows 用户应用数据目录。若需要将配置独立保存在程序旁，运行 `TideTerm.exe --portable` 或压缩包内的 `TideTerm-Portable.cmd`。也可以使用 `--profile example` 创建命名配置，或在运维中心的“配置与版本”中打开独立窗口。记住的 SSH 凭据由当前 Windows 用户的系统凭据库管理。

## 测试

```powershell
npm test
npm run build
python -m pip install -r tests/requirements.txt
./run.ps1 test
./run.ps1 phase100-test
./run.ps1 phase102-test
./run.ps1 phase103-test
```

原生集成测试需要 Microsoft Edge WebView2 和 Python，使用临时数据目录、合成会话及本机回环 SSH 服务。`tests/verify-package.ps1` 可核对安装包、ZIP、版本及校验清单，具有 1.0.2 与 1.0.3 本地归档时可用 `tests/verify-install.ps1` 进行独立 QA 安装、升级、回退和卸载测试。Windows Hello 真机验收和混合缩放物理显示器验收取决于本机硬件及系统设置。

进一步了解 [技术架构与发布状态](docs/architecture.md)。

## 提交约定

提交可复现的源码、构建配置、通用文档和合成测试数据。个人会话数据库、本机备份、运行日志、终端内容、真实密钥、密码及编译产物属于本地数据。仓库忽略规则覆盖常见凭据、数据库和运行产物类别，提交前还应检查新增文件的实际内容。
