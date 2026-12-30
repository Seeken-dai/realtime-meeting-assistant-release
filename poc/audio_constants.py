"""全局音频采集与录音基础参数（与用户凭据 config.py 解耦）。"""

SAMPLE_RATE = 16000   # 采样率 16kHz
CHANNELS = 1          # 单声道（说话人分离与实时转写统一要求单声道）
FRAME_MS = 40         # 每帧时长（毫秒）
