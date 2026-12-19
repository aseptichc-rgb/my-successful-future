import { describe, expect, it } from "vitest";
import { AD_PASS_DURATION_MS, decideAdPass } from "./adPass";
import { AD_PASS_CLAIM, hasProAccess, isPaidPro, readEntitlement } from "./entitlement";
import { computeTrialStatus } from "./trialStatus";

const NOW = 1_800_000_000_000;

describe("decideAdPass", () => {
  it("이용권이 없으면 지금부터 24시간을 연다", () => {
    expect(decideAdPass(undefined, NOW)).toEqual({ granted: true, expiresAt: NOW + AD_PASS_DURATION_MS });
    expect(decideAdPass(null, NOW)).toEqual({ granted: true, expiresAt: NOW + AD_PASS_DURATION_MS });
    expect(decideAdPass("oops", NOW).granted).toBe(true);
  });

  it("만료된 이용권은 새로 연다", () => {
    expect(decideAdPass(NOW - 1, NOW)).toEqual({ granted: true, expiresAt: NOW + AD_PASS_DURATION_MS });
  });

  it("유효한 이용권 위에는 쌓지 않는다(무한 연장 방지)", () => {
    expect(decideAdPass(NOW + 5, NOW)).toEqual({ granted: false, reason: "already_active", expiresAt: NOW + 5 });
  });
});

describe("adPass entitlement", () => {
  it("유효한 adPassUntil 은 AI 접근을 열지만 결제자는 아니다", () => {
    const ent = readEntitlement({ [AD_PASS_CLAIM]: NOW + 1000 }, NOW);
    expect(ent).toEqual({ kind: "adPass", expiresAt: NOW + 1000 });
    expect(isPaidPro(ent)).toBe(false);
  });

  it("만료된 adPassUntil 은 free 로 떨어진다", () => {
    expect(readEntitlement({ [AD_PASS_CLAIM]: NOW - 1 }, NOW)).toEqual({ kind: "free" });
  });

  it("체험이 살아 있으면 체험을 우선한다", () => {
    const ent = readEntitlement({ trialEndsAt: NOW + 10, [AD_PASS_CLAIM]: NOW + 1000 }, NOW);
    expect(ent.kind).toBe("trial");
  });

  it("결제 claim 은 adPass 보다 우선한다", () => {
    expect(readEntitlement({ paid: true, [AD_PASS_CLAIM]: NOW + 1000 }, NOW).kind).toBe("lifetime");
  });

  it("hasProAccess 는 만료 시각을 실제 시계로 다시 확인한다", () => {
    expect(hasProAccess({ kind: "adPass", expiresAt: Date.now() + 60_000 })).toBe(true);
    expect(hasProAccess({ kind: "adPass", expiresAt: Date.now() - 1 })).toBe(false);
  });

  it("광고 이용권 중에는 체험 만료 배너를 띄우지 않는다", () => {
    const ent = readEntitlement({ trialEndsAt: NOW - 10, [AD_PASS_CLAIM]: NOW + 1000 }, NOW);
    expect(computeTrialStatus(ent, NOW - 10, NOW)).toEqual({ kind: "none" });
  });
});
