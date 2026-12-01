"""知识文档统一解析层：md/txt/docx/pdf → 带标题的 Markdown 文本。

关键能力：
  - extract_document(path, max_chars=0)：max_chars > 0 时提前短路，
    用于导入探活（如 Electron 传 --max-chars 1 校验可读性），
    不必把 50 页扫描 PDF 的 OCR 全部跑完。
  - PDF 按页混合提取：pdfplumber 逐页提文本，有效字符 < 20 的页
    按需渲染 + RapidOCR 补齐（单文件最多 OCR 前 MAX_OCR_PAGES 页）。
  - OCR 引擎进程级单例，避免同进程重复初始化 ONNX 模型。
"""

import argparse
import json
import os
import re
import sys

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

_SUPPORTED = {".md", ".txt", ".docx", ".pdf"}
_MAX_FILE_BYTES = 50 * 1024 * 1024

# 单页文本层"有效非空白字符"低于该值时，视为扫描/空白页，尝试 OCR 补齐
_MIN_PAGE_TEXT_CHARS = 20
# 单个 PDF 最多对前 N 个空白/扫描页执行 OCR，防止超大扫描画册卡死内存
MAX_OCR_PAGES = 30

_RAPID_OCR_INSTANCE = None


class DocumentExtractionError(RuntimeError):
    pass


def _clean_text(value):
    text = str(value or "").replace("\x00", "")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _valid_char_count(text):
    """有效非空白字符数（判断页面是否为扫描/空白页用）。"""
    return len(re.sub(r"\s+", "", str(text or "")))


def _positive_limit(max_chars):
    try:
        return max(0, int(max_chars or 0))
    except (TypeError, ValueError):
        return 0


def _read_plain(path, max_chars=0):
    raw = open(path, "rb").read()
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise DocumentExtractionError("文本编码无法识别，请另存为 UTF-8 后重试")
    limit = _positive_limit(max_chars)
    if limit:
        text = text[: limit * 2]
    return text


def _paragraph_markdown(paragraph):
    text = _clean_text(paragraph.text)
    if not text:
        return ""
    style_name = str(getattr(paragraph.style, "name", "") or "")
    match = re.search(r"(?:Heading|标题)\s*([1-6])", style_name, re.I)
    if match:
        return f"{'#' * int(match.group(1))} {text}"
    if "List" in style_name or "列表" in style_name:
        return f"- {text}"
    return text


def _table_markdown(table):
    rows = []
    for row in table.rows:
        values = [
            _clean_text(cell.text).replace("|", "\\|").replace("\n", "<br>")
            for cell in row.cells
        ]
        if any(values):
            rows.append(values)
    if not rows:
        return ""
    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    lines = [
        "| " + " | ".join(rows[0]) + " |",
        "| " + " | ".join(["---"] * width) + " |",
    ]
    lines.extend("| " + " | ".join(row) + " |" for row in rows[1:])
    return "\n".join(lines)


def _read_docx(path, max_chars=0):
    try:
        from docx import Document
        from docx.table import Table
        from docx.text.paragraph import Paragraph
    except ImportError as exc:
        raise DocumentExtractionError(
            "缺少 python-docx，请重新安装项目依赖"
        ) from exc
    try:
        document = Document(path)
    except Exception as exc:
        raise DocumentExtractionError(f"Word 文档无法打开：{exc}") from exc
    limit = _positive_limit(max_chars)
    blocks = []
    collected = 0
    for item in document.iter_inner_content():
        if isinstance(item, Paragraph):
            rendered = _paragraph_markdown(item)
        elif isinstance(item, Table):
            rendered = _table_markdown(item)
        else:
            rendered = ""
        if rendered:
            blocks.append(rendered)
            collected += _valid_char_count(rendered)
            if limit and collected >= limit:
                # 探活短路：可读性已确认，立即停止遍历后续内容
                break
    text = "\n\n".join(blocks)
    if not _clean_text(text):
        raise DocumentExtractionError(
            "Word 文档没有可提取文字；图片、文本框或扫描内容暂不支持"
        )
    return text, {"pageCount": None}


def _get_rapidocr():
    """进程级 OCR 单例：同一进程只初始化一次 ONNX 模型。"""
    global _RAPID_OCR_INSTANCE
    try:
        from rapidocr_onnxruntime import RapidOCR
    except ImportError as exc:
        raise DocumentExtractionError(
            "PDF 含扫描/空白页需要 OCR，且未安装 OCR 支持模块"
        ) from exc
    if _RAPID_OCR_INSTANCE is None:
        _RAPID_OCR_INSTANCE = RapidOCR()
    return _RAPID_OCR_INSTANCE


def _render_page_for_ocr(doc, index):
    """用 pypdfium2 渲染第 index（1-based）页为位图。"""
    page = doc[index - 1]
    return page.render(scale=1.5).to_numpy()


def _ocr_bitmap(ocr, bitmap):
    result, _ = ocr(bitmap)
    if not result:
        return ""
    lines = [
        line[1] for line in result if line and len(line) > 1 and line[1]
    ]
    return _clean_text("\n".join(lines))


def _pdfium_page_count(path):
    try:
        import pypdfium2 as pdfium
    except ImportError as exc:
        raise DocumentExtractionError(
            "缺少 pypdfium2，请重新安装项目依赖"
        ) from exc
    try:
        with pdfium.PdfDocument(path) as pdf:
            return len(pdf)
    except Exception as exc:
        raise DocumentExtractionError(
            f"PDF 无法打开（可能已损坏或加密）：{exc}"
        ) from exc


