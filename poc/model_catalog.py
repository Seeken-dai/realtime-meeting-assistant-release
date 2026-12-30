"""LLM 模型目录的静态回退项。

供应商如果提供 ``/models`` 目录，运行时应优先使用远端目录；这里的列表只在
目录接口不存在、被网关禁用或网络失败时兜底，不能当作供应商的完整模型清单。
"""


# 各供应商的候选模型名（仅用于动态目录不可用时的连通性回退）。
FALLBACK_MODEL_CANDIDATES = {
    "aliyun": ["qwen-flash", "qwen-turbo", "qwen-plus", "qwen-max"],
    "gemini": ["gemini-3.5-flash-lite", "gemini-3.6-flash"],
    "xfyun-x2-flash": ["spark-x"],
    "deepseek": ["deepseek-flash", "deepseek-v4-pro"],
    "custom": [],
}
