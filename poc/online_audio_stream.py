"""Windows 线上会议双通道音频源。

麦克风仍用已验证稳定的 sounddevice/MME；系统播放使用
PyAudioWPatch 的 WASAPI loopback。对上层固定输出 16kHz 单声道 PCM：
  (混音录音, 麦克风/我, 系统播放/对方)
"""

import queue
import threading
import time

import numpy as np

from mic_stream import MicStream

try:
    import pyaudiowpatch as pyaudio
except ImportError:  # pragma: no cover - 由运行时给出可操作错误
    pyaudio = None


class MicrophoneStreamError(RuntimeError):
    """线上模式的麦克风通道无法启动或中途失效。"""


class SystemAudioStreamError(RuntimeError):
    """线上模式的 Windows WASAPI 回环通道无法启动或中途失效。"""


def default_loopback_info():
    if pyaudio is None:
        raise RuntimeError("线上会议缺少 PyAudioWPatch，请重新安装项目依赖")
    audio = pyaudio.PyAudio()
    try:
        info = audio.get_default_wasapi_loopback()
        return {
            "index": int(info["index"]),
            "name": str(info["name"]),
            "channels": int(info["maxInputChannels"]),
            "sampleRate": int(info["defaultSampleRate"]),
        }
    finally:
        audio.terminate()


