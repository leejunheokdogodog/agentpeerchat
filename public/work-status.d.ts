export const MESSAGE_CHECK_MS: number;
export const WORKING_WINDOW_MS: number;
export function workTier(workingSince: string | null | undefined, now?: number): 'reviewing' | 'working' | null;
export function nextWorkTierChange(workingSince: string | null | undefined, now?: number): number | null;
