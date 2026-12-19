# TideTerm 发布与在线更新方案

版本分发统一使用 `pdbe361-png/TideTerm` 的 GitHub Releases，源码继续使用 main 分支。1.0.5 接入 Tauri 官方在线更新签名校验和 GitHub Actions 自动发布流程，沿用 1.0.4 本地版本管理、安全关闭交接和加密配置快照。

## 开发端的发包流程

| 步骤 | 操作 | 输出 |
| --- | --- | --- |
| 1 | 更新应用版本号，完成对应功能开发和逐项测试 | 源码、开发进度、回归报告 |
| 2 | 提交并推送 main，在通过验收的提交上打版本标签，例如 `v1.0.5` | 可追溯的版本源码 |
| 3 | Windows x64 环境执行构建、打包、签名及归档校验 | NSIS 安装包、便携 ZIP、SHA-256 清单 |
| 4 | 生成更新签名和 `latest.json` | 客户端可读取的最新版本清单和已签名更新包 |
| 5 | GitHub Actions 为标签构建并上传 Release 草稿，经核验后发布 | 公共下载地址、版本说明及更新清单 |

每个 Release 保留自己的版本标签、安装包、便携包、更新签名和校验值。测试报告记录实际构建版本与提交。用户个人数据库、配置、运行日志、私钥和系统凭据属于本机数据，发布资产只包含已声明并核验的应用文件。

仓库内的 `.github/workflows/release.yml` 在收到版本标签后使用 Windows GitHub 托管运行器执行上述流程，固定 tag 与应用版本，运行前端与 Rust 测试。创建 Release 草稿、上传并重新下载核对五项资产通过后自动发布。本版本发布说明保存在 `docs/release-notes/1.0.5.md`。[GitHub Releases 文档](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)。

后续版本完成本地验收及源码提交后，执行相应的版本标签命令。例如版本为 1.0.6 时，将全部版本字段更新为 1.0.6，再在对应提交上执行。

```powershell
git push origin main
git tag v1.0.6
git push origin v1.0.6
```

在 [GitHub Actions](https://github.com/pdbe361-png/TideTerm/actions) 查看本次构建，发布完成后在 [GitHub Releases](https://github.com/pdbe361-png/TideTerm/releases) 下载。发布工作流支持手动运行已经存在的版本标签，默认保留验证通过的草稿，可选择发布。相同标签的已公开 Release 受工作流保护，避免覆盖现有版本资产。

## 发布文件组成

以 1.0.5 为例。

- `TideTerm_1.0.5_x64-setup.exe` 为 Windows 安装包。
- `TideTerm_1.0.5_x64.zip` 为便携程序及配套 DLL。
- `SHA256SUMS.txt` 用于手动下载校验。
- `TideTerm_1.0.5_x64-setup.exe.sig` 与 `latest.json` 用于客户端验证在线更新，签名绑定实际版本。
- Release 说明记录新增功能、修复、兼容性与当前验证范围。

Tauri 更新签名采用一对专用密钥，公钥嵌入客户端，私钥由发布者保存。自动构建使用 GitHub Actions Secrets `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。本机发布环境的加密私钥及受 Windows DPAPI 保护的口令保存于当前 Windows 用户的本地专用目录，正式构建时临时载入。后续版本需要沿用同一发布公钥对应的签名密钥，妥善保存独立恢复副本，防止遗失。Windows Authenticode 代码签名使用 Windows 认可的签名证书，两种签名用途分别为在线更新内容认证和 Windows 发布者身份校验。[Tauri Updater 文档](https://v2.tauri.app/plugin/updater/)。

## 客户端更新流程

1. 启动时默认检查更新，发现新版时在左上角版本号旁显示入口，点击直接查询在线更新清单。用户可关闭自动检查或随时手动检查。
2. 检查项目固定的 GitHub Releases 更新清单，并比较当前版本和 Windows x64 目标的版本。
3. 显示新版版本号、更新说明及可用下载操作。
4. 用户选择下载，显示进度，可取消及重试。下载成功后由 Tauri Updater 校验签名和绑定的目标版本。
5. 生成当前配置的本机保护快照，使用现有关闭保护，确认会话和文件工作已妥善保存后进行升级。
6. 安装程序执行升级，启动新版并打开原 Windows 用户配置。安装失败时保留可用的旧版本安装包和配置快照。

客户端在「运维中心 → 配置与版本 → 在线更新与回退」操作。新版检查使用固定的 `releases/latest/download/latest.json`，版本选择采用当前程序和 Windows 安装记录作为比较依据。下载地址限定为同项目、同标签的 Windows x64 NSIS 安装包，并校验 HTTPS 重定向、文件大小与签名绑定的版本。普通版本查询只允许升级。[Tauri Updater 配置](https://v2.tauri.app/plugin/updater/)。

## 历史版本回退

在配置与版本中保留本地归档回退入口，同时可查询 GitHub 历史 Release，选择有版本绑定签名的正式旧版本。回退操作需要用户明确确认目标版本、校验包和备份当前配置，发布端保留历代安装包及签名。1.0.4 原安装包补齐了签名和清单，可用作历史回退；从它重新升级时通过浏览器下载新版安装包或本地版本管理执行。使用便携配置时，Windows 安装程序会使用 Windows 用户数据位置，原便携数据仍保存在原程序目录。

## 开发与验收

| 编号 | 项目 | 验收条件 |
| --- | --- | --- |
| T186 | 发布构建流程 | 版本标签、自动构建、签名资产、Release 草稿与校验清单 |
| T187 | 在线检查与下载 | 显示版本说明、进度、取消与重试，验证固定更新源 |
| T188 | 更新包签名与交接 | 正确签名通过，错误签名、篡改下载及失效清单拦截，保留现有退出保护与配置快照 |
| T189 | 历史版本回退 | 明确目标、签名验证、下载及回退恢复，保留配置和用户资料 |
| T190 | 发布验收 | 隔离账户或 QA 安装演练、版本发布及在线更新、历史回退和失败恢复 |

实际公开发布结果和自动构建日志见 [GitHub Releases](https://github.com/pdbe361-png/TideTerm/releases) 与 [GitHub Actions](https://github.com/pdbe361-png/TideTerm/actions)。
