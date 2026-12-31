# 双仓库 Windows 发布流程

流程整理：2026-12-30；当前版本见 `app/package.json`，已完成发布证据见文末索引。下方命令以 v0.1.8 示范，执行时统一替换为目标版本。

## 1. 先辨认仓库与授权范围

| 仓库 | 用途 | 远端 |
|---|---|---|
| 开发仓库 | 私有源码、工程记录、本机开发环境 | `https://github.com/Seeken-dai/realtime-meeting-assistant.git` |
| 发布仓库 | 公开源码、测试、基本文档和正式 Releases | `https://github.com/Seeken-dai/realtime-meeting-assistant-release.git` |

两个仓库有独立 Git 历史。**不得将私有开发仓库直接 merge、mirror 或 force-push 到公开仓库。** 私有历史存在内部资料；同步必须按文件审查和复制。

两边的根目录 `release/` 都只放本地产物，由 `.gitignore` 的 `/release/` 忽略；`docs/release/` 应跟踪。GitHub Releases 附件和 Git 文件树是两套存储。

先分别执行以下命令，检查分支、未提交修改、远端变化和登录账号。不要通过 reset/clean 清理用户工作区。

```powershell
git remote -v
git status --short
git branch -vv
git fetch origin --tags
gh auth status
gh repo view --json nameWithOwner,visibility,defaultBranchRef
```

只要求“打包”时生成本地产物；授权“推送并发布”后执行后续远端步骤。是否允许把当前工作区的其他修改一起纳入，以用户已给出的范围为准。

## 2. 版本与同步清单

以 `app/package.json` 为版本源，统一更新：

- `app/package.json` 的 version/description；`app/package-lock.json` 的根版本和 `packages[""].version`。
- `app/electron-builder.yml` 的 output 和 uninstallDisplayName；文件名保持 `realtime-meeting-assistant-V${version}-${arch}.exe`。
- 两边 README、发布仓库 CHANGELOG、受影响的使用/隐私/架构文档。
- `docs/release/V<版本>-发布说明.md` 和验证记录，包含升级说明、验证范围和安装包哈希。

`app/vite.config.ts` 从 package.json 注入应用版本。Windows 配置使用 `signExecutable: false` 保留现有未签名分发方式，同时保留产品/版本资源编辑；不要改回 `signAndEditExecutable: false`，否则文件属性可能显示 Electron 版本。

开发目录为实现来源。逐项审查并同步变更的 `app/` 源码/测试、Python 源码/测试、配置模板和构建脚本，包含新增和删除文件。不要覆盖发布仓库专属 README、LICENSE、用户文档和 `.github/`。

禁止复制 `.git/`、依赖目录、本机 `poc/config.py`、`.env*`、数据、录音、声纹、真实知识库或工程私有材料。复制后对清单逐文件核对哈希；修改删除项也必须在发布目录反映。

## 3. 发布前检查敏感内容

检查范围包括两个目录中准备提交的完整文件集合、取得的远端分支/标签历史、发布截图，以及实际安装文件。

```powershell
git ls-files
git status --short --untracked-files=all
git diff --check
git ls-files -- poc/config.py release data
git check-ignore -v poc/config.py release/V0.1.8/ app/node_modules/ poc/.venv/
```

上面版本目录按本次版本替换。`.gitignore` 不会移除已经跟踪的文件，必须同时检查 Git 索引。不要用 `git add -f` 绕过敏感文件规则。

推荐使用从官方发布获取并核对校验和的 Gitleaks。以下为已验证可用的 CLI 形式；两个仓库都执行，报告只存本机被忽略的目录或临时目录。

```powershell
# 扫描所有已取得的分支、标签历史
gitleaks git . --log-opts=--all --redact=100 --no-banner --report-format json --report-path <临时报告路径>
# 审查后，使用显式路径暂存，再检查最终暂存集合
git add -- <已审查的路径清单>
gitleaks git . --staged --redact=100 --no-banner
git diff --cached --stat
```

未跟踪的新文件也要扫描。可以把 `git ls-files --cached --others --exclude-standard` 所列现存文件复制到临时快照，再执行 `gitleaks dir <快照目录> --redact=100`。不要对含本机密钥的整个开发目录执行输出明文的搜索。

同时在本机程序内检查已配置凭据是否出现在待发文件或包内，仅输出命中路径和结论，**不要打印密钥、用户秘密 JSON 或未经脱敏的扫描报告**。检查数据库、录音、私人知识库和真实会议文本不能只依赖密钥扫描器。

