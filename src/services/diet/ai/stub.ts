import type { NutritionAi } from './types';

/** A fixed, believable estimate for e2e and scratch stacks. Ignores the image and never touches the network. */
export function createStubClient(delayMs = 300): NutritionAi {
  return {
    mode: 'stub',
    model: 'stub',
    async estimate() {
      await new Promise((r) => setTimeout(r, delayMs));
      return {
        kind: 'food',
        attempts: 1,
        usage: { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 },
        note: 'Stub estimate: the oil in the dal is hard to judge from a photo.',
        items: [
          item('Roti', '2 medium roti (~80 g)', 80, 240, 8, 48, 3, 'high'),
          item('Dal tadka', '1 katori (~150 g)', 150, 180, 9, 24, 5, 'medium'),
          item('Jeera rice', '1 cup cooked (~150 g)', 150, 230, 4.5, 45, 3.5, 'medium'),
          item('Sabzi (mixed veg)', '1 katori (~100 g)', 100, 120, 3, 10, 7.5, 'low'),
        ],
      };
    },
  };
}

function item(
  name: string,
  portion: string,
  grams: number,
  kcal: number,
  proteinG: number,
  carbsG: number,
  fatG: number,
  confidence: 'high' | 'medium' | 'low',
) {
  return { name, portion, grams, kcal, proteinG, carbsG, fatG, confidence, fromLabel: false };
}
