import type { DietItem } from '../../../domain/diet/totals';

export type NutritionAiMode = 'gemini' | 'stub' | 'off';
export type EstimateSlot = 'breakfast' | 'lunch' | 'dinner' | 'custom';

export interface EstimateRequest {
  /** The processed WebP (EXIF, GPS and ICC already stripped). */
  image: Buffer;
  mimeType: 'image/webp';
  slot: EstimateSlot;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
}

export type EstimateOutcome =
  | { kind: 'food'; items: DietItem[]; note: string | null; usage: TokenUsage; attempts: number }
  | { kind: 'not_food' | 'unreadable'; usage: TokenUsage; attempts: number };

export type DietAiErrorCode = 'unavailable' | 'timeout' | 'failed' | 'blocked';

/** `detail` is for server logs only and never carries the key, the image or any member data. */
export class DietAiError extends Error {
  constructor(
    readonly code: DietAiErrorCode,
    readonly detail: string,
    readonly usage?: TokenUsage,
    readonly attempts = 1,
  ) {
    super(`${code}: ${detail}`);
    this.name = 'DietAiError';
  }
}

export interface NutritionAi {
  mode: NutritionAiMode;
  model: string | null;
  estimate(req: EstimateRequest, signal?: AbortSignal): Promise<EstimateOutcome>;
}
