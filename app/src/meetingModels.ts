/**
 * Rank the actual provider response for the 5 retained LLM providers
 * (aliyun, gemini, xfyun-x2-flash, deepseek, custom).
 * Keep legacy/current selections reachable at index 0 without recommending them.
 */
const EXCLUDED_MODEL_RE =
  /(preview|experimental|exp(?:-|$)|tts|audio|asr|embed|image|vision|robot|computer-use|research|live|video|ocr|realtime|rerank|moderation|deprecated|legacy|translat|instruct-\d|\d{4}-\d\d-\d\d)/i;

const ALIYUN_EXCLUDED_RE =
  /(?:^|[-_])(vl|omni|coder|math|mt|long|qvq|qwq|thinking|reasoner|wanx|cosyvoice|paraformer|sensevoice|sambert|fun-asr)(?:$|[-_])/i;

const DEEPSEEK_EXCLUDED_RE = /(?:^|[-_])(reasoner|r1|coder|vl)(?:$|[-_])/i;

const ALIYUN_PRIORITY = ["qwen-flash", "qwen-turbo", "qwen-plus", "qwen-max"];
const DEEPSEEK_PRIORITY = ["deepseek-flash", "deepseek-chat", "deepseek-v4-pro"];
const GEMINI_FAMILY_ORDER = ["flash-lite", "flash", "pro"];

export function meetingModels<T extends { model: string; ok: boolean }>(
  rows: T[],
  provider: string,
  current: string,
): T[] {
  const selected = current ? rows.find((row) => row.model === current) : undefined;
  const picks = new Map<string, T>();
  const normalizedProvider = String(provider || "").toLowerCase();

  const candidates = rows
    .filter((row) => {
      if (!row.ok) return false;
      const id = row.model.toLowerCase().replace(/^models\//, "");
      if (EXCLUDED_MODEL_RE.test(id)) return false;
      if (normalizedProvider === "aliyun") {
        if (!id.startsWith("qwen")) return false;
        if (ALIYUN_EXCLUDED_RE.test(id)) return false;
      } else if (normalizedProvider === "deepseek") {
        if (!id.startsWith("deepseek")) return false;
        if (DEEPSEEK_EXCLUDED_RE.test(id)) return false;
      } else if (normalizedProvider === "xfyun-x2-flash") {
        if (!/^spark/i.test(id)) return false;
      }
      return true;
    })
    .sort((a, b) => b.model.localeCompare(a.model, "en", { numeric: true }));

  for (const row of candidates) {
    const id = row.model.toLowerCase().replace(/^models\//, "");
    if (normalizedProvider === "gemini") {
      const family = /^gemini-\d+(?:\.\d+)?-(flash-lite|flash|pro)$/.exec(id)?.[1];
      if (family && !picks.has(family)) picks.set(family, row);
    } else if (!picks.has(id)) {
      picks.set(id, row);
    }
  }

  let ranked: T[];
  if (normalizedProvider === "gemini") {
    // Fast flash-lite FIRST so live meeting suggestions stay well under 12s deadline.
    ranked = GEMINI_FAMILY_ORDER.flatMap((key) => {
      const hit = picks.get(key);
      return hit ? [hit] : [];
    });
  } else if (normalizedProvider === "aliyun") {
    const preferred = ALIYUN_PRIORITY.flatMap((key) => {
      const hit = picks.get(key);
      return hit ? [hit] : [];
    });
    const rest = Array.from(picks.entries())
      .filter(([key]) => !ALIYUN_PRIORITY.includes(key))
      .map(([, row]) => row);
    ranked = [...preferred, ...rest];
  } else if (normalizedProvider === "deepseek") {
    const preferred = DEEPSEEK_PRIORITY.flatMap((key) => {
      const hit = picks.get(key);
      return hit ? [hit] : [];
    });
    const rest = Array.from(picks.entries())
      .filter(([key]) => !DEEPSEEK_PRIORITY.includes(key))
      .map(([, row]) => row);
    ranked = [...preferred, ...rest];
  } else {
    ranked = Array.from(picks.values());
  }

  return [
    ...(selected ? [selected] : []),
    ...ranked.filter((row) => row.model !== current),
  ].slice(0, 5);
}
