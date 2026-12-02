// Single source of truth for values the Worker and the browser both rely on.
// The Worker imports this file directly; the page receives the same values from `GET /api/config`.
// Keep this file to erasable TypeScript syntax (no enums) and free of any runtime-specific imports.

// Reaction emoji, in display order, and the accessible label of each.
export const EMOJI: readonly string[] = ['❤️', '😻', '😹', '🐾', '😿']
export const EMOJI_LABEL: Readonly<Record<string, string>> = {
  '❤️': 'Love',
  '😻': 'Heart eyes',
  '😹': 'Laughing',
  '🐾': 'Paw',
  '😿': 'Sad',
}

// Every uploaded photo must be a square JPEG of exactly IMG_SIZE px. The browser
// resizes/crops before upload; the server verifies so the rule can't be bypassed.
export const IMG_SIZE = 1080
export const MAX_IMAGES = 5

// A cat's name is trimmed and cut to this many characters (the inputs' maxlength matches).
export const CAT_NAME_MAX = 40
