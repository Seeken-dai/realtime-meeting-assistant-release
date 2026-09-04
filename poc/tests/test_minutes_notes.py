"""Exercise the real minutes input flow without calling a model or external service."""
import json
import tempfile
from pathlib import Path
from unittest.mock import patch

import generate_minutes as minutes


def main():
    notes = "# 个人记录\n- [ ] 周五请产品跟进\n交付时间与转写有冲突，待核实"
    calls = []

    class Engine:
        provider = "test"
        model = "test"

        def _call(self, system, prompt):
            calls.append((system, prompt))
            return "# 会议纪要\n## 一句话摘要\n讨论范围 [证据 id=line-1 t=00:00]"

    with tempfile.TemporaryDirectory() as tmp:
        input_path, out_path = Path(tmp) / "input.json", Path(tmp) / "output.json"
        payload = {"title": "笔记测试", "startedAt": 1000, "notesMarkdown": notes,
                   "memoryItems": [{"status": "confirmed", "content": "禁止使用的旧记忆"}],
                   "transcript": [{"id": "line-1", "text": "下周讨论需求范围", "isFinal": True, "at": 1000}]}
        input_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        args = ["generate_minutes", "--input", str(input_path), "--out", str(out_path)]
        with patch("sys.argv", args), patch.object(minutes.providers, "build_kb", return_value=None), patch.object(minutes.providers, "build_llm", return_value=Engine()):
            minutes.main()
        system, prompt = calls[-1]
        assert notes in prompt
        assert "用户会议笔记" in prompt
        assert "禁止使用的旧记忆" not in prompt
        assert "不得伪造转写" in system
        assert "不能视为已完成" in system
        assert "冲突" in system and "待核实" in system
        assert json.loads(input_path.read_text(encoding="utf-8"))["notesMarkdown"] == notes
        payload["transcript"] = []
        input_path.write_text(json.dumps(payload), encoding="utf-8")
        with patch("sys.argv", args):
            try:
                minutes.main()
            except ValueError as error:
                assert "最终转写" in str(error)
            else:
                raise AssertionError("Notes alone must not generate minutes")
    print("ok: notes are supplemental, legacy memories ignored, input preserved, transcript required")


if __name__ == "__main__":
    main()
