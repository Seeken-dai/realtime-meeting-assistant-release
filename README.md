# 实时会议话术助手 (Meeting Copilot) 🎙️🤖

维护者与 Agent：打包、同步或发布前请阅读 [发布流程](docs/RELEASING.md)。

<p align="center">
  <img src="https://img.shields.io/badge/Release-v0.1.13-blue.svg" alt="Release v0.1.13">
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-green.svg" alt="Platform">
  <img src="https://img.shields.io/badge/Electron-43.2.0-indigo.svg" alt="Electron">
  <img src="https://img.shields.io/badge/Python-3.10%2B-yellow.svg" alt="Python">
  <img src="https://img.shields.io/badge/License-MIT-orange.svg" alt="License">
</p>

**实时会议话术助手** 是一款专为技术评审、对客沟通、售前谈判及方案答辩打造的高性能桌面 AI 助手。

在会议进行时，它通过系统/麦克风拾音，结合**本地轻量声纹识别（Sherpa-ONNX）**与**高性价比流式语音转写（ASR）**，实时将对话投影为双轨时间轴；当检测到对方提出技术难点、定制边界、商务报价或架构约束时，毫秒级召回本地项目知识库与预设规则，在**桌面悬浮窗**上实时呈现针对性应对策略与标准话术。

---

## ✨ 核心特性

### 1. 🪟 智能桌面悬浮窗（Hover-Freeze 交互与投屏防窥）
* **投屏隐形防窥**：基于 Windows 原生 `WDA_EXCLUDEFROMCAPTURE` 防捕获机制，钉钉/腾讯会议全屏投屏或录屏时悬浮窗自动透明隐形，观众端完全看不到 AI 提示，仅本机可见。
* **双态迷你窗与一键胶囊**：支持在默认轻巧的迷你模式与标准模式之间一键切换；两态均配备「查资料 / 怎么回 / 找遗漏」零打字一键胶囊与全局快捷键（`Ctrl+Alt+1~3`），沉默时不清空上条有效提示。
* **防冲刷阅读**：鼠标移入时自动锁定当前策略建议，新建议在顶栏静默累积，移开后平滑刷新。
* **信任链溯源**：每条建议均标注来源规则或知识库切片，点击可展开查看原文依据。
* **多风格外观**：支持浅灰、半透明毛玻璃、暗黑沉浸风格无缝切换，并支持一键开启/关闭投屏防窥。

### 2. ⚡ 本地声纹区分 + 低成本流式 ASR
* **本地声纹识别「我/对方」**：无需向云厂商购买昂贵的实时声纹分离服务，通过本地 `sherpa-onnx` 提取声纹特征，1:1 高精度识别说话人身份，区分「本人发言」与「对方提问」。
* **极速就绪预热**：会前静默预热 Python 运行时与专有名词 Vocabulary 缓存，实现秒级点击开会。
* **多渠道 ASR 适配**：正式支持阿里云通义百炼（实时流式与离线文件）、讯飞实时语音转写大模型与本地转写模型（Qwen3-ASR / Paraformer 中英流式）自由配置。

### 3. 🧠 实时智能话术与 RAG 知识检索
* **毫秒级意图判断**：实时分析对方提问中的需求陷阱（如“免费改”、“要求实时同步”、“私有化接口对接”）。
* **知识库批量导入**：支持直接从 Windows 资源管理器批量拖拽或递归扫描文件夹（`.md` / `.txt` / `.docx` / `.pdf`），自动建立检索索引。
* **专有名词库同步**：支持行业热词与项目专属词典，自动同步至云端 ASR 热词表，大幅消除生僻词识别错误。

### 4. 📝 会议笔记、纪要与后台任务
* **会议 Markdown 笔记**：每场会议独立保存，会中随手记录细节和待办，会后继续编辑；支持预览、放大编辑、列表/待办插入、复制和 `.md` 导出。
* **自动保存与恢复**：停止输入 500 毫秒后保存，切换页面和正常退出前提交最新内容，失败时保留草稿并提供重试。
* **笔记参与纪要**：生成纪要时参考笔记，不改写原笔记；笔记更新后提示已有纪要可能过期。
* **切页不中断**：会议纪要生成和离线说话人分离在后台执行，完成后通知用户。
* **双轨说话人改派**：会后完整时间轴支持可视化按句/按说话人单独微调与改派。
* **本地存储与按需调用**：录音、声纹向量、笔记和会议数据库保存在本机 `%APPDATA%`。云端 ASR 接收实时音频流；生成建议或纪要时，相应文本材料会发送给用户配置的模型服务。详见[隐私说明](docs/PRIVACY.md)。

---

## 🏗️ 架构概览

```text
麦克风 / 系统音频 ─┬─→ 本地声纹模块 (Sherpa-ONNX VAD + Embedding) ──┐
                  │                                                    ├─→ 时间戳对齐与发言归属
                  └─→ 云端流式 ASR (阿里云 / 讯飞) ────────────────────┘
                                          │
                                          ▼
                                触发规则引擎与 RAG 检索
                                          │
                                          ▼
                                大模型 (Qwen / Gemini / DeepSeek)
                                          │
                                          ▼
                            Electron 桌面交互悬浮窗 (React + TS)
```

