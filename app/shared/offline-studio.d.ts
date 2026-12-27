export const STUDIO_RATE_HALF: number;
export const STUDIO_CREDITS_PER_SECOND: number;
export const STUDIO_EDIT_ENABLED: boolean;
export const STUDIO_MAX_SECONDS: number;
export const STUDIO_SCRIPT_MAX: number;
export const STUDIO_ACTIONS_MAX: number;
export const STUDIO_ACTION_TEXT_MAX: number;
export interface StudioAction { text: string; start: number; end: number }
export function studioActionsError(actions: StudioAction[], totalSeconds: number): string | null;
export const STUDIO_IMAGE_MAX_CHARS: number;
export const STUDIO_VIDEO_MAX_BYTES: number;
export const STUDIO_AUDIO_MAX_BYTES: number;
export const STUDIO_INLINE_MAX_CHARS: number;
export const STUDIO_VIDEO_TYPES: string[];
export const STUDIO_AUDIO_TYPES: string[];
export const STUDIO_VOICES: { id: string; name: string; language: string }[];
export function estimateSpeechSeconds(text: string): number;
export function studioHoldSeconds(input: { text?: string; seconds?: number }): number;
export function studioCredits(seconds: number): number;
