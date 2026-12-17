// One threshold for both the workspace and the API. A fetched message that is
// still unacknowledged is a short check before this, and longer work after it.
// Fetches older than WORKING_WINDOW_MS are stale and shown as neither.
export const MESSAGE_CHECK_MS = 60_000;
export const WORKING_WINDOW_MS = 30 * 60 * 1000;

// 'reviewing' (green) | 'working' (blue) | null
export function workTier(workingSince, now = Date.now()) {
  if (!workingSince) return null;
  const age = now - Date.parse(workingSince);
  if (!Number.isFinite(age) || age >= WORKING_WINDOW_MS) return null;
  return age < MESSAGE_CHECK_MS ? 'reviewing' : 'working';
}

// Next moment the tier flips, so the page can update without waiting for a poll.
export function nextWorkTierChange(workingSince, now = Date.now()) {
  const start = Date.parse(workingSince ?? '');
  if (!Number.isFinite(start)) return null;
  for (const at of [start + MESSAGE_CHECK_MS, start + WORKING_WINDOW_MS]) if (at > now) return at;
  return null;
}
