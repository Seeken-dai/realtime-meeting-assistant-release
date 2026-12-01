"""实验性 ASR 适配器（火山 / 腾讯 / MiMo）。

这些适配器处于「结构就绪、需真机联调」状态，不作为生产桌面端链路维护：
- 生产链路只使用 xfyun / xfyun-llm / aliyun（见 providers.build_asr）；
- providers 从这里延迟加载本目录适配器，加载失败给出明确提示；
- 请勿把本目录的适配器直接接入 desktop_bridge 的正式会议流程。
"""
