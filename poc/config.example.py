"""
开发者本机配置模板（可选；桌面端运行时优先读取应用加密存储注入的环境变量）。

    cp config.example.py config.py    # config.py 已在 .gitignore 中忽略

═══════════════════════════════════════════════════════════
架构原则：语音识别（ASR）与建议模型（LLM）完全解耦，可任意组合；
知识库检索固定使用本地 BM25 + 中文字符二元组，零云端 API 依赖。
═══════════════════════════════════════════════════════════
"""

# ╔══════════════════════════════════════════════════════╗
# ║  ① 语音识别服务（ASR）                                ║
# ╚══════════════════════════════════════════════════════╝
ASR_PROVIDER = "aliyun"     # 可选：aliyun（默认）/ xfyun-llm / local

# 识别语种（限制自动识语种串出日文等）。桌面设置页可覆盖；也可设环境变量 ASR_LANG
#   zh     = 中文
#   en     = 英文
#   zh_en  = 中英混用（默认）
# 各家映射（providers._asr_lang_params / asr_aliyun.resolve_aliyun_language_hints）：
#   阿里 paraformer-realtime-v2：language_hints = ['zh'] / ['en'] / ['zh', 'en']
#   阿里 fun-asr-realtime      ：最多 1 个语种提示（zh/en 传单元素，zh_en 省略走自动）
#   阿里 qwen-audio-3.1-*      ：模型自动识别语种（不传 language_hints）
#   讯飞实时转写大模型          ：lang = autodialect / en / autodialect
ASR_LANG = "zh_en"

# 阿里云百炼实时语音识别（无实时说话人分离，靠本地声纹认「我」）
# 控制台 https://bailian.console.aliyun.com/ → API-KEY
ALIYUN_ASR_KEY = ""
# 会后 Paraformer 录音转写可选的北京工作空间专属域名，留空使用北京公共入口。
ALIYUN_ASR_FILE_HOST = ""
# 可选实时模型：
#   - "paraformer-realtime-v2"（默认：实地验证最稳，支持热词与多语种提示）
#   - "fun-asr-realtime"（FunASR 实时语音识别，支持中文与方言）
#   - "qwen-audio-3.1-asr-flash-streaming"（Qwen-Audio 3.1 大模型流式转写）
ALIYUN_ASR_MODEL = "paraformer-realtime-v2"

# 讯飞 实时语音转写【大模型】版（基于星火大模型）
# 控制台 https://console.xfyun.cn/services/new_rta
#   · App ID：开放平台应用 ID
#   · accessKeyId / accessKeySecret：大模型服务页的接口认证信息
# ⚠️ appId 与 accessKeyId 不是同一个；混用会握手 37000 parameter is wrong
XFYUN_LLM_ASR_APP_ID = ""
XFYUN_LLM_ASR_KEY_ID = ""
XFYUN_LLM_ASR_KEY_SECRET = ""


# ╔══════════════════════════════════════════════════════╗
# ║  ② 建议模型服务（LLM）—— 与上面的 ASR 完全独立         ║
# ╚══════════════════════════════════════════════════════╝
# 可选：aliyun（默认）/ gemini / xfyun-x2-flash / deepseek / custom
LLM_PROVIDER = "aliyun"

# 阿里云通义千问（默认模型 qwen-flash；建议与 ALIYUN_ASR_KEY 分开建 Key）
# 控制台 https://bailian.console.aliyun.com/ → API-KEY
ALIYUN_LLM_KEY = ""

# Google Gemini（默认模型 gemini-3.5-flash-lite）
# https://aistudio.google.com/apikey
GEMINI_LLM_KEY = ""

# 讯飞星火 X2-Flash（端点 /agent/v1，模型 spark-x）
# 控制台 https://console.xfyun.cn/ → 星火 X2-Flash → APIPassword
XFYUN_X2_PASSWORD = ""

# DeepSeek（默认模型 deepseek-flash）
# https://platform.deepseek.com/api_keys
DEEPSEEK_LLM_KEY = ""

# 自定义 OpenAI 兼容服务 —— 可指向本地模型或任意兼容网关（Ollama / vLLM / LM Studio / 其它云厂商）
# 例：
#   CUSTOM_LLM_BASE_URL = "http://localhost:11434/v1"
#   CUSTOM_LLM_MODEL    = "qwen2.5:14b"
#   CUSTOM_LLM_KEY      = "ollama"
CUSTOM_LLM_BASE_URL = ""
CUSTOM_LLM_MODEL = ""
CUSTOM_LLM_KEY = ""

LLM_MODEL = None            # 覆盖默认模型名；None = 用供应商默认


# ╔══════════════════════════════════════════════════════╗
# ║  音频参数（默认来自 audio_constants.py，一般无需修改）  ║
# ╚══════════════════════════════════════════════════════╝
SAMPLE_RATE = 16000   # 采样率 16kHz
CHANNELS = 1          # 单声道（说话人分离要求单声道）
FRAME_MS = 40         # 每帧时长（毫秒）
