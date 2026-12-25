"""
音频数字信号处理（DSP）前处理模块（纯 numpy 实现，零外部 C 库依赖）。

包含：
1. HighPassFilter: 二阶 Butterworth 高通滤波器（流式有状态，截断低频空调/机械风噪）
2. AdaptiveGainControl: 平滑动态增益控制与软限幅器（动态补偿远场轻声发言，平衡近远场响度）
3. AudioPreprocessor: 组合调度器
"""

from __future__ import annotations

import math
from typing import Optional, Union
import numpy as np


def low_pass_fir(sample_rate: int, cutoff_hz: float) -> np.ndarray:
    taps = 65
    fc = cutoff_hz / sample_rate
    offsets = np.arange(taps, dtype=np.float64) - (taps - 1) / 2
    kernel = 2 * fc * np.sinc(2 * fc * offsets) * np.kaiser(taps, 8.0)
    return kernel / kernel.sum()


class Pcm16Downsampler:
    """流式将 16 kHz 单声道 PCM 降到 8 kHz。"""

    def __init__(self):
        self._kernel = low_pass_fir(16000, 8000 * 0.46)
        self.reset()

    def reset(self):
        self._history = np.zeros(len(self._kernel) - 1, dtype=np.int16)
        self._phase = 1

    def process_pcm(self, pcm: bytes) -> bytes:
        if not pcm:
            return b""
        samples = np.frombuffer(pcm, dtype="<i2")
        window = np.concatenate((self._history, samples))
        filtered = np.convolve(window, self._kernel, mode="valid")
        downsampled = filtered[self._phase::2]
        self._history = window[-(len(self._kernel) - 1):].copy()
        self._phase = (self._phase - len(samples)) % 2
        return np.clip(np.rint(downsampled), -32768, 32767).astype("<i2").tobytes()


class HighPassFilter:
    """
    二阶 Butterworth 流式数字高通滤波器（Direct Form II Transposed）。

    保持跨帧状态（zi），避免 40ms 分帧边界产生突变阶跃杂音。
    """

    def __init__(self, sample_rate: int = 16000, cutoff_hz: float = 130.0):
        self.sample_rate = int(sample_rate)
        self.cutoff_hz = float(cutoff_hz)

        # 基于 RBJ Biquad 公式计算 2 阶 Butterworth 高通系数
        w0 = 2.0 * math.pi * self.cutoff_hz / self.sample_rate
        cos_w0 = math.cos(w0)
        sin_w0 = math.sin(w0)
        # Butterworth Q = 1 / sqrt(2)
        alpha = sin_w0 / (2.0 * math.sqrt(0.5 * 2.0))

        b0 = (1.0 + cos_w0) / 2.0
        b1 = -(1.0 + cos_w0)
        b2 = (1.0 + cos_w0) / 2.0
        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha

        # 归一化
        self.b0 = b0 / a0
        self.b1 = b1 / a0
        self.b2 = b2 / a0
        self.a1 = a1 / a0
        self.a2 = a2 / a0

        # 流式状态
        self.z1 = 0.0
        self.z2 = 0.0

    def reset(self):
        self.z1 = 0.0
        self.z2 = 0.0

    def process_samples(self, samples: np.ndarray) -> np.ndarray:
        """
        处理 float32 或 int16 numpy 一维采样数组，返回 float64 处理后的信号。

        ⚠️ 实现说明：递推必须逐样本进行（IIR 反馈无法整体向量化），
        但 numpy 标量索引比 Python 原生 float 慢 3-5 倍 —— 因此先 tolist()
        再用原生 float 迭代，运算次序与 IEEE 双精度语义完全不变
        （分帧处理与一次性处理仍逐位一致），长数组可省下大部分纯 Python 开销。
        """
        x = samples.astype(np.float64).tolist()
        y = []
        append = y.append
        b0, b1, b2 = self.b0, self.b1, self.b2
        a1, a2 = self.a1, self.a2
        z1, z2 = self.z1, self.z2
        append = y.append

        for xi in x:
            yi = b0 * xi + z1
            z1 = b1 * xi - a1 * yi + z2
            z2 = b2 * xi - a2 * yi
            append(yi)

        self.z1, self.z2 = z1, z2
        return np.array(y, dtype=np.float64)