识别到真实凭证或私人资料后先排除并重新验证；已存在于公开历史的问题必须向用户说明，不能声称普通删除已经清除了 Git 历史。私有仓库中的历史资料应继续隔离，不得随公开发布传播。

## 4. 构建与回归

使用现有受信任的 Node、项目虚拟环境和 Electron 依赖。先核实依赖已安装，Python 模型按 `poc/models/README.md` 准备。

```powershell
# 在开发仓库根目录
./run-m4-regression.ps1
Push-Location poc
try {
    ./.venv/Scripts/python.exe -m tests.test_audio_dsp
} finally {
    Pop-Location
}
./package.ps1
```

每步都检查退出码，失败时不要继续打包或发布。DSP 测试在 `poc` 下作为模块直接执行，保证 Python 模块导入路径正确；不要改成 `unittest` 加载，它是函数式自检脚本，会导致零项测试的假通过。

`package.ps1` 会构建前端、按白名单复制运行时 Python 文件（含 `audio_constants.py`、`audio_dsp.py`）与 `local_asr_models.json`、检查运行时导入与无凭据状态输出并生成 NSIS。正式打包（未传 `-DirOnly` / `-KeepUnpacked`）完成后会自动清理 `release/V<版本>/win-unpacked/`、`builder-debug.yml` 与 `release/staging/`，不保留解包目录。安装包不再附带 `config.py`（桌面端通过加密存储注入环境变量）；不得将本机开发 `poc/config.py` 打包进入安装包。

必要的笔记验证在 `app/` 下运行 `npm run test:notes`、`npm run test:store`。交互测试需安装 Playwright，并用 `PLAYWRIGHT_MODULE` 指定实际模块路径：

```powershell
# 开发页面测试需要先启动 npm run dev:web
node tests/test-notes-ui.cjs
node tests/test-notes-desktop.cjs

# 包内 ASAR/file 页面测试，app 目录下执行
$env:NOTES_APP_ASAR = (Resolve-Path '../release/V0.1.8/win-unpacked/resources/app.asar').Path
node tests/test-notes-desktop.cjs
Remove-Item Env:NOTES_APP_ASAR
```

桌面测试使用隐藏窗口和临时 appData，禁止打开用户真实会议库做故障注入。不要使用 `Object.defineProperty(electron, "BrowserWindow", ...)`：该属性不可重定义，会触发原生错误窗口。现有测试加载器在编译入口前注入 `show: false`，并将未捕获异常输出到 stderr。

验证记录须区分本地替身测试、包内启动、实际安装、真实 ASR/LLM 调用。没有实际执行的项目不得写“通过”。

## 5. 核对最终安装包

1. 检查安装程序和主程序的 FileVersion/ProductVersion、ASAR 中 package.json 版本。
2. 解开 ASAR，扫描应用资源；扫描 Python 运行时。复核告警，不能把整个依赖目录一概豁免。
3. 确认包内**不存在** `config.py`、`.env*`、用户数据库、录音、真实知识库、私钥和应用测试数据，并核对 `audio_constants.py` 及无凭据启动自检正常。
4. 用构建工具附带的 7-Zip 解开**最终 exe**到独立临时目录完成上述版本、ASAR 与运行时审查，检查完删除临时目录（无需保留本地 `win-unpacked/`；若需与构建期 `win-unpacked/` 逐文件核对，可临时使用 `.\package.ps1 -KeepUnpacked`，核对结束后删除 `win-unpacked/` 与 `release/staging/`）。不要为了检查而静默安装到用户目录。
5. 为 exe 和 blockmap 生成 `SHA256SUMS.txt`，格式为“小写 SHA-256、两个空格、文件名”。将这三份文件及发布文档同步到两个本地 `release/V<版本>/`，逐一比对哈希。

V0.1.8 的 Python 依赖扫描曾出现 13 个误报：类型名、NumPy 测试哈希、WebSocket 测试值。已经人工复核；后续版本仍须检查实际命中，不能无条件套用该结论。

## 6. 提交、推送与创建草稿

两个仓库分别创建提交。`main` 使用正常快进；若开发在功能分支上，确认当前主线可快进后再同步主线，保留用户原分支。分支出现新提交或冲突时重新检查，不强推。

下面以 0.1.8 为示例，后续必须换成新版本；执行前应已切到包含发布变更的 `main`。已存在的正式标签不可重建或移动。

```powershell
git commit -m 'release: v0.1.8 meeting Markdown notes'
git tag -a v0.1.8 -m 'Meeting Copilot v0.1.8'
git push --atomic origin main refs/tags/v0.1.8
```

