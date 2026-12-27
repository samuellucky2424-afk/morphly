// Rules shared by the desktop screens and the API for Offline Avatar and Offline Edit.
// Vidu bills both at 1 credit per second of video, the same as live Pro.
export const STUDIO_RATE_HALF = 5; // half credits per second: 2.5 credits
export const STUDIO_CREDITS_PER_SECOND = STUDIO_RATE_HALF / 2;
// Offline Edit stays hidden in the app until a real video has been made with it.
export const STUDIO_EDIT_ENABLED = false;
export const STUDIO_MAX_SECONDS = 600;
export const STUDIO_SCRIPT_MAX = 5000;
export const STUDIO_ACTIONS_MAX = 20;
export const STUDIO_ACTION_TEXT_MAX = 500;
export const STUDIO_IMAGE_MAX_CHARS = 2_800_000;
export const STUDIO_VIDEO_MAX_BYTES = 500 * 1024 * 1024;
export const STUDIO_AUDIO_MAX_BYTES = 20 * 1024 * 1024;
// The API accepts about 4.5 MB per request, so larger audio is uploaded instead.
export const STUDIO_INLINE_MAX_CHARS = 3_900_000;
export const STUDIO_VIDEO_TYPES = ['video/mp4', 'video/quicktime'];
export const STUDIO_AUDIO_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac'];

/** Rough spoken length. The final charge uses the length of the finished video. */
export function estimateSpeechSeconds(text) {
  const value = String(text || '').trim();
  if (!value) return 0;
  const dense = (value.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length;
  return Math.ceil(dense / 4 + (value.length - dense) / 14) + 1;
}

/** Seconds held before a video starts. Scripts get spare room; the rest is refunded. */
export function studioHoldSeconds({ text, seconds }) {
  return text !== undefined ? Math.ceil(estimateSpeechSeconds(text) * 1.25) : Math.ceil(Number(seconds) || 0);
}

/** Checks an avatar timeline. Returns a message for the customer, or null when it is fine. */
export function studioActionsError(actions, totalSeconds) {
  if (!Array.isArray(actions) || actions.length > STUDIO_ACTIONS_MAX) return `Add up to ${STUDIO_ACTIONS_MAX} actions.`;
  for (const [index, action] of actions.entries()) {
    const name = `Action ${index + 1}`, text = action?.text, start = action?.start, end = action?.end;
    if (typeof text !== 'string' || !text.trim()) return `${name}: describe what happens, or remove it.`;
    if (text.length > STUDIO_ACTION_TEXT_MAX) return `${name}: use up to ${STUDIO_ACTION_TEXT_MAX} characters.`;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0) return `${name}: use whole seconds.`;
    if (end <= start) return `${name}: the end must be after the start.`;
    if (index && start < actions[index - 1].end) return `${name}: it must start after action ${index} ends.`;
    if (end > totalSeconds) return `${name}: it ends after the video, which is about ${totalSeconds} seconds long.`;
  }
  return null;
}

export const studioCredits = seconds => Math.max(0, Math.ceil(Number(seconds) || 0)) * STUDIO_CREDITS_PER_SECOND;

const voices = (language, list) => list.map(([id, name]) => ({ id, name, language }));
export const STUDIO_VOICES = [
  ...voices('English', [['English_Trustworthy_Man', 'Trustworthy man'], ['English_Graceful_Lady', 'Graceful lady'],
    ['English_Diligent_Man', 'Diligent man'], ['English_Gentle-voiced_man', 'Gentle man'], ['Serene_Woman', 'Serene woman'],
    ['Charming_Lady', 'Charming lady'], ['Sweet_Girl', 'Sweet girl'], ['Attractive_Girl', 'Attractive girl'],
    ['English_Aussie_Bloke', 'Aussie bloke'], ['English_Whispering_girl', 'Whispering girl']]),
  ...voices('French', [['French_Male_Speech_New', 'Level-headed man'], ['French_CasualMan', 'Casual man'], ['French_FemaleAnchor', 'Female anchor'], ['French_MovieLeadFemale', 'Movie lead (female)']]),
  ...voices('Spanish', [['Spanish_ReliableMan', 'Reliable man'], ['Spanish_SereneWoman', 'Serene woman'], ['Spanish_ConfidentWoman', 'Confident woman'], ['Spanish_Narrator', 'Narrator']]),
  ...voices('Portuguese', [['Portuguese_ReliableMan', 'Reliable man'], ['Portuguese_SereneWoman', 'Serene woman'], ['Portuguese_ConfidentWoman', 'Confident woman'], ['Portuguese_Narrator', 'Narrator']]),
  ...voices('German', [['German_FriendlyMan', 'Friendly man'], ['German_SweetLady', 'Sweet lady']]),
  ...voices('Italian', [['Italian_Narrator', 'Narrator'], ['Italian_BraveHeroine', 'Brave heroine']]),
  ...voices('Arabic', [['Arabic_CalmWoman', 'Calm woman'], ['Arabic_FriendlyGuy', 'Friendly guy']]),
  ...voices('Turkish', [['Turkish_Trustworthyman', 'Trustworthy man'], ['Turkish_CalmWoman', 'Calm woman']]),
  ...voices('Russian', [['Russian_ReliableMan', 'Reliable man'], ['Russian_AmbitiousWoman', 'Ambitious woman']]),
  ...voices('Dutch', [['Dutch_bossy_leader', 'Bossy leader'], ['Dutch_kindhearted_girl', 'Kind-hearted girl']]),
  ...voices('Indonesian', [['Indonesian_CaringMan', 'Caring man'], ['Indonesian_CalmWoman', 'Calm woman']]),
  ...voices('Vietnamese', [['Vietnamese_kindhearted_girl', 'Kind-hearted girl']]),
  ...voices('Japanese', [['Japanese_OptimisticYouth', 'Optimistic youth'], ['Japanese_KindLady', 'Kind lady']]),
  ...voices('Korean', [['Korean_CalmGentleman', 'Calm gentleman'], ['Korean_CalmLady', 'Calm lady']]),
  ...voices('Chinese', [['Chinese_Gentleman', 'Gentle man'], ['Chinese_Sweet_Lady', 'Sweet lady'], ['Chinese_News_Anchor', 'News anchor (female)'], ['Chinese_Male_Announcer', 'Announcer (male)']]),
];
