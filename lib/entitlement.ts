/**
 * Entitlement 추상화 — 결제/트라이얼 권한 판정의 단일 진입점.
 *
 * 모든 게이트(서버 requirePaidUser, 클라 ensureTrialStarted 등)는 claim 을 직접
 * 들여다보지 말고 readEntitlement / hasProAccess / shouldStartTrial 만 호출한다.
 * 향후 구독 모델을 도입할 때 verify 라우트가 박는 claim 형식만 바뀌면 되고,
 * 호출부는 한 줄도 안 바꿔도 된다.
 *
 * 인식하는 claim 형식 두 가지 (둘 다 살아 있음 — 객체 claim 우선):
 *   1) 평면 (현재 운영 — /api/entitlement/verify, /api/auth/start-trial 가 박음)
 *      { paid: true, productId, purchaseTime, trialEndsAt }
 *   2) 객체 (향후 구독 모델 도입 시)
 *      { ent: { kind: 'lifetime' | 'subscription', productId, grantedAt, expiresAt? },
 *        trialEndsAt }
 */

/**
 * 결제 플랫폼 구분 — entitlement 자체는 플랫폼 무관하게 동작하지만, 영수증 재검증/환불
 * 처리 시점에 어느 스토어 API 를 호출해야 하는지 결정한다. 미지정/legacy 토큰은 'android'
 * 로 안전 폴백 (현재 운영 사용자 전부 안드로이드).
 */
export type EntitlementPlatform = "android" | "ios";

export type Entitlement =
  | { kind: "membership"; productId: string; grantedAt: number; expiresAt: number }
  | { kind: "lifetime"; productId: string; grantedAt: number; platform: EntitlementPlatform }
  | {
      kind: "subscription";
      productId: string;
      grantedAt: number;
      expiresAt: number;
      platform: EntitlementPlatform;
    }
  | { kind: "trial"; trialEndsAt: number }
  /**
   * 광고 이용권 — 토스 미니앱에서 보상형 광고를 끝까지 본 사용자에게 기간 한정으로 여는 AI 기능 권한.
   * 결제가 아니므로 isPaidPro 는 false. 발급 규칙은 [lib/adPass.ts], claim 은 AD_PASS_CLAIM.
   */
  | { kind: "adPass"; expiresAt: number }
  | { kind: "free" };

/** 광고 이용권 만료 시각(ms)을 담는 custom claim 키 — /api/toss/ad-pass 만 박는다. */
export const AD_PASS_CLAIM = "adPassUntil";

function isPositiveNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

interface EntClaim {
  kind?: unknown;
  productId?: unknown;
  grantedAt?: unknown;
  expiresAt?: unknown;
  platform?: unknown;
}

function readPlatform(raw: unknown): EntitlementPlatform {
  return raw === "ios" ? "ios" : "android";
}

function readObjectClaim(ent: EntClaim, now: number): Entitlement | null {
  const productId = typeof ent.productId === "string" ? ent.productId : null;
  if (!productId) return null;
  const grantedAt = isPositiveNumber(ent.grantedAt) ? ent.grantedAt : 0;
  const platform = readPlatform(ent.platform);

  if (ent.kind === "lifetime") {
    return { kind: "lifetime", productId, grantedAt, platform };
  }
  if (ent.kind === "subscription") {
    if (!isPositiveNumber(ent.expiresAt)) return null;
    if (ent.expiresAt <= now) return null;
    return { kind: "subscription", productId, grantedAt, expiresAt: ent.expiresAt, platform };
  }
  return null;
}

/**
 * Firebase ID 토큰의 claims (또는 동등한 plain object) 를 받아 권한 상태를 반환한다.
 * 만료된 trial 은 free 로 떨어진다 — 단, trial 을 다시 켜야 하는지는 shouldStartTrial 로 따로 판정.
 */
