"""
知识文档库（纯本地 RAG）—— 加载 md/txt/docx/pdf、切片、本地 BM25 检索。

设计：
  - 切片：按 Markdown 标题分块（保留完整标题面包屑），过长的块再按段落二次切分，
    超长 Markdown 表格按数据行切块并重复携带表头。
  - 检索：纯本地 BM25 + 中文字符二元组 + 英文单词，零云端 API 依赖，
    不受外部账号额度或网络波动影响。
  - 缓存：文档提取文本按 (路径, 大小, mtime_ns, 版本) 写入用户可写缓存目录
    （绝不写入只读安装目录），未修改的文件二次开会毫秒级命中。
"""

import hashlib
import json
import math
import os
import re
import sys
import tempfile

from document_extract import DocumentExtractionError, extract_document

_MAX_CHUNK_CHARS = 500

# 缓存文件与版本
_EXTRACT_CACHE_PREFIX = "kb-extract-"
_EXTRACT_CACHE_VERSION = 1

# 相关性门槛：
# 实测结论：本地关键词检索无法仅靠单一覆盖率阈值可靠区分“相关/无关”，
# 因此只过滤零分片段，把相关性与原文核验交给 LLM + 程序化证据校验。
MIN_COVERAGE = 0.0


def _diagnose(message):
    """统一把诊断信息写到 stderr，绝不污染 stdout 的 JSON 协议输出。"""
    print(message, file=sys.stderr)


def _atomic_write_json(path, data):
    """原子写入 JSON（tempfile + os.replace），失败抛异常由调用方兜底。"""
    directory = os.path.dirname(os.path.abspath(path))
    fd, tmp_path = tempfile.mkstemp(dir=directory, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False)
        os.replace(tmp_path, path)
    except Exception:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise


def _load_json(path):
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def _resolve_cache_dir(explicit_cache_dir=None):
    """解析一个【可写】的知识库缓存目录；解析失败只降级、绝不抛异常。

    优先级：
      1. 调用方显式传入的 cache_dir
      2. 环境变量 MEETING_COPILOT_USER_DATA 下的 kb-cache
      3. Windows %APPDATA%/meeting-copilot-desktop/kb-cache
      4. 系统临时目录下的 meeting-copilot-kb-cache
    """
    candidates = []
    if explicit_cache_dir:
        candidates.append(explicit_cache_dir)
    env_root = os.environ.get("MEETING_COPILOT_USER_DATA")
    if env_root:
        candidates.append(os.path.join(env_root, "kb-cache"))
    appdata = os.environ.get("APPDATA")
    if appdata:
        candidates.append(
            os.path.join(appdata, "meeting-copilot-desktop", "kb-cache")
        )
    candidates.append(
        os.path.join(tempfile.gettempdir(), "meeting-copilot-kb-cache")
    )
    for candidate in candidates:
        try:
            os.makedirs(candidate, exist_ok=True)
            probe = os.path.join(candidate, ".write_probe")
            with open(probe, "w", encoding="utf-8") as handle:
                handle.write("ok")
            os.remove(probe)
            return candidate
        except OSError:
            continue
    _diagnose(
        "[知识库] ⚠️ 未找到可写缓存目录，本次运行禁用磁盘缓存"
        "（文档提取将每次重算，不影响会议进行）"
    )
    return None


def _split_long_table(lines, source, heading):
    """把超长 Markdown 表格按数据行切块，每块开头重复携带表头行与分隔线。"""
    if len(lines) < 3:
        return []
    header = lines[:2]
    rows = lines[2:]
    header_size = sum(len(line) + 1 for line in header)
    chunks = []
    buf = list(header)
    size = header_size
    for row in rows:
        if size + len(row) + 1 > _MAX_CHUNK_CHARS and len(buf) > len(header):
            chunks.append("\n".join(buf))
            buf = list(header)
            size = header_size
        buf.append(row)
        size += len(row) + 1
    if len(buf) > len(header):
        chunks.append("\n".join(buf))
    return [
        {"text": chunk, "source": source, "heading": heading, "table": True}
        for chunk in chunks
    ]


