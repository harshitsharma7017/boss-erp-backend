import { setFallbackScope } from '../lib/gym-context';

/**
 * The gym every test works in unless it says otherwise (docs/multi-gym-plan.md). Tests write models
 * directly, outside any request, so this fallback stands in for a request's scope. Isolation tests
 * create their own gyms and use runInGym.
 */
export const TEST_GYM_ID = '64b000000000000000000001';

setFallbackScope({ kind: 'gym', gymId: TEST_GYM_ID });
