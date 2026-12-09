export const GROUP_PICK_MS = 5400;
export const GROUP_PICK_CATCHUP_MS = 3500;
// Both group modes present 3, 2, 1 at the same cadence; server confirmation is a separate gate.
export const GROUP_COUNTDOWN_STEP_MS = 1000;
export const GROUP_START_SOUND_MAX_AGE_MS = 350;
export const GROUP_GO_MS = 1000;
export const GROUP_GO_SOUND_MAX_AGE_MS = 850;

const FIRST_ENTRY_WINDOW_MS = 45_000;

// First reads can miss the lobby entirely. Restrict this fallback to a newly opened race.
export function isRecentGroupStart(startedAt, observedAt = Date.now()) {
  const elapsed = observedAt - Date.parse(startedAt);
  return elapsed >= -5000 && elapsed <= FIRST_ENTRY_WINDOW_MS;
}

export const groupCourseScene = key => key && `scene:start:group:${key}`;

export function isGroupServerPlaying(room) {
  return room?.status === "playing" || room?.status === "grace_period";
}
