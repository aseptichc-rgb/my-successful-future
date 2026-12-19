/**
 * POST /api/toss/ad-pass — 토스 미니앱에서 보상형 광고를 끝까지 본 사용자에게 AI 이용권을 연다.
 *
 * 토스 버전은 유료 결제를 팔지 않는다. 14일 AI 체험이 끝난 뒤에는 보상형 광고 1편으로
 * AI 맞춤 기능을 24시간 다시 쓸 수 있게 해, 결제 대신 광고 시청이 수익이 되게 한다.
 *
 * 흐름: 클라이언트가 showFullScreenAd 의 userEarnedReward 를 받은 뒤 이 라우트를 호출 →
 *       서버가 custom claim adPassUntil 을 박는다 → 클라이언트는 getIdToken(true) 로 새 토큰을 받아
 *       즉시 requirePaidUser / canUseAiFeatures 게이트를 통과한다(판정은 lib/entitlement 한 곳).
 *
 * 대상 제한: 토스 세션으로 만든 계정(claim tossApp === TOSS_APP_NAME)만. 웹·스토어 앱 사용자가
 *           이 라우트로 Pro 권한을 우회해 얻지 못하게 한다.
 * 발급 규칙: [lib/adPass.ts] — 유효한 이용권 위에는 쌓지 않는다(시청 검증이 없으므로 무한 연장 방지).
 *
 * 응답:
 *   200 { ok: true, granted: true,  expiresAt }   새로 발급
 *   200 { ok: true, granted: false, expiresAt }   이미 유효(멱등 — 클라는 그대로 토큰만 갱신)
 *   401 { error }  인증 없음/만료
 *   403 { error }  토스 미니앱 계정이 아님
 *   500 { error }
 */
import { NextRequest, NextResponse } from "next/server";
import { getAdminAuth } from "@/lib/firebase-admin";
import { verifyRequestUser, AuthError } from "@/lib/authServer";
import { AD_PASS_CLAIM } from "@/lib/entitlement";
import { decideAdPass } from "@/lib/adPass";
import { TOSS_APP_NAME } from "@/lib/tossOrigins";
import { logEvent } from "@/lib/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  try {
    const me = await verifyRequestUser(request);
    const auth = getAdminAuth();
    // ID 토큰의 claim 은 최대 1시간 낡을 수 있다 — 판정·머지는 Auth 의 최신 claim 으로 한다.
    // setCustomUserClaims 는 전체 덮어쓰기라 기존 claim(tossApp·trialEndsAt 등)을 반드시 보존한다.
    const record = await auth.getUser(me.uid);
    const claims: Record<string, unknown> = { ...(record.customClaims ?? {}) };
    if (claims.tossApp !== TOSS_APP_NAME) {
      return json({ error: "Ad rewards are only available in the Toss mini-app." }, 403);
    }

    const decision = decideAdPass(claims[AD_PASS_CLAIM], Date.now());
    if (decision.granted) {
      await auth.setCustomUserClaims(me.uid, { ...claims, [AD_PASS_CLAIM]: decision.expiresAt });
    }
    await logEvent({ uid: me.uid, name: "ad_pass_granted", props: { granted: decision.granted } });
    return json({ ok: true, granted: decision.granted, expiresAt: decision.expiresAt });
  } catch (err) {
    if (err instanceof AuthError) return json({ error: err.message }, err.status);
    console.error("[toss/ad-pass] 실패:", err instanceof Error ? err.message : String(err));
    return json({ error: "Couldn't unlock AI features. Please try again." }, 500);
  }
}