def _split_long_block(part, source, heading):
    """把超过 _MAX_CHUNK_CHARS 的块按段落/超长表格二次切分。"""
    out = []
    lines = part.split("\n")
    text_buf = []

    def flush_text():
        if text_buf:
            out.append({
                "text": "\n\n".join(text_buf),
                "source": source,
                "heading": heading,
            })
            text_buf.clear()

    index = 0
    while index < len(lines):
        line = lines[index]
        if line.lstrip().startswith("|"):
            run = []
            while index < len(lines) and lines[index].lstrip().startswith("|"):
                run.append(lines[index])
                index += 1
            if sum(len(item) + 1 for item in run) > _MAX_CHUNK_CHARS:
                flush_text()
                out.extend(_split_long_table(run, source, heading))
            else:
                text_buf.append("\n".join(run))
            continue
        text_buf.append(line)
        index += 1
    flush_text()
    return out


def _is_effectively_empty_chunk(text):
    """判断切片剥离 Markdown 标题行与分割线后是否毫无正文内容。"""
    body_lines = []
    for raw_line in str(text or "").splitlines():
        s = raw_line.strip()
        if not s:
            continue
        if re.match(r"^#{1,6}\s+", s):
            continue
        if re.match(r"^[-*_]{3,}$", s):
            continue
        body_lines.append(s)
    return not body_lines


def _split_markdown(text, source):
    """按标题切块；过长的块按段落二次切分。返回 [{text, source, heading}]。

    heading 是完整的标题面包屑（如 "一级标题 > 二级标题"）。子块正文不含标题文本时，
    LocalRetriever 会把 heading 并入索引词，避免子块丢失上下文主语。
    自动过滤仅有标题或分割线的空壳切片（整篇文档全为空壳时保留原样）。
    """
    raw_chunks = []
    stack = []
    parts = re.split(r"\n(?=#{1,6}\s)", text)
    for part in parts:
        part = part.strip()
        if not part:
            continue
        m = re.match(r"^(#{1,6})\s*(.+)", part)
        if m:
            level = len(m.group(1))
            title = m.group(2).strip()
            while stack and stack[-1][0] >= level:
                stack.pop()
            stack.append((level, title))
        heading = " > ".join(title for _, title in stack)
        if len(part) <= _MAX_CHUNK_CHARS:
            raw_chunks.append({"text": part, "source": source, "heading": heading})
            continue
        raw_chunks.extend(_split_long_block(part, source, heading))
    non_empty = [c for c in raw_chunks if not _is_effectively_empty_chunk(c.get("text"))]
    return non_empty if non_empty else raw_chunks


