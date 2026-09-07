import tempfile
import threading
import types
import wave
from pathlib import Path

import numpy as np

import speaker_me


class FakeExtractor:
    def __init__(self, _config):
        pass


class FakeManager:
    def __init__(self, _dimension):
        self.vectors = []

    def add(self, _name, vectors):
        self.vectors.extend(vectors)


fake_so = types.SimpleNamespace(
    SpeakerEmbeddingExtractor=FakeExtractor,
    SpeakerEmbeddingExtractorConfig=lambda **kwargs: kwargs,
    SpeakerEmbeddingManager=FakeManager,
)


def make_wav(path, value):
    with wave.open(str(path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16000)
        output.writeframes(np.full(16000, value, dtype=np.int16).tobytes())


with tempfile.TemporaryDirectory(prefix="voiceprint-cache-test-") as root:
    root = Path(root)
    sample = root / "sample.wav"
    sample2 = root / "sample2.wav"
    spk_model = root / "speaker.onnx"
    vad_model = root / "vad.onnx"
    cache = root / "cache"
    make_wav(sample, 100)
    make_wav(sample2, 200)
    spk_model.write_bytes(b"speaker-model-v1")
    vad_model.write_bytes(b"vad-model-v1")

    original_so = speaker_me.so
    original_segments = speaker_me._vad_segment_samples
    original_embed = speaker_me._embed_waveform
    calls = []
    try:
        speaker_me.so = fake_so
        speaker_me._vad_segment_samples = lambda _model, samples: [samples]
        speaker_me._embed_waveform = lambda _extractor, samples: np.array(
            [float(np.mean(samples)), 1.0], dtype=np.float32
        )
        _, first, _ = speaker_me.enroll_from_wav(
            sample,
            spk_model=str(spk_model),
            vad_model=str(vad_model),
            cache_dir=str(cache),
            on_timing=lambda *args: calls.append(args),
        )
        assert calls[-1][-1] is False

        speaker_me._vad_segment_samples = lambda *_: (_ for _ in ()).throw(
            AssertionError("cache hit must not rerun VAD")
        )
        calls.clear()
        _, second, _ = speaker_me.enroll_from_wav(
            sample,
            spk_model=str(spk_model),
            vad_model=str(vad_model),
            cache_dir=str(cache),
            on_timing=lambda *args: calls.append(args),
        )
        assert calls[-1][-1] is True
        assert np.allclose(first.vectors, second.vectors, atol=1e-7)

        cached = next(cache.glob("enroll-*.npz"))
        cached.write_bytes(b"corrupt")
        speaker_me._vad_segment_samples = lambda _model, samples: [samples]
        speaker_me.enroll_from_wav(
            sample,
            spk_model=str(spk_model),
            vad_model=str(vad_model),
            cache_dir=str(cache),
        )
        assert speaker_me._read_cached_vectors(str(next(cache.glob("enroll-*.npz"))))

        speaker_me.enroll_from_wav(
            [sample, sample2],
            spk_model=str(spk_model),
            vad_model=str(vad_model),
            cache_dir=str(cache),
        )
        assert len(list(cache.glob("enroll-*.npz"))) == 2
        speaker_me.enroll_from_wav(
            sample2,
            spk_model=str(spk_model),
            vad_model=str(vad_model),
            cache_dir=str(cache),
        )
        assert len(list(cache.glob("enroll-*.npz"))) == 1, "deleted samples must not revive"

        spk_model.write_bytes(b"speaker-model-v2")
        speaker_me.enroll_from_wav(
            sample2,
            spk_model=str(spk_model),
            vad_model=str(vad_model),
            cache_dir=str(cache),
        )
        assert len(list(cache.glob("enroll-*.npz"))) == 1

        target = cache / "enroll-concurrent.npz"
        thread_errors = []
        def concurrent_write(index):
            try:
                speaker_me._write_cached_vectors(
                    str(target), [np.array([float(index), 1.0], dtype=np.float32)]
                )
            except Exception as exc:
                thread_errors.append(exc)

        threads = [
            threading.Thread(
                target=concurrent_write,
                args=(index,),
            )
            for index in range(8)
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        assert not thread_errors, thread_errors
        assert speaker_me._read_cached_vectors(str(target)) is not None
    finally:
        speaker_me.so = original_so
        speaker_me._vad_segment_samples = original_segments
        speaker_me._embed_waveform = original_embed

print("ok: voiceprint cache hit/equivalence/invalidation/corruption/deletion")
