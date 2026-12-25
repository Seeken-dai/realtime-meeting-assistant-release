# 评测数据与复现

命令默认从仓库 `poc/` 目录执行，使用项目 `.venv`。模型准备见 [模型说明](../models/README.md)，工程结论和待验范围见 [HANDOFF](../../docs/engineering/HANDOFF.md)。

## 数据与口径

| 内容 | 处理 |
|---|---|
| 匿名 JSON 夹具、目标词示例、协议 | 可跟踪；保持评测输入稳定 |
| 历史 CER/建议报告 | 保留当时规则与样本口径，不直接与不同版本横比 |
| 原始 WAV/MP3、真实标注 Markdown、注册声纹 | 只留本机，不能提交；旧私有历史不向公开仓传播 |
| `real_meeting_runs/`、`speaker_regression_runs/`、`reports/`、`_work*` | 本机输出，已忽略；可能含短上下文，仍需谨慎处理 |

三份 `../docs/` 是虚构知识库评测输入，不是会议助手的产品功能或报价。真实样本只提交匿名 ID、相对时间、必要标签和指标；不提交标题、正文、姓名、录音或凭据。

工程门禁、与参考转写的一致性、人工听感分开记录。单场结果不外推为通用准确率，聚类生成的标签不是独立人工精标。

## 1. CER 与声纹对照

准备本机已授权音频和标注，按标注范围转换；以下占位符替换为实际本地路径，输出不得提交：

```powershell
ffmpeg -i <源音频> -t 7500 -ar 16000 -ac 1 -c:a pcm_s16le eval/_work_16k.wav

# 调用所配置 ASR，可能联网/计费；明确输入、窗口与输出目录
./.venv/Scripts/python.exe eval_asr_accuracy.py `
  --wav eval/_work_16k.wav --md <本地标注.md> `
  --start 10 --minutes 8 --out-dir eval/reports

# 以下为本地模型评测
./.venv/Scripts/python.exe eval_labeled_enroll.py `
  --wav eval/_work_16k.wav --md <本地标注.md> --me <标注中的本人标签>
./.venv/Scripts/python.exe verify_speaker.py --wav eval/_work_16k.wav
./.venv/Scripts/python.exe eval_vad_granularity.py --wav eval/_work_16k.wav
./.venv/Scripts/python.exe diarize_offline.py --wav eval/_work_16k.wav --cluster-th 0.60
```

原 CER 对照窗口为 10～490 秒、约 2408 字，参考 Markdown 本身是转写产物，不能称为人工精标绝对 CER。声纹留出将我的前半段注册、后半段测试；跨信道材料不能替代正式麦克风多段注册验收。会后保留小簇合并，结果定位为粗分加人工修正。

## 2. 真实会议“我/非我”回归

`speaker_regression_20260729_1503.json` 保存 ID、时间、isMe，不含正文或录音；用于防止同一个我被拆分，不证明其他参会者多人分离准确率。输入由工具从本机应用数据读取，输出到 `eval/speaker_regression_runs/`。

```powershell
./.venv/Scripts/python.exe eval_speaker_regression.py run

# 仅在人工确认标签后更新基准；这是写基准操作，不是普通复测
./.venv/Scripts/python.exe eval_speaker_regression.py capture --meeting-id <meeting-id>
```

## 3. 长会、时间轴与三轨

从仓库根目录执行：

```powershell
./scripts/run-real-regression.ps1
./scripts/run-real-regression.ps1 -RequireTripleTrack
```

慢门禁读取本机档案和 WAV 元数据/聚合指标，不调用 ASR/LLM、不复制音频。三轨要求同场 mixed/mic/system 非空、格式一致、时长差 ≤100ms；隔离效果仍需听感复核。旧线上混音不能替代新三轨身份真值。

如需单项，从 `poc/` 执行：

```powershell
./.venv/Scripts/python.exe eval_timeline_axis.py --min-seconds 600 --anchors 15
./.venv/Scripts/python.exe eval_long_meeting.py --min-seconds 2400 --require-count 2
./.venv/Scripts/python.exe eval_hotword_from_db.py --min-seconds 300
```

报告位于 `eval/real_meeting_runs/`；真人单场 90～120 分钟与加速 3 小时测试分开记。历史 7 个已知样本的定位由 `eval_real_meetings.py` 维护，不重复复制录音清单。

## 4. 建议质量与回放

```powershell
# 纯本地评分逻辑
./.venv/Scripts/python.exe -m tests.test_suggestion_quality

# 以下调用配置的服务，不是无网络测试
./.venv/Scripts/python.exe run_suggest.py --case 4
./.venv/Scripts/python.exe suggestion_benchmark.py --provider aliyun --model qwen-turbo --runs 3 --min-pass-rate 0.85
./.venv/Scripts/python.exe replay_meeting.py --wav <会议wav>
```

回放默认按原时长运行；`--no-suggest` 仅关闭建议，仍调用 ASR。加速会改变静默/冷却节奏，不能用来验收建议延迟。模型目录/空载测试、模型生成耗时和端到端展示延迟须区分；历史 evidence 硬校验前后的报告不可直接横比。

## 5. 热词召回

真实短会按 [协议](hotword_recall_protocol.md) 和 [口播脚本](g6-hotword-short-meeting.md) 执行。评分器本地运行、不上传音频；实际短会的 ASR 会联网。

```powershell
./.venv/Scripts/python.exe -m tests.test_hotword_recall
./.venv/Scripts/python.exe eval_hotword_recall.py `
  --terms eval/hotword_targets.example.json `
  --transcript <会议转写.json> --label aliyun-short-YYYYMMDD
```

`loaded` 与 required 词命中是不同检查；明确是否使用 aliases，别名诊断命中不能称为精确字符串命中。客户词表与转写只放被忽略的本地目录，报告在 `eval/reports/`。
