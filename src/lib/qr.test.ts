import { describe, expect, it } from 'vitest';
import {
  DESK_QR_STEP_SECONDS,
  makeDeskQr,
  makeQrPayload,
  verifyDeskQr,
  verifyQrPayload,
} from './qr';

const SECRET = 'test-scan-secret-test-scan-secret-123';
const LOC = 'boss-main';
const t0 = new Date('2026-12-14T04:00:00Z'); // a step boundary
const later = (s: number) => new Date(t0.getTime() + s * 1000);

describe('desk QR (C-02)', () => {
  it('is accepted in its own step and the next one, then expires', () => {
    const { payload, expiresAt } = makeDeskQr(SECRET, LOC, t0);
    expect(payload).toMatch(/^BOSS2\.boss-main\.\d+\.[\w-]{22}$/);
    expect(expiresAt.getTime()).toBe(later(2 * DESK_QR_STEP_SECONDS).getTime());
    expect(verifyDeskQr(SECRET, LOC, payload, t0)).toEqual({ ok: true });
    expect(verifyDeskQr(SECRET, LOC, payload, later(59))).toEqual({ ok: true });
    expect(verifyDeskQr(SECRET, LOC, payload, later(60))).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects a changed signature, step, location or a future code', () => {
    const { payload } = makeDeskQr(SECRET, LOC, t0);
    const parts = payload.split('.');
    const sig = parts[3]!;
    const forged = [...parts.slice(0, 3), (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)].join('.');
    const bumped = [parts[0], parts[1], String(Number(parts[2]) + 1), sig].join('.');
    for (const bad of [forged, bumped, payload.replace(LOC, 'other'), 'BOSS2.x', '']) {
      expect(verifyDeskQr(SECRET, LOC, bad, t0)).toEqual({ ok: false, reason: 'invalid' });
    }
    const future = makeDeskQr(SECRET, LOC, later(90)).payload;
    expect(verifyDeskQr(SECRET, LOC, future, t0)).toEqual({ ok: false, reason: 'invalid' });
    expect(verifyDeskQr('another-secret-another-secret-12345', LOC, payload, t0).ok).toBe(false);
  });

  it('names the trainer wall code, and the trainer check never accepts a desk code', () => {
    const trainer = makeQrPayload(SECRET, LOC);
    expect(verifyDeskQr(SECRET, LOC, trainer, t0)).toEqual({ ok: false, reason: 'trainer_qr' });
    expect(verifyQrPayload(SECRET, LOC, makeDeskQr(SECRET, LOC, t0).payload)).toBe(false);
  });
});