export function readEntitlement(
  claims: Record<string, unknown> | null | undefined,
  now: number = Date.now(),
): Entitlement {
  if (!claims) return { kind: "free" };

  if (claims.ent && typeof claims.ent === "object") {
    const fromObject = readObjectClaim(claims.ent as EntClaim, now);
    if (fromObject) return fromObject;
  }

  if (claims.paid === true) {
    const productId =
      typeof claims.productId === "string" && claims.productId
        ? claims.productId
        : "legacy_lifetime";
    const grantedAt = isPositiveNumber(claims.purchaseTime) ? claims.purchaseTime : 0;
    // 평면 claim 시기엔 운영 사용자 전부 안드로이드였다. 새 iOS 영수증 검증 라우트는
    // 객체 ent claim 으로 박을 예정이므로 이 경로엔 절대 도달하지 않는다.
    return { kind: "lifetime", productId, grantedAt, platform: "android" };
  }

  if (isPositiveNumber(claims.trialEndsAt) && claims.trialEndsAt > now) {
    return { kind: "trial", trialEndsAt: claims.trialEndsAt };
  }

  // 체험이 끝난 토스 사용자가 보상형 광고로 연 기간 한정 AI 이용권. 체험보다 뒤에 본다 —
  // 둘 다 살아 있으면 더 넓은 의미의 체험 상태(남은 일수 안내)를 우선한다.
  const adPassUntil = claims[AD_PASS_CLAIM];
  if (isPositiveNumber(adPassUntil) && adPassUntil > now) {
    return { kind: "adPass", expiresAt: adPassUntil };
  }

  return { kind: "free" };
}

/**
 * Pro 기능 접근 여부. 트라이얼 / 평생 / 구독 어느 쪽이든 true.
 * 보호 라우트의 게이트는 이 함수만 호출한다 (claim 의 구체 형식을 모름).
 */
export function hasProAccess(ent: Entitlement): boolean {
  if (ent.kind === "membership" || ent.kind === "adPass") return ent.expiresAt > Date.now();
  return ent.kind !== "free";
}

/**
 * "결제를 마친" 프로인가 — 평생/구독만 true, 트라이얼은 false.
 *
 * 결제 여부 자체가 필요한 곳(설정의 PRO 상태 표시, 구매 복원 판단)에서 쓴다.
 * 해금 게이트의 `unlockAll` 은 이 함수가 아니라 [unlocksEverything] 으로 채운다.
 */
export function isPaidPro(ent: Entitlement): boolean {
  return ent.kind === "lifetime" || ent.kind === "subscription" || (ent.kind === "membership" && ent.expiresAt > Date.now());
}

/**
 * 해금 게이트(goalSlots/planUnlock/winsUnlock)를 첫날부터 전부 통과하는가 — 체험 포함.
 *
 * 체험을 포함하는 이유: 체험이 "진짜 Pro 체험" 이어야 만료 때 잃는 것이 생기고, 잃는 경험이
 * 있어야 결제한다. 체험 14일 동안 목표 5칸·WOOP·잘한 일을 다 써 본 사용자가 만료 뒤
 * 무료 상한(GOAL_SLOT_FREE_MAX)으로 돌아가는 그 순간이 페이월이다.
 *
 * 체험을 빼고 결제자만 열던 이전 설계는 "꾸준함으로 벌어서 여는" 여정을 지키려는 의도였지만,
 * 그 여정은 만료 뒤 무료 구간에서 그대로 살아 있다(스트릭으로 2칸·WOOP·잘한 일까지 연다).
 */
export function unlocksEverything(ent: Entitlement): boolean {
  return hasProAccess(ent);
}

/**
 * 트라이얼을 새로 시작해야 하는 사용자인가 — start-trial 호출 멱등 판정용.
 *
 * 켜지 않는 경우:
 *   - 이미 lifetime / subscription 결제자
 *   - trialEndsAt 이 한 번이라도 박혔던 사용자 (만료 여부 무관 — 재시작 차단)
 */
export function shouldStartTrial(
  claims: Record<string, unknown> | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!claims) return true;
  const ent = readEntitlement(claims, now);
  if (ent.kind === "lifetime" || ent.kind === "subscription") return false;
  if (isPositiveNumber(claims.trialEndsAt)) return false;
  return true;
}

/** Preserve legacy purchases; shared access is obtained from the verified server. */
export function chooseEntitlement(local: Entitlement, shared: Entitlement): Entitlement {
  if (local.kind === "lifetime" || shared.kind !== "membership" || !hasProAccess(shared)) return local;
  if (local.kind === "subscription" && local.expiresAt >= shared.expiresAt) return local;
  return shared;
}