---

## 💡 推荐模型与免费 API 额度获取指南

本项目采用「用户自备 API Key」模式。对于日常个人使用，**以下两家服务商均提供充裕的免费额度，无需高额花费即可完全覆盖日常会议需求**：

| 环节 | 推荐模型 / 厂商 | 延迟与性能 | 免费额度说明 | API Key 申请入口 |
|---|---|---|---|---|
| **话术建议 (LLM)** | **Google Gemini**<br>(`gemini-2.5-flash` / `gemini-3.5-flash-lite`) | **首包 ~2.4s**<br>响应极快，话术质量高 | Google AI Studio **长期提供免费层（Free Tier）额度**（15 RPM / 100万+ TPD），完全满足单场会议高频提词。 | [👉 前往 Google AI Studio 申请](https://aistudio.google.com/apikey) |
| **话术建议 (LLM)** | **阿里云百炼**<br>(`qwen-turbo` / `qwen-plus`) | **首包 ~2.6s**<br>中文理解极佳，专有知识对齐好 | 阿里云百炼针对新用户及各系列模型**每月赠送海量免费 Token 额度**（如 Qwen-Turbo 百万 Token 免费）。 | [👉 前往阿里云百炼控制台申请](https://bailian.console.aliyun.com/) |
| **语音识别 (ASR)** | **阿里云 Paraformer**<br>(`paraformer-realtime-v2`) | **流式识别底座**<br>支持专有名词热词表同步 | 开通即赠送免费测试体验包；后续计费仅 **0.288 元/小时**（一场 1 小时的会议成本不足 0.3 元）。 | [👉 前往阿里云百炼获取 Key](https://bailian.console.aliyun.com/) |
| **话术建议 (备选)** | **智谱 GLM** (`glm-4-flash`) / **DeepSeek** | 成本极低 / 长期免费 | 智谱开放平台 `glm-4-flash` 模型长期免费开放调用；DeepSeek 提供超高性价比。 | [智谱开放平台](https://open.bigmodel.cn/) · [DeepSeek](https://platform.deepseek.com/) |

> 🌟 **新手黄金搭配推荐**：
> 1. **语音识别 (ASR)**：使用「阿里云百炼」Paraformer-realtime-v2（单 Key 搞定转写与 Qwen 建议）。
> 2. **话术建议 (LLM)**：首选「Google Gemini 3.5 Lite / 2.5 Flash」或「阿里云 Qwen-Turbo」，享受毫秒级延迟与零门槛免费额度。

---

## 🚀 快速开始

### 方式一：下载开箱即用的安装包 (Windows)

访问 [Releases 页面](../../releases) 下载最新版本的安装程序：
* `realtime-meeting-assistant-V0.1.13-x64.exe`
* 本地构建产物位于 `release/V0.1.13/`，附 `SHA256SUMS.txt`，安装前可核对文件校验值。

下载后直接双击安装，并在应用的【设置】页面填入你的大模型与 ASR API Key 即可使用。

---

### 方式二：从源码构建

#### 环境要求
1. **Node.js**: 22.22 或更高版本（存储测试使用内置 `node:sqlite`）
2. **Python**: 3.11 (Windows 64-bit)

#### 1. 克隆代码
```powershell
git clone https://github.com/Seeken-dai/realtime-meeting-assistant-release.git
cd realtime-meeting-assistant-release
```

#### 2. 配置 Python 依赖与本地模型
```powershell
cd poc
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# 下载本地声纹与 VAD 模型（约 50MB）
# 具体步骤详见 poc/models/README.md
```

#### 3. 运行桌面客户端
```powershell
cd ../app
npm install
npm run dev
```

#### 4. 打包分发安装包
```powershell
# 在根目录下执行打包脚本
cd ..
.\package.ps1
```
打包产物将自动输出至 `release/V0.1.12/` 目录。

---

## 📖 详细文档

* 📘 [用户使用手册](docs/USER_GUIDE.md)：ASR/LLM 密钥配置、声纹注册指南、悬浮窗操作秘籍。
* 📐 [系统架构设计](docs/ARCHITECTURE.md)：双轨音频采集、桥接协议、说话人区分算法与状态机。
* ❓ [常见问题解答 (FAQ)](docs/FAQ.md)：收音调优、云厂商计费比较、快捷键冲突。
* 🔒 [隐私与数据安全说明](docs/PRIVACY.md)：本地安全存储机制与传输策略。
* 🆕 [V0.1.12 发布说明](docs/release/V0.1.12-发布说明.md)：桌面端现代化重构、流式出卡与意图感知建议、三层会中记忆与悬浮窗体验升级。
* 📜 [版本更新日志](CHANGELOG.md)：从 v0.1.0 到 v0.1.12 的完整演进历程。

---

## 🤝 参与贡献

欢迎提交 Issue 和 Pull Request！请查阅 [贡献指南](.github/CONTRIBUTING.md) 了解开发规范。

---

## 📄 开源协议

本项目基于 [MIT 协议](LICENSE) 开源。
