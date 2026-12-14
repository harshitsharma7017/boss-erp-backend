// Constants the client needs (limits, bounds, defaults, consent version) live in the contract.
// These stay on the server.

/** Meal photos are deleted this long after the meal is saved. */
export const MEAL_PHOTO_RETENTION_DAYS = 30;
/** Meal entries expire from the database after about 13 months. */
export const MEAL_LOG_RETENTION_DAYS = 396;
/** Unsaved AI drafts expire after this long. */
export const MEAL_DRAFT_TTL_HOURS = 24;
/** Per-day usage counters (cost tracking) expire after this long. */
export const DIET_USAGE_RETENTION_DAYS = 90;

export const GEMINI_ATTEMPT_TIMEOUT_MS = 10_000;
export const GEMINI_TOTAL_BUDGET_MS = 21_000;
export const GEMINI_MAX_ATTEMPTS = 2;
/** No retry when less budget than this is left. */
export const GEMINI_MIN_RETRY_BUDGET_MS = 3_000;

export const DIET_AI_CONCURRENCY = 4;
export const DIET_AI_QUEUE_WAIT_MS = 8_000;

/** The model may list at most this many items for one photo. */
export const ESTIMATE_MAX_ITEMS = 15;
export const ESTIMATE_NOTE_MAX = 200;