def _read_pdf(path, max_chars=0):
    """PDF 按页混合提取：文本层为主，弱文本页按需 OCR 补齐。

    ⚠️ 旧实现只看整本 PDF 总字数 < 15 才走整本 OCR —— 带 15 字封面/水印的
    50 页扫描件会漏识后 49 页；且裸 ``except Exception: pass`` 会静默吞掉
    损坏/加密 PDF 的错误。现在改为：
      1. pdfplumber 逐页提取文本；
      2. 打开失败且 pypdfium2 也打不开 → 抛出明确的 DocumentExtractionError；
      3. 有效非空白字符 < 20 的页面按页渲染 + RapidOCR 补齐
        （最多前 MAX_OCR_PAGES 页，超出附注提示）。
    """
    try:
        import pdfplumber
    except ImportError as exc:
        raise DocumentExtractionError(
            "缺少 pdfplumber，请重新安装项目依赖"
        ) from exc

    limit = _positive_limit(max_chars)
    pages = []            # [(index, text)] 文本层结果
    page_count = 0
    open_error = None
    try:
        with pdfplumber.open(path) as pdf:
            page_count = len(pdf.pages)
            for index, page in enumerate(pdf.pages, start=1):
                try:
                    text = _clean_text(
                        page.extract_text(x_tolerance=2, y_tolerance=3) or ""
                    )
                except Exception:
                    text = ""
                pages.append((index, text))
                if limit:
                    total = sum(
                        _valid_char_count(t) for _, t in pages
                    )
                    if total >= limit:
                        break
    except DocumentExtractionError:
        raise
    except Exception as exc:
        open_error = exc

    def merged_text(filled):
        merged = []
        for index, text in pages:
            text = filled.get(index, text)
            if text:
                merged.append(f"## 第 {index} 页\n\n{text}")
        return "\n\n".join(merged)

    if open_error is not None and not pages:
        # pdfplumber 打不开（可能加密/损坏）：至少确认 pypdfium2 能否打开，
        # 两者都失败才抛出明确的损坏/加密错误。
        page_count = _pdfium_page_count(path)
        pages = [(index, "") for index in range(1, page_count + 1)]

    weak_pages = [
        index for index, text in pages
        if _valid_char_count(text) < _MIN_PAGE_TEXT_CHARS
    ]

    filled = {}
    ocr_used = False
    ocr_attempts = 0
    ocr_skipped = 0
    if weak_pages and page_count:
        try:
            import pypdfium2 as pdfium
            ocr = _get_rapidocr()
        except Exception:
            # 缺 OCR 依赖：保留已有文本层结果，最后由"无任何文本"分支兜底
            ocr = None
        if ocr is not None:
            try:
                with pdfium.PdfDocument(path) as doc:
                    for index in weak_pages:
                        if ocr_attempts >= MAX_OCR_PAGES:
                            ocr_skipped = len(weak_pages) - ocr_attempts
                            break
                        bitmap = _render_page_for_ocr(doc, index)
                        page_text = _ocr_bitmap(ocr, bitmap)
                        ocr_attempts += 1
                        if page_text:
                            filled[index] = page_text
                            ocr_used = True
                        if limit:
                            total = sum(
                                _valid_char_count(filled.get(i, t))
                                for i, t in pages
                            )
                            if total >= limit:
                                break
            except Exception:
                # 单页渲染/识别异常不拖垮整本提取
                pass

    text = merged_text(filled)
    if ocr_skipped:
        text += (
            f"\n\n[提示] 该 PDF 另有 {ocr_skipped} 页扫描/空白页未逐一识别"
            f"（已达单文件前 {MAX_OCR_PAGES} 页 OCR 上限）。"
        )

    if not _clean_text(text):
        if open_error is not None:
            raise DocumentExtractionError(
                f"PDF 无法打开（可能已损坏或加密）：{open_error}"
            )
        raise DocumentExtractionError(
            "PDF 没有可提取的文本层（设计稿转曲或纯图片），"
            "且 OCR 未能识别出有效文字"
        )
    return text, {"pageCount": page_count, "ocr": ocr_used}


def extract_document(path, max_chars=0):
    path = os.path.abspath(str(path))
    if not os.path.isfile(path):
        raise DocumentExtractionError("文档不存在或已被移动")
    size = os.path.getsize(path)
    if size > _MAX_FILE_BYTES:
        raise DocumentExtractionError("文档超过 50 MB，暂不支持导入")
    extension = os.path.splitext(path)[1].lower()
    if extension not in _SUPPORTED:
        raise DocumentExtractionError(
            "暂只支持 Markdown、TXT、DOCX 和带文本层的 PDF"
        )
    if extension in {".md", ".txt"}:
        text, metadata = _read_plain(path, max_chars), {"pageCount": None}
    elif extension == ".docx":
        text, metadata = _read_docx(path, max_chars)
    else:
        text, metadata = _read_pdf(path, max_chars)
    text = _clean_text(text)
    return {
        "text": text,
        "format": extension.lstrip("."),
        "charCount": len(text),
        "pageCount": metadata.get("pageCount"),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("path")
    parser.add_argument("--max-chars", type=int, default=0)
    args = parser.parse_args()
    try:
        result = extract_document(args.path, max_chars=args.max_chars)
        print(json.dumps({"ok": True, **result}, ensure_ascii=False))
    except Exception as exc:
        print(
            json.dumps(
                {"ok": False, "message": str(exc)},
                ensure_ascii=False,
            )
        )


if __name__ == "__main__":
    main()
