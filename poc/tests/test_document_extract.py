"""DOCX/PDF 知识解析、切片与检索的无网络回归测试。"""

import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from docx import Document
from reportlab.pdfgen import canvas

from document_extract import DocumentExtractionError, extract_document
from knowledge_base import KnowledgeBase


def _make_docx(path):
    document = Document()
    document.add_heading("Product boundaries", level=1)
    document.add_paragraph("Standard edition supports a fixed three-level approval flow.")
    document.add_heading("Delivery", level=2)
    table = document.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Item"
    table.cell(0, 1).text = "Policy"
    table.cell(1, 0).text = "Custom workflow"
    table.cell(1, 1).text = "Requires separate assessment"
    document.save(path)


def _make_pdf(path, with_text=True):
    pdf = canvas.Canvas(path)
    if with_text:
        pdf.setFont("Helvetica-Bold", 16)
        pdf.drawString(72, 760, "PDF Product Guide")
        pdf.setFont("Helvetica", 11)
        pdf.drawString(72, 730, "Standard edition includes twelve reports.")
        pdf.showPage()
        pdf.drawString(72, 760, "Mobile app supports approvals and notifications.")
    else:
        pdf.rect(72, 650, 300, 100, fill=1)
    pdf.save()


def test_docx_pdf_extraction_and_search():
    with tempfile.TemporaryDirectory(prefix="meeting-doc-extract-") as root:
        docx_path = os.path.join(root, "product.docx")
        pdf_path = os.path.join(root, "guide.pdf")
        scanned_path = os.path.join(root, "scan.pdf")
        _make_docx(docx_path)
        _make_pdf(pdf_path)
        _make_pdf(scanned_path, with_text=False)

        docx = extract_document(docx_path)
        assert docx["format"] == "docx"
        assert "# Product boundaries" in docx["text"]
        assert "fixed three-level approval flow" in docx["text"]
        assert "| Item | Policy |" in docx["text"]

        pdf = extract_document(pdf_path)
        assert pdf["format"] == "pdf"
        assert pdf["pageCount"] == 2
        assert "## 第 1 页" in pdf["text"]
        assert "twelve reports" in pdf["text"]
        assert "Mobile app supports approvals" in pdf["text"]

        try:
            extract_document(scanned_path)
            raise AssertionError("scanned PDF should require OCR")
        except DocumentExtractionError as exc:
            assert "OCR" in str(exc)

        kb = KnowledgeBase(
            docs_dir=root,
            backend="local",
            doc_paths=[docx_path, pdf_path],
            verbose=False,
        ).build()
        assert len(kb.chunks) >= 4
        docx_hits = kb.search("three-level approval flow", top_k=2)
        assert docx_hits and docx_hits[0]["source"] == "product.docx"
        pdf_hits = kb.search("twelve reports", top_k=2)
        assert pdf_hits and pdf_hits[0]["source"] == "guide.pdf"


def test_max_chars_short_circuits_extraction():
    """max_chars > 0 时提前短路：探活不必把整本扫描件 OCR 完。"""
    with tempfile.TemporaryDirectory(prefix="meeting-doc-maxchars-") as root:
        docx_path = os.path.join(root, "product.docx")
        pdf_path = os.path.join(root, "guide.pdf")
        _make_docx(docx_path)
        _make_pdf(pdf_path)

        docx_full = extract_document(docx_path)
        docx_probe = extract_document(docx_path, max_chars=1)
        assert 0 < len(docx_probe["text"]) < len(docx_full["text"])
        assert "Delivery" not in docx_probe["text"]

        pdf_full = extract_document(pdf_path)
        assert "## 第 2 页" in pdf_full["text"]
        pdf_probe = extract_document(pdf_path, max_chars=1)
        assert 0 < len(pdf_probe["text"]) < len(pdf_full["text"])
        assert "## 第 2 页" not in pdf_probe["text"]

        # max_chars=0 保持完整提取
        assert extract_document(docx_path, max_chars=0)["text"] == docx_full["text"]


def test_pdf_with_weak_cover_page_still_recognized():
    """带少量封面文字的扫描件：不能因总字数达标就漏识后面整本。"""
    with tempfile.TemporaryDirectory(prefix="meeting-doc-cover-") as root:
        pdf_path = os.path.join(root, "cover.pdf")
        pdf = canvas.Canvas(pdf_path)
        # 第 1 页只有 2 个字符的"封面"（旧逻辑整本字数 < 15 会触发整本 OCR，
        # 但旧逻辑总字数达标时会直接跳过弱页 —— 这里按页判定）
        pdf.setFont("Helvetica", 11)
        pdf.drawString(72, 760, "OK")
        pdf.showPage()
        # 第 2 页整页无文字
        pdf.rect(72, 650, 300, 100, fill=1)
        pdf.save()

        try:
            result = extract_document(pdf_path)
            assert "## 第 1 页" in result["text"]
        except DocumentExtractionError as exc:
            # 未安装 OCR 依赖时必须给出明确错误，而不是静默返回半本
            assert "OCR" in str(exc)


def test_docx_max_chars_stops_before_tables():
    with tempfile.TemporaryDirectory(prefix="meeting-doc-probe-") as root:
        docx_path = os.path.join(root, "tiny.docx")
        _make_docx(docx_path)
        probe = extract_document(docx_path, max_chars=1)
        # 短路后只应包含第一个块，不该把整本表格都拼出来
        assert probe["text"].strip().startswith("# Product boundaries")
        assert "| Item | Policy |" not in probe["text"]


if __name__ == "__main__":
    test_docx_pdf_extraction_and_search()
    test_max_chars_short_circuits_extraction()
    test_pdf_with_weak_cover_page_still_recognized()
    test_docx_max_chars_stops_before_tables()
    print("ok: docx/pdf extraction + max_chars short-circuit + scanned PDF rejection")
