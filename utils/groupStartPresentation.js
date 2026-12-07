export const GROUP_PICK_MS = 5400;
export const GROUP_PICK_CATCHUP_MS = 3500;
export const GROUP_START_SOUND_MAX_AGE_MS = 350;

export const groupCourseScene = key => key && `scene:start:group:${key}`;

export function isGroupServerPlaying(room) {
  return room?.status === "playing" || room?.status === "grace_period";
}