class AdaptiveGainControl:
    """
    平滑自适应增益控制（AGC）与防削波软限幅器（Soft Limiter）。

    针对线下会议坐得远的人说话音量小（-35dBFS ~ -22dBFS）进行平滑动态补偿，
    同时保持底噪不被过度放大，且大音量时快速压制防爆音。
    """

    def __init__(
        self,
        sample_rate: int = 16000,
        target_rms: float = 3500.0,      # 目标 RMS 等级（对应约 -19 dBFS）
        max_gain_db: float = 10.0,       # 最大允许放大 10 dB (~3.16倍)
        min_gain_db: float = -3.0,       # 最大允许衰减 3 dB
        noise_floor_rms: float = 120.0,  # 低于此 RMS 视为环境底噪/静音，不放大
        speech_floor_rms: float = 250.0, # 高于此 RMS 确认为语音活动，进入完整 AGC
        attack_ms: float = 20.0,         # 快速压制时间常数（毫秒）
        release_ms: float = 300.0,       # 平滑释放/增益提升时间常数（毫秒）
    ):
        self.sample_rate = int(sample_rate)
        self.target_rms = float(target_rms)
        self.max_gain = float(10.0 ** (max_gain_db / 20.0))
        self.min_gain = float(10.0 ** (min_gain_db / 20.0))
        self.noise_floor = float(noise_floor_rms)
        self.speech_floor = float(speech_floor_rms)

        self.current_gain = 1.0

        # 平滑滤波系数 (按 40ms 帧更新计算)
        frame_sec = 0.040
        self.attack_alpha = math.exp(-frame_sec / max(0.001, attack_ms / 1000.0))
        self.release_alpha = math.exp(-frame_sec / max(0.001, release_ms / 1000.0))

    def reset(self):
        self.current_gain = 1.0

    def process_samples(self, samples: np.ndarray) -> np.ndarray:
        """
        对输入的 float 或 int 一维数组应用平滑 AGC 和软限幅，返回 float64 数组。
        """
        x = samples.astype(np.float64)
        if len(x) == 0:
            return x

        rms = float(np.sqrt(np.mean(x ** 2) + 1e-12))

        # 确定目标增益
        if rms < self.noise_floor:
            # 纯底噪/静音：维持 1.0x 增益（不提升底噪）
            desired_gain = 1.0
        elif rms < self.speech_floor:
            # 过渡区：线性插值增益
            ratio = (rms - self.noise_floor) / max(1.0, self.speech_floor - self.noise_floor)
            full_desired = self.target_rms / max(rms, 1.0)
            full_desired = max(self.min_gain, min(self.max_gain, full_desired))
            desired_gain = 1.0 + ratio * (full_desired - 1.0)
        else:
            # 明确语音活动：按 target_rms 补偿
            raw_gain = self.target_rms / max(rms, 1.0)
            desired_gain = max(self.min_gain, min(self.max_gain, raw_gain))

        # 平滑增益变化（Attack 快，Release 慢）
        if desired_gain < self.current_gain:
            self.current_gain = (
                self.attack_alpha * self.current_gain + (1.0 - self.attack_alpha) * desired_gain
            )
        else:
            self.current_gain = (
                self.release_alpha * self.current_gain + (1.0 - self.release_alpha) * desired_gain
            )

        # 应用增益
        y = x * self.current_gain

        # 软拐点限幅（Soft Limiter）：当信号绝对值 > 28000 时平滑饱和，避免硬切削
        threshold = 28000.0
        limit = 32767.0
        over = np.abs(y) > threshold
        if np.any(over):
            sign = np.sign(y[over])
            mag = np.abs(y[over])
            # 软压缩超过 threshold 的部分
            scale = limit - threshold
            compressed = threshold + scale * np.tanh((mag - threshold) / scale)
            y[over] = sign * compressed

        return y


class AudioPreprocessor:
    """
    音频前处理组合器，将 PCM16 字节流进行高通滤波与自适应增益。
    """

    def __init__(
        self,
        sample_rate: int = 16000,
        enable_hpf: bool = False,
        enable_agc: bool = False,
        hpf_cutoff_hz: float = 130.0,
    ):
        self.sample_rate = int(sample_rate)
        self.enable_hpf = bool(enable_hpf)
        self.enable_agc = bool(enable_agc)
        self.hpf = HighPassFilter(sample_rate, cutoff_hz=hpf_cutoff_hz) if enable_hpf else None
        self.agc = AdaptiveGainControl(sample_rate) if enable_agc else None

    def reset(self):
        if self.hpf:
            self.hpf.reset()
        if self.agc:
            self.agc.reset()

    def process_pcm(self, pcm_bytes: bytes) -> bytes:
        """
        处理输入的 16-bit PCM 小端字节流，返回相同长度的 16-bit PCM 小端字节流。
        """
        if not self.enable_hpf and not self.enable_agc:
            return pcm_bytes

        if not pcm_bytes:
            return pcm_bytes

        samples = np.frombuffer(pcm_bytes, dtype=np.int16)
        if len(samples) == 0:
            return pcm_bytes

        out = samples.astype(np.float64)
        if self.hpf is not None:
            out = self.hpf.process_samples(out)

        if self.agc is not None:
            out = self.agc.process_samples(out)

        pcm16 = np.clip(out, -32768, 32767).astype(np.int16)
        return pcm16.tobytes()