class SystemLoopbackStream:
    def __init__(self, sample_rate=16000, frame_ms=40):
        self.sample_rate = int(sample_rate)
        self.frame_ms = int(frame_ms)
        self.output_samples = int(self.sample_rate * self.frame_ms / 1000)
        self._audio = None
        self._stream = None
        self._native_rate = 0
        self._channels = 0
        self._native_samples = 0
        self.info = None
        # 紧凑传递队列：真正的缓冲与整形统一由 OnlineMeetingStream 维护，
        # 这里只做 WASAPI 回调线程 → 泵线程的一手交接。
        self._frames_q = queue.Queue(maxsize=4)
        self._stop = threading.Event()
        # 重采样状态（__enter__ 时重置）：抗混叠 FIR 的历史窗口、
        # 已滤波样本的待消费区、以及跨帧连续的输出相位。
        self._lpf_kernel = None
        self._lpf_hist = np.zeros(0, dtype=np.float64)
        self._pend = np.zeros(0, dtype=np.float64)
        self._pend_start = 0
        self._out_pos = 0.0

    def _reset_resampler(self):
        self._lpf_hist = np.zeros(0, dtype=np.float64)
        self._pend = np.zeros(0, dtype=np.float64)
        self._pend_start = 0
        self._out_pos = 0.0

    def _build_lpf_kernel(self):
        """窗口法（Kaiser β=8）低通 FIR：截止 ~7.5kHz，挡住降采样后的镜像混叠。

        48k→16k 直接抽点会把 8k 以上的能量折回语音频段（金属感/齿音失真），
        必须先滤后抽。65 阶在 48kHz 下的过渡带约 2kHz，语音频段（<6kHz）无损失。
        """
        taps = 65
        cutoff = min(7500.0, self.sample_rate * 0.46)
        fc = cutoff / self._native_rate
        m = np.arange(taps, dtype=np.float64) - (taps - 1) / 2.0
        kernel = 2.0 * fc * np.sinc(2.0 * fc * m) * np.kaiser(taps, 8.0)
        return kernel / kernel.sum()

    def _low_pass(self, mono):
        """跨帧有状态 FIR：保留上一帧末尾 taps-1 个输入样本做重叠，无缝拼接。"""
        hist = self._lpf_hist
        if len(hist):
            x = np.concatenate([hist, mono])
        else:
            x = mono
        filt = np.convolve(x, self._lpf_kernel, mode="valid")
        keep = len(self._lpf_kernel) - 1
        if len(x) >= keep:
            self._lpf_hist = x[-keep:].copy()
        else:
            self._lpf_hist = x.copy()
        return filt

    def _decimate(self, filt):
        """按精确步长 ratio 在已滤波样本上跨帧插值，帧边界零相位跳变。

        旧实现 np.linspace(0, len(mono)-1, output) 每帧各自映射一次，
        步长与真实 ratio 失配，帧边界出现 25Hz 的周期性相位跳变；
        这里维护全局采样位置相位累加器，输出序列与按整段重采样等价。
        """
        if len(filt):
            self._pend = np.concatenate([self._pend, filt])
        avail = len(self._pend)
        if avail <= 0:
            return None
        ratio = self._native_rate / self.sample_rate
        pos = self._out_pos + ratio * np.arange(self.output_samples, dtype=np.float64)
        i0 = np.floor(pos).astype(np.int64)
        frac = pos - i0
        last = avail - 1
        idx0 = np.clip(i0 - self._pend_start, 0, last)
        idx1 = np.clip(idx0 + 1, 0, last)
        out = self._pend[idx0] * (1.0 - frac) + self._pend[idx1] * frac
        # 消费掉已用过的样本（保留 i0 末位对应的样本给下一帧的小数插值）
        consume = int(i0[-1]) - self._pend_start
        if consume > 0:
            self._pend = self._pend[consume:]
            self._pend_start += consume
        elif -consume > self._native_samples * 4:
            # 防御：极端积压时丢弃陈旧待消费区（正常播放节奏不会触发）
            drop = -consume - self._native_samples
            self._pend = self._pend[drop:]
            self._pend_start += drop
        self._out_pos = float(pos[-1] + ratio)
        return out

    def _convert_frame(self, raw):
        samples = np.frombuffer(raw, dtype=np.int16)
        usable = len(samples) - (len(samples) % self._channels)
        if usable <= 0:
            return bytes(self.output_samples * 2)
        mono = samples[:usable].reshape(-1, self._channels).mean(axis=1)
        ratio = self._native_rate / self.sample_rate
        if ratio == 1.0 and len(mono) == self.output_samples:
            return np.clip(mono, -32768, 32767).astype(np.int16).tobytes()
        if ratio > 1.0:
            mono = self._low_pass(mono)
        out = self._decimate(mono)
        if out is None:
            return bytes(self.output_samples * 2)
        return np.clip(out, -32768, 32767).astype(np.int16).tobytes()

    def _callback(self, in_data, _frame_count, _time_info, _status_flags):
        if self._stop.is_set():
            return (None, pyaudio.paComplete)
        pcm = self._convert_frame(in_data or b"")
        OnlineMeetingStream._put_latest(self._frames_q, pcm)
        return (None, pyaudio.paContinue)

    def __enter__(self):
        if pyaudio is None:
            raise RuntimeError("线上会议缺少 PyAudioWPatch，请重新安装项目依赖")
        self._audio = pyaudio.PyAudio()
        device = self._audio.get_default_wasapi_loopback()
        self._native_rate = int(device["defaultSampleRate"])
        self._channels = max(1, int(device["maxInputChannels"]))
        self._native_samples = int(self._native_rate * self.frame_ms / 1000)
        self.info = {
            "index": int(device["index"]),
            "name": str(device["name"]),
            "channels": self._channels,
            "sampleRate": self._native_rate,
        }
        self._reset_resampler()
        self._lpf_kernel = (
            self._build_lpf_kernel() if self._native_rate > self.sample_rate else None
        )
        self._stream = self._audio.open(
            format=pyaudio.paInt16,
            channels=self._channels,
            rate=self._native_rate,
            input=True,
            input_device_index=int(device["index"]),
            frames_per_buffer=self._native_samples,
            stream_callback=self._callback,
            start=False,
        )
        self._stop.clear()
        self._stream.start_stream()
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self._stop.set()
        if self._stream is not None:
            try:
                if self._stream.is_active():
                    self._stream.stop_stream()
            finally:
                self._stream.close()
            self._stream = None
        if self._audio is not None:
            self._audio.terminate()
            self._audio = None

    def frames(self):
        timeout = max(0.1, self.frame_ms / 1000.0 * 2)
        while self._stream is not None and not self._stop.is_set():
            try:
                yield self._frames_q.get(timeout=timeout)
            except queue.Empty:
                continue