若 Git 直连失败但本机代理可用，先确认代理实际监听，再对本次命令指定代理。V0.1.8 发布时使用了 `git -c http.proxy=http://127.0.0.1:7890 push ...`；端口不可盲目照抄，不必改全局 Git 配置。

正式 Release 只在公开发布仓库创建。先检查是否已有同标签的草稿，失败重试时接续已有草稿，避免重复创建或覆盖已发布附件。

```powershell
gh release view v0.1.8 --repo Seeken-dai/realtime-meeting-assistant-release
gh release create v0.1.8 --repo Seeken-dai/realtime-meeting-assistant-release --verify-tag --draft --title '实时会议话术助手 v0.1.8' --notes-file <发布说明文件>
gh release upload v0.1.8 --repo Seeken-dai/realtime-meeting-assistant-release release/V0.1.8/realtime-meeting-assistant-V0.1.8-x64.exe release/V0.1.8/realtime-meeting-assistant-V0.1.8-x64.exe.blockmap release/V0.1.8/SHA256SUMS.txt
```

发布正文应包含功能、升级和验证范围，以及公开仓库验证记录的链接。使用 `--notes-file` 保留多行内容，避免把 Markdown 拼进 Shell 命令。

大文件上传可能耗时数分钟。保留草稿直到安装包也上传完成；不要因小附件已出现就发布。失败后先检查附件状态，仅重传失败项。

## 7. 核验附件后正式发布

通过 `gh api repos/Seeken-dai/realtime-meeting-assistant-release/releases` 查找目标草稿，再用其 release ID 查询详情。逐项验证：

- tag_name 是本次版本，标签解析到本次对应仓库的发布提交。
- exe、blockmap、SHA256SUMS 三项齐全，state 均为 uploaded，大小与本地一致。
- 远端 `digest` 与本地 SHA-256 一致。如果服务未返回 digest，下载附件重新计算，不跳过核验。

```powershell
gh release edit v0.1.8 --repo Seeken-dai/realtime-meeting-assistant-release --draft=false --prerelease=false --latest --verify-tag
gh api repos/Seeken-dai/realtime-meeting-assistant-release/releases/latest
git ls-remote origin refs/heads/main 'refs/tags/v0.1.8*'
git status --short
```

最终确认 latest 是本次版本、draft/prerelease 为 false，下载附件存在；两个仓库的远端提交与本地一致，工作区没有遗留的待提交发布改动。向用户提供正式 Release 链接、推送状态和敏感检查的真实范围。

## 8. 已完成发布索引

以下为已有发布记录，本次文档整理未重新核验远端。安装文件大小、哈希和完整验证边界只维护在对应验证记录中。

| 版本 | 发布日期 | 私有 / 公开提交 | 证据 |
|---|---|---|---|
| V0.1.8 | 2026-09-04 | `2d3a6a3` / `2b51c01` | [正式 Release](https://github.com/Seeken-dai/realtime-meeting-assistant-release/releases/tag/v0.1.8) · [验证记录](release/V0.1.8-验证记录.md) |
| V0.1.9 | 2026-09-07 | `0ae00ff` / `6d67c76` | [正式 Release](https://github.com/Seeken-dai/realtime-meeting-assistant-release/releases/tag/v0.1.9) · [验证记录](release/V0.1.9-验证记录.md) |
| V0.1.10 | 2026-12-01 | `5265283` / `52b5f33` | [正式 Release](https://github.com/Seeken-dai/realtime-meeting-assistant-release/releases/tag/v0.1.10) · [验证记录](release/V0.1.10-验证记录.md) |
| V0.1.11 | 2026-12-25 | `759c3fc` / `a666ae3` | [正式 Release](https://github.com/Seeken-dai/realtime-meeting-assistant-release/releases/tag/v0.1.11) · [验证记录](release/V0.1.11-验证记录.md) |
| V0.1.12 | 2026-12-30 | `63d1959` / `6f8bd4a` | [正式 Release](https://github.com/Seeken-dai/realtime-meeting-assistant-release/releases/tag/v0.1.12) · [验证记录](release/V0.1.12-验证记录.md) |
| V0.1.13 | 2026-12-31 | `a2428ab` / `ad9e74d` | [正式 Release](https://github.com/Seeken-dai/realtime-meeting-assistant-release/releases/tag/v0.1.13) · [验证记录](release/V0.1.13-验证记录.md) |

双仓同名版本标签各指向各自发布提交；V0.1.13 发布时已设为 Latest（发布时间 2026-12-31）。发布后的文档整理使用后续提交，不移动正式标签、不替换同版本安装包。本文在两个仓库保持一致，仓库专属入口与隐私边界分别维护。