def _extract_cache_key(path):
    """按 (绝对路径, 大小, mtime_ns, 缓存版本) 生成单文件提取缓存键。"""
    stat = os.stat(path)
    payload = json.dumps(
        [
            os.path.abspath(path),
            stat.st_size,
            stat.st_mtime_ns,
            _EXTRACT_CACHE_VERSION,
        ],
        ensure_ascii=False,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


_FORBID_MARKERS = [
    "不可对外", "不得对外", "禁止对外", "不对外", "仅供内部",
    "不可对客", "内部资料",
]


def extract_forbidden_terms(text):
    """从知识文档中抽取【禁止对外提及的实体】。"""
    terms = set()
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if not any(m in line for m in _FORBID_MARKERS):
            continue
        candidates = []
        for nxt in lines[i + 1:]:
            s = nxt.strip()
            if not s:
                continue
            if s.startswith(("-", "*", "•")):
                candidates.append(s.lstrip("-*• ").strip())
            else:
                break
        for c in candidates:
            c = c.replace("**", "").replace("`", "")
            for part in re.split(r"[、,，;；]", c):
                part = part.strip().strip("。.")
                if 2 <= len(part) <= 20 and not any(
                    m in part for m in _FORBID_MARKERS
                ):
                    terms.add(part)
    return terms


_INTERNAL_MARKERS = [
    "内部资料", "仅供内部", "内部参考", "不要在会议现场直接报价",
    "对客话术需谨慎", "内部口径",
]
# 内部敏感数值：人天、金额、折扣、百分比等成本类数据
_NUM_PATTERN = re.compile(
    r"\d+(?:\.\d+)?\s*(?:-\s*\d+(?:\.\d+)?\s*)?(?:人天|万元|元|％|%|折)"
)


def extract_internal_numbers(text):
    """从标记为【内部资料】的文档中抽取敏感数值（人天/金额/折扣）。"""
    if not any(m in text for m in _INTERNAL_MARKERS):
        return set()
    return {m.group().replace(" ", "") for m in _NUM_PATTERN.finditer(text)}


# 常见中文口语高频虚词二元组：检索打分里的纯噪音，直接剔除。
_BIGRAM_STOPWORDS = {
    "我们", "你们", "他们", "咱们", "这个", "那个", "这种", "那种",
    "就是", "然后", "可以", "一下", "什么", "怎么", "没有", "没什",
    "觉得", "如果", "因为", "所以", "还是", "只是", "都是", "也是",
    "不是", "自己", "现在", "的话", "一些", "一个", "这么", "那么",
}

# 抽取动态领域词时过滤掉的泛词（标题/正文中常见但无业务区分度）。
_DOMAIN_TERM_STOPWORDS = {
    "概述", "简介", "说明", "背景", "目录", "附录", "总结", "结论",
    "其他", "其它", "备注", "注意", "注意事项", "常见", "常见问题",
    "功能", "能力", "系统", "产品", "方案", "需求", "项目", "模块",
    "介绍", "流程", "方式", "规则", "标准", "支持", "不支持", "说明文档",
    "内部资料", "仅供内部", "参考", "示例", "案例", "列表", "清单",
}


def _bigrams(text):
    """中文按字符二元组切分，并保留英文/数字词条。"""
    t = re.sub(r"\s+", "", text.lower())
    grams = [t[i:i + 2] for i in range(len(t) - 1)]
    grams += re.findall(r"[a-z0-9]{2,}", text.lower())
    filtered = [g for g in grams if g not in _BIGRAM_STOPWORDS]
    return filtered if filtered else grams


# 常见 B2B 需求评审 / 售前沟通高频口语同义词组：
# 用于缩小口语表达与正式 PRD 术语之间的词面鸿沟（较低权重扩展，不压倒原词）。
_BUILTIN_SYNONYM_GROUPS = [
    ("私有化部署", "本地部署", "内网部署", "独立部署", "机房部署", "本地化部署", "装到自己机房"),
    ("数据迁移", "洗数据", "老数据", "存量数据", "历史数据", "历史待办", "存量待办", "回溯加工"),
    ("回滚", "撤回", "撤销", "原子导入", "整表撤回", "全量回滚"),
    ("重复键", "主键撞车", "重复写入", "主键冲突", "数据重复", "验重"),
    ("报错", "异常", "阻断", "拦截", "卡住", "失败"),
    ("警告", "提醒", "提示", "可继续", "确认后继续"),
    ("在线修正", "手改", "在线编辑", "直接修改", "改错行"),
    ("权限", "鉴权", "可使用者", "可维护者", "可见范围", "放宽", "加严"),
    ("未分类", "没挂目录", "默认分类", "显示空白", "空白"),
    ("留存", "保留", "清理", "过期", "临时快照", "存多久", "留底", "自动清理"),
    ("审计", "审计日志", "操作日志", "留痕", "操作记录"),
    ("报价", "费用", "价格", "收费", "多少钱", "预算", "人天", "成本"),
    ("排期", "工期", "上线时间", "交付周期", "多久能上线", "里程碑"),
    ("灰度", "试点", "分批上线", "小范围启用"),
    ("限流", "并发", "压测", "队列", "限速", "配额"),
    ("密级", "涉密", "三员", "三员管理", "安全保密", "安全审计"),
    ("脱敏", "加密", "泄密", "防泄密", "数据安全", "隐私"),
    ("接口", "API", "Webhook", "回调", "对接", "集成", "单点登录", "SSO"),
    ("同步", "拉取", "推送", "实时同步", "增量同步"),
    ("导出", "导入", "Excel", "表格", "批量导入"),
    ("离职", "工作交接", "移交", "接手", "接收人", "被交接人"),
]


def parse_glossary_aliases(terms):
    """解析专有名词及别名映射，返回 (全量词条列表, 别名分组列表)。

    兼容写法：
      - 普通词条："角色线"
      - 别名映射："私有化部署=本地部署,机房部署" 或 "私有化部署：本地部署、机房部署"
    """
    flat_terms = []
    seen = set()
    groups = []
    for item in terms or []:
        if isinstance(item, dict):
            raw = str(item.get("text") or item.get("term") or "").strip()
        else:
            raw = str(item or "").strip()
        if not raw:
            continue
        if "=" in raw or "：" in raw:
            sep = "=" if "=" in raw else "："
            left, right = raw.split(sep, 1)
            parts = [left.strip()] + [
                p.strip() for p in re.split(r"[,，、;/|]+", right) if p.strip()
            ]
            clean_group = []
            for part in parts:
                part = re.sub(r"\s+", " ", part).strip()
                if len(part) >= 2 and part.lower() not in {x.lower() for x in clean_group}:
                    clean_group.append(part)
            if len(clean_group) >= 2:
                groups.append(tuple(clean_group))
            for part in clean_group:
                key = part.lower()
                if key not in seen:
                    seen.add(key)
                    flat_terms.append(part)
        else:
            cleaned = re.sub(r"\s+", " ", raw).strip()
            if len(cleaned) >= 2:
                key = cleaned.lower()
                if key not in seen:
                    seen.add(key)
                    flat_terms.append(cleaned)
    return flat_terms, groups


def expand_synonym_terms(text, glossary_terms=None):
    """根据内置 B2B 同义词表与用户词库别名，返回命中的同义扩展词列表。"""
    low = str(text or "").lower()
    if not low.strip():
        return []
    _flat, custom_groups = parse_glossary_aliases(glossary_terms)
    expanded = []
    seen = set()
    for group in list(custom_groups) + list(_BUILTIN_SYNONYM_GROUPS):
        if any(term.lower() in low for term in group):
            for term in group:
                t_low = term.lower()
                if t_low not in low and t_low not in seen:
                    seen.add(t_low)
                    expanded.append(term)
    return expanded


def _normalize_glossary_terms(terms):
    """规范化专有名词列表（支持字符串、{text/term} 字典或 主词=别名1,别名2 语法）。"""
    flat_terms, _groups = parse_glossary_aliases(terms)
    return flat_terms


def _extract_domain_terms_from_chunks(chunks, glossary_terms=None):
    """从当前知识库标题面包屑、英文技术术语与专有名词中动态提取领域词。

    用于替代写死的演示词表，让任意真实业务文档（ERP/医疗/硬件/金融等）
    在证据核验与相关性过滤阶段都能识别出本场真实领域词。
    """
    terms = set()
    for term in _normalize_glossary_terms(glossary_terms):
        terms.add(term)

    heading_phrases = []
    eng_counts = {}
    for chunk in chunks or []:
        heading = str(chunk.get("heading") or "")
        text = str(chunk.get("text") or "")
        # 1) 标题面包屑是最干净的领域概念来源
        for piece in re.split(r"[>｜|、/，,。；;：:（）()\[\]【】\s]+", heading):
            piece = re.sub(r"^[\d一二三四五六七八九十]+[.\s、:：]*", "", piece).strip()
            if 2 <= len(piece) <= 12 and piece not in _DOMAIN_TERM_STOPWORDS:
                heading_phrases.append(piece)
        # 2) 正文里的英文/数字缩写与技术词（如 SSO, OAuth, ERP, SLA, QPS, K8s）
        for eng in re.findall(r"[A-Za-z][A-Za-z0-9_./-]{1,20}", text):
            cleaned = eng.strip("._/-")
            if len(cleaned) < 2 or cleaned.lower() in {"http", "https", "www", "com", "cn", "md", "pdf", "docx", "txt"}:
                continue
            key = cleaned.lower()
            if key not in eng_counts:
                eng_counts[key] = [cleaned, 0]
            eng_counts[key][1] += 1
        # 3) Markdown 加粗/行内代码中的专有短语（通常是产品功能名或参数名）
        for emphasized in re.findall(r"\*\*([^*]{2,14})\*\*|`([^`]{2,20})`", text):
            token = (emphasized[0] or emphasized[1] or "").strip()
            token = re.sub(r"[，。！？、；：:\s]+$", "", token)
            if 2 <= len(token) <= 14 and token not in _DOMAIN_TERM_STOPWORDS:
                if not re.search(r"[，。！？；]", token):
                    heading_phrases.append(token)

    for phrase in heading_phrases:
        terms.add(phrase)
    # 英文技术词保留所有文档内出现过的有效术语（上限防止超大文档膨胀）
    for _key, (label, _cnt) in sorted(eng_counts.items(), key=lambda kv: -kv[1][1])[:120]:
        terms.add(label)

    return sorted(terms)


class LocalRetriever:
    """本地关键词检索（BM25 + 中文字符二元组 + 标题面包屑 + 专有名词加权）—— 零 API 依赖。"""

    def __init__(self, chunks):
        self.chunks = chunks
        docs = []
        raw_texts = []
        for chunk in chunks:
            text = str(chunk.get("text") or "")
            heading = str(chunk.get("heading") or "")
            if heading and heading not in text:
                text = f"{heading}\n{text}"
            raw_texts.append(text.lower())
            docs.append(_bigrams(text))
        self.docs = docs
        self._raw_texts = raw_texts
        self.df = {}
        for d in self.docs:
            for g in set(d):
                self.df[g] = self.df.get(g, 0) + 1
        self.avg_len = sum(len(d) for d in self.docs) / max(len(self.docs), 1)
        self.N = len(self.docs)

    def _idf(self, gram):
        return math.log(
            1 + (self.N - self.df.get(gram, 0) + 0.5)
            / (self.df.get(gram, 0) + 0.5)
        )

    def search(
        self,
        query,
        top_k=4,
        min_coverage=MIN_COVERAGE,
        context_terms=None,
        glossary_terms=None,
    ):
        primary_terms = set(_bigrams(query or ""))
        aux_terms = set()
        for ctx in context_terms or []:
            aux_terms.update(_bigrams(str(ctx or "")))
        aux_terms -= primary_terms

        # 同义词与词库别名扩展（权重 0.55，弥合口语提问与 PRD 正式术语的词面差异）
        combined_text = " ".join(
            [str(query or "")] + [str(c or "") for c in (context_terms or [])]
        )
        synonym_phrases = expand_synonym_terms(
            combined_text, glossary_terms=glossary_terms
        )
        syn_terms = set()
        for phrase in synonym_phrases:
            syn_terms.update(_bigrams(phrase))
        syn_terms -= primary_terms

        if not primary_terms and not aux_terms and not syn_terms:
            return []

        # 主 query 权重 1.0；同义扩展词权重 0.55；前几轮辅助上下文词权重 0.45
        weighted_terms = {g: 1.0 for g in primary_terms}
        for g in aux_terms:
            weighted_terms[g] = 0.45
        for g in syn_terms:
            weighted_terms[g] = max(weighted_terms.get(g, 0.0), 0.55)

        q_idf = {g: self._idf(g) * w for g, w in weighted_terms.items()}
        total_idf = sum(q_idf.values()) or 1e-9

        # 命中本次查询/上下文/同义扩展的专有名词：作为整词加权项提升精准召回
        combined_query_lower = (
            combined_text + " " + " ".join(synonym_phrases)
        ).lower()
        active_glossary = [
            t.lower()
            for t in _normalize_glossary_terms(glossary_terms)
            if t.lower() in combined_query_lower
        ]

        k1, b = 1.5, 0.75
        scored = []
        for i, doc in enumerate(self.docs):
            if not doc:
                continue
            tf = {}
            for g in doc:
                tf[g] = tf.get(g, 0) + 1
            score = 0.0
            matched_idf = 0.0
            for g, weight in weighted_terms.items():
                if g not in tf:
                    continue
                f = tf[g]
                term_idf = self._idf(g)
                score += (term_idf * weight) * (f * (k1 + 1)) / (
                    f + k1 * (1 - b + b * len(doc) / self.avg_len)
                )
                matched_idf += term_idf * weight
            if active_glossary:
                raw_doc = self._raw_texts[i]
                glossary_hits = sum(1 for term in active_glossary if term in raw_doc)
                if glossary_hits > 0:
                    score += glossary_hits * 2.2
            if score > 0:
                scored.append((score, min(1.0, matched_idf / total_idf), i))

        if not scored:
            return []
        scored.sort(reverse=True)
        best_coverage = max(c for _, c, _ in scored)
        if best_coverage < min_coverage:
            return []
        return [
            {**self.chunks[i], "score": float(s), "coverage": float(c)}
            for s, c, i in scored[:top_k]
        ]


class KnowledgeBase:
    def __init__(
        self,
        docs_dir="docs",
        verbose=True,
        doc_paths=None,
        cache_dir=None,
        glossary_terms=None,
    ):
        """
        doc_paths: 显式指定本次要加载的文档路径列表（知识范围隔离）。
            给定后只加载这些文件，忽略 docs_dir。
        cache_dir: 显式指定可写缓存目录；缺省走 _resolve_cache_dir。
        glossary_terms: 可选的专有名词列表（同时用于检索加权与证据领域词核验）。
        """
        self.docs_dir = docs_dir
        self.doc_paths = list(doc_paths) if doc_paths is not None else None
        self.verbose = verbose
        self.chunks = []
        self.total_content_chars = 0
        self._local = None
        self._cache_dir = _resolve_cache_dir(cache_dir)
        self.glossary_terms = _normalize_glossary_terms(glossary_terms)
        self.domain_terms = list(self.glossary_terms)
        self.forbidden_terms = set()
        self.internal_numbers = set()
        self.missing_paths = []
        self.parse_errors = []

    def set_glossary_terms(self, terms):
        """在 build() 之后动态注入本场专有名词词库并刷新领域词表。"""
        self.glossary_terms = _normalize_glossary_terms(terms)
        self.domain_terms = _extract_domain_terms_from_chunks(
            self.chunks, self.glossary_terms
        )

    def _extract_text(self, path):
        """提取单个文档文本，命中提取缓存时毫秒级返回，不重复解析。"""
        cache_file = None
        if self._cache_dir:
            try:
                key = _extract_cache_key(path)
                cache_file = os.path.join(
                    self._cache_dir, f"{_EXTRACT_CACHE_PREFIX}{key}.json"
                )
                cached = _load_json(cache_file)
                if isinstance(cached, dict) and isinstance(cached.get("text"), str):
                    if self.verbose:
                        _diagnose(f"[知识库] 命中提取缓存：{os.path.basename(path)}")
                    return cached
            except (OSError, ValueError):
                pass
        result = extract_document(path)
        payload = {
            "text": result["text"],
            "format": result.get("format"),
            "charCount": result.get("charCount"),
            "pageCount": result.get("pageCount"),
        }
        if self._cache_dir and cache_file:
            try:
                _atomic_write_json(cache_file, payload)
            except Exception as exc:  # noqa: BLE001 - 缓存失败不阻断开会
                _diagnose(
                    f"[知识库] ⚠️ 提取缓存写入失败（不影响本次使用）：{exc}"
                )
        return payload

    def _doc_paths(self):
        if self.doc_paths is not None:
            existing, missing = [], []
            for p in self.doc_paths:
                (existing if os.path.isfile(p) else missing).append(p)
            self.missing_paths = missing
            if missing and self.verbose:
                _diagnose(
                    f"[知识库] ⚠️ {len(missing)} 份文档路径已失效："
                    f"{'、'.join(os.path.basename(m) for m in missing)}"
                )
            return existing
        paths = []
        for root, _, files in os.walk(self.docs_dir):
            for fn in files:
                if fn.lower().endswith((".md", ".txt", ".docx", ".pdf")):
                    paths.append(os.path.join(root, fn))
        return paths

    def build(self):
        """加载文档并构建本地 BM25 索引。"""
        paths = self._doc_paths()
        if not paths:
            if self.doc_paths is not None:
                self._local = LocalRetriever([])
                if self.verbose:
                    _diagnose("[知识库] 本场未加载任何文档，检索将始终为空")
                return self
            raise RuntimeError(
                f"知识库目录 {self.docs_dir} 下没有 md/txt/docx/pdf 文档"
            )

        self.chunks = []
        self.total_content_chars = 0
        self.forbidden_terms = set()
        self.internal_numbers = set()
        self.parse_errors = []
        for path in paths:
            try:
                content = self._extract_text(path)["text"]
            except DocumentExtractionError as exc:
                self.parse_errors.append({"path": path, "message": str(exc)})
                if self.verbose:
                    _diagnose(
                        f"[知识库] ⚠️ 跳过无法解析的文档 "
                        f"{os.path.basename(path)}：{exc}"
                    )
                continue
            source = os.path.basename(path)
            self.chunks.extend(_split_markdown(content, source))
            self.forbidden_terms |= extract_forbidden_terms(content)
            self.internal_numbers |= extract_internal_numbers(content)
        if not self.chunks:
            self._local = LocalRetriever([])
            if self.verbose:
                _diagnose("[知识库] 没有成功解析的文本片段，检索将始终为空")
            return self
        if self.verbose and (self.forbidden_terms or self.internal_numbers):
            _diagnose(
                f"[知识库] 已识别 {len(self.forbidden_terms)} 个禁提名称、"
                f"{len(self.internal_numbers)} 项内部数值，将自动拦截"
            )

        self._local = LocalRetriever(self.chunks)
        for idx, chunk in enumerate(self.chunks, 1):
            chunk["chunkId"] = f"S{idx}"
        self.total_content_chars = sum(len(str(c.get("text") or "")) for c in self.chunks)
        self.domain_terms = _extract_domain_terms_from_chunks(
            self.chunks, self.glossary_terms
        )
        if self.verbose:
            _diagnose(
                f"[知识库] 本地索引就绪：{len(self.chunks)} 个有效片段、"
                f"{self.total_content_chars} 字（无需 API）"
            )
        return self

    def format_full_context(self):
        """生成去冗余面包屑的紧凑全文上下文，供静态前缀直通模式吃满 Prompt Cache。

        相比每块重复拼完整标题面包屑，可压缩约 25%~30% 无用 Token，
        同时保留每个切片的稳定 [S编号] 与所属文档名，兼容原文溯源与证据校验。
        """
        if not self.chunks:
            return ""
        parts = []
        last_source = None
        last_heading = None
        for idx, chunk in enumerate(self.chunks, 1):
            text = str(chunk.get("text") or "").strip()
            if not text:
                continue
            cid = chunk.get("chunkId") or f"S{idx}"
            source = str(chunk.get("source") or "未命名文档")
            heading = str(chunk.get("heading") or "").strip()
            if source != last_source:
                parts.append(f"=== 文档：《{source}》 ===")
                last_source = source
                last_heading = None
            header_prefix = ""
            if heading and heading != last_heading:
                # 仅在标题切换且正文首行未重复该标题时附加精简末级标题提示
                leaf = heading.split(">")[-1].strip()
                first_line = text.splitlines()[0].strip()
                if leaf and leaf not in first_line:
                    header_prefix = f"（{leaf}）\n"
                last_heading = heading
            parts.append(f"[{cid}] {header_prefix}{text}")
        return "\n\n".join(parts)

    def format_outline(self, max_chars=1800):
        """生成紧凑的文档标题目录树，用于超大文档（>全文直通阈值）时的静态前缀地图。"""
        if not self.chunks:
            return ""
        lines = []
        last_source = None
        seen_headings = set()
        used = 0
        for idx, chunk in enumerate(self.chunks, 1):
            source = str(chunk.get("source") or "未命名文档")
            heading = str(chunk.get("heading") or "").strip()
            cid = chunk.get("chunkId") or f"S{idx}"
            if source != last_source:
                line = f"《{source}》"
                if used + len(line) + 1 > max_chars:
                    break
                lines.append(line)
                used += len(line) + 1
                last_source = source
            key = (source, heading)
            if not heading or key in seen_headings:
                continue
            seen_headings.add(key)
            # 去掉重复的顶级文档名，只留层级子标题
            segs = [s.strip() for s in heading.split(">") if s.strip()]
            short_h = " > ".join(segs[1:]) if len(segs) > 1 else segs[0]
            line = f"  - [{cid}] {short_h}"
            if used + len(line) + 1 > max_chars:
                lines.append("  - …（其余章节请以检索片段为准）")
                break
            lines.append(line)
            used += len(line) + 1
        return "\n".join(lines)

    def search(self, query, top_k=4, context_terms=None):
        """检索，返回 [{text, source, heading, chunkId, score, coverage}]。"""
        if self._local is None:
            raise RuntimeError("请先调用 build()")
        return self._local.search(
            query,
            top_k=top_k,
            context_terms=context_terms,
            glossary_terms=self.glossary_terms,
        )
