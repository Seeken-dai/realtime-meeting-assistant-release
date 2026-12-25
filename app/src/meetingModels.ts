/** Rank the actual provider response. Keep legacy selections reachable without recommending them. */
export function meetingModels<T extends {model: string; ok: boolean}>(rows: T[], provider: string, current: string) {
  const selected = rows.find(row => row.model === current);
  const picks = new Map<string, T>();
  const candidates = rows.filter(row => row.ok && !/(preview|experimental|exp(?:-|$)|tts|audio|embed|image|vision|robot|computer-use|research|live|video|ocr|realtime|rerank|moderation|deprecated|legacy|translat|instruct-\d|\d{4}-\d\d-\d\d)/i.test(row.model))
    .sort((a,b) => b.model.localeCompare(a.model, "en", {numeric: true}));
  for (const row of candidates) {
    const id = row.model.toLowerCase().replace(/^models\//, "");
    if (provider === "gemini") {
      const family = /^gemini-\d+(?:\.\d+)?-(flash-lite|flash|pro)$/.exec(id)?.[1];
      if (family && !picks.has(family)) picks.set(family, row);
    } else if (!picks.has(id)) picks.set(id, row);
  }
  const ranked = provider === "gemini"
    ? ["flash", "flash-lite", "pro"].flatMap(key => picks.get(key) ?? [])
    : Array.from(picks.values());
  return [...(selected ? [selected] : []), ...ranked.filter(row => row.model !== current)].slice(0, 5);
}
