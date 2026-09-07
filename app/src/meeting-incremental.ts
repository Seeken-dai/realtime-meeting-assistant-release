import type { MeetingRecord, SpeakerProfile, SuggestionBatch, TranscriptItem } from "./types";

export type MeetingDelta = {
  meeting: Omit<MeetingRecord, "transcript" | "batches" | "speakers" | "documents">;
  transcriptsUpsert: TranscriptItem[];
  transcriptDeleteIds: string[];
  batchesUpsert: SuggestionBatch[];
  batchDeleteIds: string[];
  speakers?: SpeakerProfile[];
};

function changed<T>(left: T | undefined, right: T): boolean {
  return JSON.stringify(left) !== JSON.stringify(right);
}

export function buildMeetingDelta(
  previous: MeetingRecord | null,
  next: MeetingRecord,
): MeetingDelta {
  const previousTranscripts = new Map((previous?.transcript || []).map((item) => [item.id, item]));
  const nextTranscriptIds = new Set(next.transcript.map((item) => item.id));
  const previousBatches = new Map((previous?.batches || []).map((item) => [item.id, item]));
  const nextBatchIds = new Set(next.batches.map((item) => item.id));
  const { transcript: _transcript, batches: _batches, speakers: _speakers, documents: _documents, ...meeting } = next;
  return {
    meeting,
    transcriptsUpsert: next.transcript.filter((item) => changed(previousTranscripts.get(item.id), item)),
    transcriptDeleteIds: [...previousTranscripts.keys()].filter((id) => !nextTranscriptIds.has(id)),
    batchesUpsert: next.batches.filter((item) => changed(previousBatches.get(item.id), item)),
    batchDeleteIds: [...previousBatches.keys()].filter((id) => !nextBatchIds.has(id)),
    ...(changed(previous?.speakers || [], next.speakers || []) ? { speakers: next.speakers || [] } : {}),
  };
}
