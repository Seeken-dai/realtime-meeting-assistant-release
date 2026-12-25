"""
Unit tests for audio DSP preprocessor (HighPassFilter & AdaptiveGainControl).
"""

from __future__ import annotations

import math
import numpy as np

from audio_dsp import HighPassFilter, AdaptiveGainControl, AudioPreprocessor, Pcm16Downsampler


def test_downsampler_filters_and_preserves_stream_continuity():
    t = np.arange(1600) / 16000
    speech_band = (12000 * np.sin(2 * math.pi * 1000 * t)).astype("<i2").tobytes()
    alias_band = (12000 * np.sin(2 * math.pi * 6000 * t)).astype("<i2").tobytes()
    downsampler = Pcm16Downsampler()
    expected = downsampler.process_pcm(speech_band)
    assert len(expected) == len(speech_band) // 2

    downsampler.reset()
    edges = (0, 2, 640, 1282, len(speech_band))
    streamed = b"".join(
        downsampler.process_pcm(speech_band[start:end])
        for start, end in zip(edges, edges[1:])
    )
    assert streamed == expected

    downsampler.reset()
    high = np.frombuffer(downsampler.process_pcm(alias_band), dtype="<i2")[64:]
    low = np.frombuffer(expected, dtype="<i2")[64:]
    assert np.linalg.norm(low) > 7000 * np.sqrt(low.size)
    assert np.linalg.norm(high) < np.linalg.norm(low) / 30


def test_hpf_dc_and_low_frequency_attenuation():
    sample_rate = 16000
    hpf = HighPassFilter(sample_rate=sample_rate, cutoff_hz=130.0)

    # 1. 测试直流分量 (0 Hz)
    dc_input = np.ones(1600, dtype=np.float64) * 10000.0
    dc_out = hpf.process_samples(dc_input)
    # 经过一段时间响应后，直流输出应衰减至接近 0
    assert abs(dc_out[-100:].mean()) < 50.0

    # 2. 测试 50 Hz 低频空调风噪信号 vs 1000 Hz 语音信号
    hpf.reset()
    t = np.arange(3200) / sample_rate
    # 50 Hz 纯正弦
    f50 = np.sin(2.0 * math.pi * 50.0 * t) * 10000.0
    out50 = hpf.process_samples(f50)
    rms_in_50 = np.sqrt(np.mean(f50[1600:] ** 2))
    rms_out_50 = np.sqrt(np.mean(out50[1600:] ** 2))
    # 50Hz 处于 130Hz 截止频率以下，应有显著衰减 (衰减比例 > 50%)
    assert rms_out_50 < 0.35 * rms_in_50

    # 1000 Hz 语音通带信号
    hpf.reset()
    f1000 = np.sin(2.0 * math.pi * 1000.0 * t) * 10000.0
    out1000 = hpf.process_samples(f1000)
    rms_in_1000 = np.sqrt(np.mean(f1000[1600:] ** 2))
    rms_out_1000 = np.sqrt(np.mean(out1000[1600:] ** 2))
    # 1000Hz 处于通带，幅度应接近 1.0 (保留率 > 98%)
    assert rms_out_1000 > 0.98 * rms_in_1000


def test_hpf_frame_continuity():
    sample_rate = 16000
    frame_size = 640  # 40ms
    n_frames = 5
    total_samples = frame_size * n_frames

    t = np.arange(total_samples) / sample_rate
    sig = (
        np.sin(2.0 * math.pi * 60.0 * t) * 5000.0
        + np.sin(2.0 * math.pi * 400.0 * t) * 5000.0
    )

    # 一次性处理
    hpf1 = HighPassFilter(sample_rate=sample_rate, cutoff_hz=130.0)
    out_all = hpf1.process_samples(sig)

    # 分帧处理
    hpf2 = HighPassFilter(sample_rate=sample_rate, cutoff_hz=130.0)
    out_frames = []
    for f in range(n_frames):
        chunk = sig[f * frame_size : (f + 1) * frame_size]
        out_frames.append(hpf2.process_samples(chunk))
    out_stitched = np.concatenate(out_frames)

    # 分帧有状态处理结果必须与一次性处理完全一致
    assert np.allclose(out_all, out_stitched, atol=1e-10)


def test_agc_noise_floor_protection():
    agc = AdaptiveGainControl(
        sample_rate=16000,
        target_rms=3500.0,
        noise_floor_rms=120.0,
        speech_floor_rms=250.0,
    )

    # 低于 noise_floor 的极微弱白噪/静音 (RMS ~ 50)
    low_noise = (np.random.rand(640) - 0.5) * 100.0
    out = agc.process_samples(low_noise)
    # 底噪增益应保持在 1.0 左右，不被猛烈抬高
    assert agc.current_gain <= 1.05


def test_agc_speech_compensation_and_limiter():
    agc = AdaptiveGainControl(
        sample_rate=16000,
        target_rms=3500.0,
        max_gain_db=10.0,  # ~3.16倍
        noise_floor_rms=120.0,
        speech_floor_rms=250.0,
        release_ms=50.0,  # 测试中快速建立增益
    )

    # 模拟远场微弱人声：RMS 约 800
    t = np.arange(640) / 16000
    weak_speech = np.sin(2.0 * math.pi * 300.0 * t) * 1100.0

    # 连续喂入多帧语音，增益应逐步提升
    for _ in range(10):
        out = agc.process_samples(weak_speech)

    # 增益应明显提升 (大于 2.0 倍)
    assert agc.current_gain > 2.0

    # 模拟突发超大音量 (可能削波)
    loud_speech = np.sin(2.0 * math.pi * 300.0 * t) * 32000.0
    loud_out = agc.process_samples(loud_speech)
    # 限幅器应确保输出不超出 [-32767, 32767]
    assert np.max(loud_out) <= 32767.0
    assert np.min(loud_out) >= -32768.0


def test_audio_preprocessor_switches():
    proc_off = AudioPreprocessor(enable_hpf=False, enable_agc=False)
    pcm_in = (np.ones(640, dtype=np.int16) * 1000).tobytes()
    # 全关时无开销直通
    assert proc_off.process_pcm(pcm_in) == pcm_in

    # 开启 HPF
    proc_hpf = AudioPreprocessor(enable_hpf=True, enable_agc=False)
    out_hpf = proc_hpf.process_pcm(pcm_in)
    assert len(out_hpf) == len(pcm_in)
    # 直流输入经 HPF 会被衰减
    out_arr = np.frombuffer(out_hpf, dtype=np.int16)
    assert abs(out_arr[-1]) < abs(np.frombuffer(pcm_in, dtype=np.int16)[-1])

    # 双开
    proc_all = AudioPreprocessor(enable_hpf=True, enable_agc=True)
    out_all = proc_all.process_pcm(pcm_in)
    assert len(out_all) == len(pcm_in)


if __name__ == "__main__":
    test_downsampler_filters_and_preserves_stream_continuity()
    test_hpf_dc_and_low_frequency_attenuation()
    test_hpf_frame_continuity()
    test_agc_noise_floor_protection()
    test_agc_speech_compensation_and_limiter()
    test_audio_preprocessor_switches()
    print("ALL Audio DSP tests PASSED!")
