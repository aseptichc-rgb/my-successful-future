/**
 * 광고 이용권(adPass) 발급 규칙 — 순수 함수(서버 라우트와 단위 테스트가 공유).
 *
 * 토스 미니앱은 유료 결제를 유도하지 않고 광고로 수익을 낸다. 14일 AI 체험이 끝난 사용자가
 * 보상형 광고 1편을 끝까지 보면 AI 맞춤 기능을 AD_PASS_DURATION_MS 동안 다시 쓸 수 있다.
 *
 * 왜 "이미 유효하면 발급 거절" 인가:
 *   앱인토스 보상형 광고는 서버 측 시청 검증(SSV)을 제공하지 않아, 서버는 클라이언트의 "봤다" 를
 *   그대로 믿을 수밖에 없다. 유효한 이용권 위에 계속 쌓을 수 있게 두면 호출만 반복해 기간을
 *   무한히 늘릴 수 있다. 만료된 뒤에만 새로 열게 하면 악용해도 "하루 한 번 요청" 이 상한이고,
 *   그 비용(하루치 Gemini 호출)은 감당 가능한 수준이다.
 */

/** 광고 1편으로 여는 AI 이용 시간 — 하루 한 번 앱을 여는 습관 앱의 리듬에 맞춘다. */
export const AD_PASS_DURATION_MS = 24 * 60 * 60 * 1000;

export type AdPassDecision =
  | { granted: true; expiresAt: number }
  | { granted: false; reason: "already_active"; expiresAt: number };

/**
 * @param currentUntil 현재 claim 의 만료 시각(ms). 없거나 잘못된 값이면 null.
 * @param now          기준 시각(ms).
 */
export function decideAdPass(currentUntil: unknown, now: number): AdPassDecision {
  const active =
    typeof currentUntil === "number" && Number.isFinite(currentUntil) && currentUntil > now;
  if (active) return { granted: false, reason: "already_active", expiresAt: currentUntil };
  return { granted: true, expiresAt: now + AD_PASS_DURATION_MS };
}
