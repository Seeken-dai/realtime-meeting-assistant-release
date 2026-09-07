export type MeetingStartupAction = {
  sendBeginRecording: boolean;
  startClock: boolean;
  cancel: boolean;
};

export function meetingStartupAction(
  stage: string,
  beginRecordingSent: boolean,
  startRequested = true,
): MeetingStartupAction {
  return {
    sendBeginRecording: stage === "ready" && !beginRecordingSent && startRequested,
    startClock: stage === "listening",
    cancel: stage === "cancelled",
  };
}