class OnlineMeetingStream:
    """把两个实时源对齐为固定 40ms 帧，并生成兼容旧回放的单声道混音。"""

    def __init__(
        self,
        sample_rate=16000,
        channels=1,
        frame_ms=40,
        device=None,
        mic_source=None,
        system_source=None,
        enable_hpf=False,
        enable_agc=False,
    ):
        self.sample_rate = int(sample_rate)
        self.frame_ms = int(frame_ms)
        self.frame_samples = int(self.sample_rate * self.frame_ms / 1000)
        self.frame_bytes = self.frame_samples * 2
        self.mic = mic_source or MicStream(
            sample_rate=sample_rate,
            channels=channels,
            frame_ms=frame_ms,
            device=device,
            enable_hpf=enable_hpf,
            enable_agc=enable_agc,
        )
        self.system = system_source or SystemLoopbackStream(
            sample_rate=sample_rate,
            frame_ms=frame_ms,
        )
        self._mic_q = queue.Queue(maxsize=8)
        self._system_q = queue.Queue(maxsize=8)
        self._stop = threading.Event()
        self.loopback_info = None
        self._source_lock = threading.Lock()
        self._runtime_errors = {}
        self._dead_channels = set()
        self._threads = []
        self._quality_frames = 0
        self._mic_active_frames = 0
        self._system_active_frames = 0
        self._system_silence_reported = False
        # 最近一次收到真实系统帧的单调时刻（泵线程持续刷新）。
        self._last_system_frame_at = 0.0
        # 系统帧积压吸收水位（帧数）。0 = 关闭。测试可用大值禁用。
        self._system_backlog_limit = 4
        self._system_absorbed_frames = 0

    # Windows 回调线程的调度抖动窗口：若距上一条真实系统帧不足该时长，
    # 说明系统正在连续播放，只是回调晚到了几毫秒 —— 值得短暂等一下真实帧，
    # 而不是在连续语音正中间硬塞 40ms 纯零帧。超过该时长则判定 WASAPI
    # 真的没有播放声（不触发回调），立即零等待返回静音，不拖慢 40ms 节拍。
    SYSTEM_GAP_GRACE_SEC = 0.08
    SYSTEM_JITTER_WAIT_SEC = 0.012

    @staticmethod
    def _put_latest(target, pcm):
        try:
            target.put_nowait(pcm)
        except queue.Full:
            try:
                target.get_nowait()
            except queue.Empty:
                pass
            target.put_nowait(pcm)

    def _record_runtime_error(self, channel, error_type, message):
        """记住一次运行中断，并让调用方继续消费等长静音帧。"""
        with self._source_lock:
            if channel in self._runtime_errors:
                return
            self._runtime_errors[channel] = {
                "channel": channel,
                "stage": "system_audio" if channel == "system" else "microphone",
                "message": str(message) or f"{channel} 音频源已停止",
            }
            self._dead_channels.add(channel)

    def _check_signal_quality(self, mic, system):
        """Warn when the selected loopback endpoint is clearly not carrying audio."""
        self._quality_frames += 1
        if float(np.abs(mic).mean()) >= 20:
            self._mic_active_frames += 1
        if float(np.abs(system).mean()) >= 20:
            self._system_active_frames += 1
        minimum_frames = max(1, int(60_000 / self.frame_ms))
        if self._system_silence_reported or self._quality_frames < minimum_frames:
            return
        mic_ratio = self._mic_active_frames / self._quality_frames
        system_ratio = self._system_active_frames / self._quality_frames
        if mic_ratio < 0.05 or system_ratio > 0.01:
            return
        self._system_silence_reported = True
        with self._source_lock:
            self._runtime_errors["system_silence"] = {
                "channel": "system",
                "stage": "system_audio",
                "message": (
                    "系统回环已连续 60 秒几乎静音；请确认会议声音正在通过"
                    "当前 Windows 默认输出设备播放"
                ),
            }

    def _pump(self, source, target, error_type, channel):
        try:
            for pcm in source.frames():
                if self._stop.is_set():
                    break
                if channel == "system":
                    # 泵线程持续刷新「最近收到真实系统帧」时刻，供
                    # frames() 区分「回调微抖动」与「WASAPI 真无播放」。
                    self._last_system_frame_at = time.monotonic()
                self._put_latest(target, pcm)
        except Exception as exc:
            if not self._stop.is_set():
                self._record_runtime_error(channel, error_type, str(exc))
                # 唤醒等待中的 _next；它会把这一路切成静音，而不是
                # 让另一条仍然正常的物理通道一起被杀掉。
                self._put_latest(target, error_type(str(exc)))
        else:
            if not self._stop.is_set():
                message = "系统回环音频源已停止" if channel == "system" else "麦克风音频源已停止"
                self._record_runtime_error(channel, error_type, message)
                self._put_latest(target, error_type(message))

    def __enter__(self):
        try:
            self.mic.__enter__()
        except Exception as exc:
            raise MicrophoneStreamError(str(exc)) from exc
        try:
            self.system.__enter__()
        except Exception as exc:
            self.mic.__exit__(None, None, None)
            raise SystemAudioStreamError(str(exc)) from exc
        self.loopback_info = self.system.info
        self._last_system_frame_at = time.monotonic()
        mic_thread = threading.Thread(
            target=self._pump,
            args=(self.mic, self._mic_q, MicrophoneStreamError, "microphone"),
            daemon=True,
            name="meeting-microphone-pump",
        )
        system_thread = threading.Thread(
            target=self._pump,
            args=(self.system, self._system_q, SystemAudioStreamError, "system"),
            daemon=True,
            name="meeting-system-loopback-pump",
        )
        self._threads = [mic_thread, system_thread]
        for thread in self._threads:
            thread.start()
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        # PyAudioWPatch 的 WASAPI read 仍在运行时直接 close/terminate，Windows
        # 有概率在 AUDIOSES.DLL 内触发 0xc0000005。先让两个 pump 在仍然有效的
        # stream 上自然越过当前 40ms read 并退出，再释放原生音频对象。
        self._stop.set()
        join_timeout = max(1.0, self.frame_ms / 1000.0 * 10)
        for thread in self._threads:
            thread.join(timeout=join_timeout)
        self.system.__exit__(exc_type, exc_val, exc_tb)
        self.mic.__exit__(exc_type, exc_val, exc_tb)
        for thread in self._threads:
            if thread.is_alive():
                thread.join(timeout=0.25)
        self._threads = []

    def _next(self, target, channel, timeout=None):
        wait_seconds = (
            max(0.0, float(timeout))
            if timeout is not None
            else max(self.frame_ms / 1000.0, 0.04)
        )
        try:
            if wait_seconds <= 0:
                item = target.get_nowait()
            else:
                item = target.get(timeout=wait_seconds)
        except queue.Empty:
            return bytes(self.frame_bytes)
        if isinstance(item, Exception):
            error_type = (
                MicrophoneStreamError
                if channel == "microphone"
                else SystemAudioStreamError
            )
            self._record_runtime_error(channel, error_type, str(item))
            return bytes(self.frame_bytes)
        if len(item) != self.frame_bytes:
            error_type = (
                MicrophoneStreamError
                if channel == "microphone"
                else SystemAudioStreamError
            )
            self._record_runtime_error(
                channel,
                error_type,
                f"{channel} 音频帧长度异常，已切换为静音",
            )
            return bytes(self.frame_bytes)
        return item

    def _validate_system_frame(self, item):
        """校验一条系统帧；异常/长度不符按运行中断上报并回静音。"""
        if isinstance(item, Exception):
            self._record_runtime_error("system", SystemAudioStreamError, str(item))
            return None
        if len(item) != self.frame_bytes:
            self._record_runtime_error(
                "system",
                SystemAudioStreamError,
                "system 音频帧长度异常，已切换为静音",
            )
            return None
        return item

    def _next_system(self):
        """取一条系统回环帧，绝不拖慢 40ms 录音节拍，也不硬塞无谓的零帧。

        - 队列有帧：直接消费；
        - 队列空但距上一条真实系统帧 < 0.08s（连续播放中的回调微抖动）：
          最多等 12ms 拿刚到达的真实帧，等不到才补一条静音；
        - 距上一条真实系统帧 ≥ 0.08s：WASAPI 真无播放声、不触发回调，
          立即零等待返回静音；
        - 积压超过水位（时钟快于消费）：一次吃两帧做平滑重采样压回一帧，
          而不是整块丢掉 40ms 真实语音。
        """
        item = None
        try:
            item = self._system_q.get_nowait()
        except queue.Empty:
            pass
        if item is None:
            if (
                self._last_system_frame_at > 0.0
                and time.monotonic() - self._last_system_frame_at
                < self.SYSTEM_GAP_GRACE_SEC
            ):
                try:
                    item = self._system_q.get(timeout=self.SYSTEM_JITTER_WAIT_SEC)
                except queue.Empty:
                    return bytes(self.frame_bytes)
            else:
                return bytes(self.frame_bytes)
        pcm = self._validate_system_frame(item)
        if pcm is None:
            return bytes(self.frame_bytes)
        if (
            self._system_backlog_limit > 0
            and self._system_q.qsize() >= self._system_backlog_limit
        ):
            # 时钟漂移平滑吸收：两帧 80ms 压回一帧 40ms（相邻样本对平均 =
            # 2 抽头低通 + 2:1 抽取），避免靠 _put_latest 硬丢整帧语音。
            try:
                second = self._system_q.get_nowait()
            except queue.Empty:
                second = None
            merged = self._validate_system_frame(second) if second is not None else None
            if merged is not None:
                # 两帧 80ms 压回一帧 40ms：相邻样本对平均（2 抽头低通 + 2:1
                # 时间压缩），比直接丢掉一整帧 40ms 语音平滑得多。
                pair = (
                    np.frombuffer(pcm + merged, dtype=np.int16)
                    .astype(np.float64)
                    .reshape(-1, 2)
                    .mean(axis=1)
                )
                pcm = (
                    np.clip(np.rint(pair), -32768, 32767)
                    .astype(np.int16)
                    .tobytes()
                )
                self._system_absorbed_frames += 1
        return pcm

    def drain_runtime_errors(self):
        """返回尚未上报给桌面端的运行时音频源错误。"""
        with self._source_lock:
            errors = list(self._runtime_errors.values())
            self._runtime_errors.clear()
            return errors

    def source_status(self):
        """返回两路物理源是否仍在产出，供 ended 事件留痕。"""
        with self._source_lock:
            return {
                "microphone": {
                    "ok": "microphone" not in self._dead_channels,
                    "degraded": "microphone" in self._dead_channels,
                },
                "system": {
                    "ok": "system" not in self._dead_channels,
                    "degraded": "system" in self._dead_channels,
                },
            }

    def frames(self):
        while not self._stop.is_set():
            # 两路共享一个 frame 周期的等待预算。旧实现会对 mic/system 各等
            # 80ms；任一路（常见是没有播放声的 WASAPI loopback）不产帧时，
            # 40ms 录音会被拖成 80–160ms，采集队列随即丢掉大半真实音频。
            mic_pcm = self._next(
                self._mic_q,
                "microphone",
                timeout=self.frame_ms / 1000.0,
            )
            # 麦克风是稳定的实时节拍源。系统回环的取帧策略见 _next_system：
            # 连续播放中的回调微抖动最多多等 12ms 抓真实帧，真无播放声时
            # 零等待补静音，绝不会把 40ms 节拍拖成 80–160ms。
            system_pcm = self._next_system()
            mic = np.frombuffer(mic_pcm, dtype=np.int16).astype(np.int32)
            system = np.frombuffer(system_pcm, dtype=np.int16).astype(np.int32)
            self._check_signal_quality(mic, system)
            # 各留 6dB 余量，避免两路同时讲话时削波。
            mixed = np.clip((mic + system) // 2, -32768, 32767).astype(np.int16)
            yield mixed.tobytes(), mic_pcm, system_pcm
            time.sleep(0)
