import { describe, expect, it } from 'vitest';
import {
  DESK_QR_STEP_SECONDS,
  makeDeskQr,
  makeMemberPass,
  makeQrPayload,
  makeStaffQr,
  verifyDeskQr,
  verifyMemberPass,
  verifyQrPayload,
  verifyStaffQr,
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

const REF = 'Ab3_-xYz09QwErTy'; // a 16-character base64url passRef

describe('rotating trainer code BOSS3 (RB-40, RB-42)', () => {
  it('is accepted for 30 to 60 s and expired after', () => {
    const { payload, expiresAt } = makeStaffQr(SECRET, LOC, t0);
    expect(payload).toMatch(/^BOSS3\.boss-main\.\d+\.[\w-]{22}$/);
    expect(expiresAt.getTime()).toBe(later(2 * DESK_QR_STEP_SECONDS).getTime());
    expect(verifyStaffQr(SECRET, LOC, payload, t0)).toEqual({ ok: true });
    expect(verifyStaffQr(SECRET, LOC, payload, later(59))).toEqual({ ok: true });
    expect(verifyStaffQr(SECRET, LOC, payload, later(60))).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('changes every 30 s', () => {
    const a = makeStaffQr(SECRET, LOC, t0).payload;
    const b = makeStaffQr(SECRET, LOC, later(30)).payload;
    expect(a).not.toBe(b);
    expect(makeStaffQr(SECRET, LOC, later(29)).payload).toBe(a);
  });

  it('rejects a forged signature, step, location, secret or a future code', () => {
    const { payload } = makeStaffQr(SECRET, LOC, t0);
    const parts = payload.split('.');
    const sig = parts[3]!;
    const forged = [...parts.slice(0, 3), (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)].join('.');
    const bumped = [parts[0], parts[1], String(Number(parts[2]) + 1), sig].join('.');
    for (const bad of [forged, bumped, payload.replace(LOC, 'other'), 'BOSS3.x', '', 'BOSS3....']) {
      expect(verifyStaffQr(SECRET, LOC, bad, t0)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(verifyStaffQr(SECRET, LOC, makeStaffQr(SECRET, LOC, later(90)).payload, t0).ok).toBe(
      false,
    );
    expect(verifyStaffQr('another-secret-another-secret-12345', LOC, payload, t0).ok).toBe(false);
  });

  it('key separation: no other code passes as BOSS3, and BOSS3 passes as none of them', () => {
    const staff = makeStaffQr(SECRET, LOC, t0).payload;
    const desk = makeDeskQr(SECRET, LOC, t0).payload;
    const pass = makeMemberPass(SECRET, LOC, REF, t0).payload;
    // A BOSS2 signature relabelled BOSS3 (same step and signature) does not verify.
    expect(verifyStaffQr(SECRET, LOC, desk.replace('BOSS2', 'BOSS3'), t0).ok).toBe(false);
    expect(verifyStaffQr(SECRET, LOC, desk, t0).ok).toBe(false);
    expect(verifyStaffQr(SECRET, LOC, pass, t0).ok).toBe(false);
    expect(verifyStaffQr(SECRET, LOC, makeQrPayload(SECRET, LOC), t0).ok).toBe(false);
    expect(verifyQrPayload(SECRET, LOC, staff)).toBe(false);
    expect(verifyDeskQr(SECRET, LOC, staff.replace('BOSS3', 'BOSS2'), t0)).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('is named, not accepted, by the member check-in, even when it has expired', () => {
    const staff = makeStaffQr(SECRET, LOC, t0).payload;
    expect(verifyDeskQr(SECRET, LOC, staff, t0)).toEqual({ ok: false, reason: 'trainer_qr' });
    expect(verifyDeskQr(SECRET, LOC, staff, later(600))).toEqual({
      ok: false,
      reason: 'trainer_qr',
    });
    const forged = staff.slice(0, -1) + (staff.endsWith('A') ? 'B' : 'A');
    expect(verifyDeskQr(SECRET, LOC, forged, t0)).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('member pass BOSS4 (RB-42, RB-43)', () => {
  it('holds the passRef and the step, is accepted for 30 to 60 s, then expires', () => {
    const { payload } = makeMemberPass(SECRET, LOC, REF, t0);
    expect(payload).toMatch(new RegExp(`^BOSS4\\.boss-main\\.${REF}\\.\\d+\\.[\\w-]{22}$`));
    expect(verifyMemberPass(SECRET, LOC, payload, t0)).toEqual({ ok: true, passRef: REF });
    expect(verifyMemberPass(SECRET, LOC, payload, later(59))).toEqual({ ok: true, passRef: REF });
    expect(verifyMemberPass(SECRET, LOC, payload, later(60))).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('rotates every 30 s', () => {
    const a = makeMemberPass(SECRET, LOC, REF, t0).payload;
    expect(makeMemberPass(SECRET, LOC, REF, later(30)).payload).not.toBe(a);
    expect(makeMemberPass(SECRET, LOC, REF, later(29)).payload).toBe(a);
  });

  it('rejects a changed passRef, signature, step, location, a malformed ref and a future code', () => {
    const { payload } = makeMemberPass(SECRET, LOC, REF, t0);
    const parts = payload.split('.');
    const other = [parts[0], parts[1], 'Zz3_-xYz09QwErTy', parts[3], parts[4]].join('.');
    const sig = parts[4]!;
    const forged = [...parts.slice(0, 4), (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)].join('.');
    const bumped = [parts[0], parts[1], parts[2], String(Number(parts[3]) + 1), sig].join('.');
    const short = makeMemberPass(SECRET, LOC, 'short', t0).payload;
    for (const bad of [
      other,
      forged,
      bumped,
      payload.replace(LOC, 'other'),
      short,
      'BOSS4.x',
      '',
    ]) {
      expect(verifyMemberPass(SECRET, LOC, bad, t0)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(
      verifyMemberPass(SECRET, LOC, makeMemberPass(SECRET, LOC, REF, later(90)).payload, t0).ok,
    ).toBe(false);
    expect(verifyMemberPass('another-secret-another-secret-12345', LOC, payload, t0).ok).toBe(
      false,
    );
  });

  it('key separation: it passes as no other code, and no other code passes as it', () => {
    const pass = makeMemberPass(SECRET, LOC, REF, t0).payload;
    expect(verifyStaffQr(SECRET, LOC, pass, t0).ok).toBe(false);
    expect(verifyQrPayload(SECRET, LOC, pass)).toBe(false);
    expect(verifyMemberPass(SECRET, LOC, makeDeskQr(SECRET, LOC, t0).payload, t0).ok).toBe(false);
    expect(verifyMemberPass(SECRET, LOC, makeStaffQr(SECRET, LOC, t0).payload, t0).ok).toBe(false);
    expect(verifyMemberPass(SECRET, LOC, makeQrPayload(SECRET, LOC), t0).ok).toBe(false);
    // The staff signature over the same text is not the pass signature.
    const staff = makeStaffQr(SECRET, LOC, t0).payload.split('.');
    const spliced = ['BOSS4', LOC, REF, staff[2], staff[3]].join('.');
    expect(verifyMemberPass(SECRET, LOC, spliced, t0).ok).toBe(false);
  });

  it('is named, not accepted, by the member check-in', () => {
    const pass = makeMemberPass(SECRET, LOC, REF, t0).payload;
    expect(verifyDeskQr(SECRET, LOC, pass, t0)).toEqual({ ok: false, reason: 'member_pass' });
    expect(verifyDeskQr(SECRET, LOC, pass, later(600))).toEqual({
      ok: false,
      reason: 'member_pass',
    });
    const forged = pass.slice(0, -1) + (pass.endsWith('A') ? 'B' : 'A');
    expect(verifyDeskQr(SECRET, LOC, forged, t0)).toEqual({ ok: false, reason: 'invalid' });
  });
});
