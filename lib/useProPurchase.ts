"use client";

/**
 * Anima Pro(평생 이용권) 구매·복원 공용 훅 — 설정(ANIMA PRO 섹션)과 온보딩 직후 제안 화면이 함께 쓴다.
 *
 * 원래 app/settings/page.tsx 안에 있던 코드(가격 조회, 권한 조회, 안드로이드 브릿지 토큰 프리페치,
 * 네이티브 결제 완료 대기 폴링, 언마운트 시 폴링 취소)를 동작 그대로 옮겼다. 두 화면이 같은 규칙을
 * 봐야 한쪽만 고쳐지는 회귀가 없다(DRY).
 *
 * 게스트(익명 계정) 규칙: 익명 계정으로 산 평생권은 기기 변경·로그아웃 시 되찾을 수 없고,
 * 영수증 재사용 차단(verify-apple 409) 때문에 새 계정에서 복원도 막힌다. 그래서 needsAccount 가
 * true 면 purchase() 는 결제를 시작하지 않고, 화면은 구매 대신 계정 연결(/signup)을 보여준다.
 */
import { useEffect, useRef, useState } from "react";
import { useAuth, fetchNativeBridgeToken } from "@/lib/auth-context";
import { useClientValue } from "@/lib/useClientValue";
import { useLanguage } from "@/lib/i18n";
import {
  isIosPurchaseAvailable,
  getIosProPrice,
  purchaseIosPro,
  restoreIosPro,
  initIosPurchaseListener,
} from "@/lib/iosPurchase";
import {
  isAndroidPurchaseAvailable,
  getAndroidProPrice,
  purchaseAndroidPro,
  restoreAndroidPro,
} from "@/lib/androidPurchase";
import { isPaidPro, readEntitlement } from "@/lib/entitlement";
import { detectPurchaseEnv } from "@/lib/purchaseEnv";
import { detectEventPlatform, track } from "@/lib/track";
import { isAndroidApp, notifyAndroidPurchase, notifyAndroidRestore } from "@/lib/widgetBridge";
import { PURCHASES_ENABLED } from "@/lib/constants/billing";
import type { ProNotice, ProPurchase, PurchaseSource } from "@/lib/proPurchaseTypes";

/** 결제 대기 폴링 시작 간격(ms). 이후 백오프로 늘어난다. */
const ENTITLEMENT_POLL_INTERVAL_MS = 2_000;
/** 폴링 백오프 상한(ms) — getIdTokenResult(true) 강제 갱신 호출 빈도를 낮춰 토큰 스로틀을 피한다. */
const ENTITLEMENT_POLL_MAX_INTERVAL_MS = 5_000;
/** 백오프 배수 — 폴링 간격을 매 회 이만큼 늘린다. */
const ENTITLEMENT_POLL_BACKOFF = 1.5;
/** 결제 시트에서 복귀(visible)한 뒤, 권한 없음을 미완료로 판정하기까지의 유예 폴링 횟수. */
const ENTITLEMENT_RETURN_GRACE_POLLS = 3;
/** 페이지가 계속 보이는(hidden 전이 없던) 상태에서의 대기 상한 — 네이티브가 결제 시트도 못 띄우고 즉시 종료한 실패를 빠르게 감지. */
const ENTITLEMENT_VISIBLE_TIMEOUT_MS = 45_000;
/** 복원은 결제 시트가 없으므로 더 짧게 기다린다. */
const ENTITLEMENT_RESTORE_TIMEOUT_MS = 30_000;
/** 결제 시트가 오래 떠 있어도 무한 대기는 막는 절대 상한 — 진행 중 결제를 끊지 않도록 넉넉히. */
const ENTITLEMENT_HARD_CEILING_MS = 5 * 60_000;

export type { ProNotice, ProPurchase, PurchaseSource };

type TokenUser = {
  getIdTokenResult: (force?: boolean) => Promise<{ claims: Record<string, unknown> }>;
};

/**
 * 네이티브 결제 브릿지(anima://purchase)는 서버가 해당 uid 에 paid claim 을 박는 것으로 완료된다.
 * 웹은 같은 uid 이므로 getIdToken(true) 강제 갱신으로 새 claim 을 감지한다(별도 토큰 전달 불필요).
 *
 * 복귀 감지는 폴링 샘플링 대신 visibilitychange 이벤트로 한다 — 반투명 결제 액티비티/짧은 브릿지가
 * 폴링 간격 사이에 hidden→visible 로 스쳐 지나가도 이벤트는 그 전이를 놓치지 않는다.
 *
 * 종료 규칙:
 *   · paid claim 감지 → true.
 *   · 결제 시트를 봤다가(hidden) 돌아온(visible) 뒤 유예 폴링 안에도 권한이 없으면 → false(취소/실패).
 *   · 한 번도 hidden 이 안 됐고 보이는 채로 상한 초과 → false(네이티브 즉시 종료 = 미로그인/상품조회 실패 등).
 *   · 결제 시트가 떠 있는(hidden) 동안은 상한을 적용하지 않아 진행 중 결제를 끊지 않는다(절대 상한만 방어).
 */
async function waitForNativeEntitlement(
  user: TokenUser,
  { maxMs = ENTITLEMENT_VISIBLE_TIMEOUT_MS, intervalMs = ENTITLEMENT_POLL_INTERVAL_MS, signal }: {
    maxMs?: number;
    intervalMs?: number;
    /** 언마운트 시 폴링을 즉시 중단하기 위한 신호(백그라운드 폴링·토큰 스로틀 방지). */
    signal?: AbortSignal;
  } = {},
): Promise<boolean> {
  const hasDocument = typeof document !== "undefined";
  let sawHidden = false;
  let visible = hasDocument ? document.visibilityState !== "hidden" : true;
  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      sawHidden = true;
      visible = false;
    } else {
      visible = true;
    }
  };
  if (hasDocument) document.addEventListener("visibilitychange", onVisibility);

  try {
    const start = Date.now();
    let pollsAfterReturn = 0;
    let currentInterval = intervalMs;
    for (;;) {
      if (signal?.aborted) return false;
      try {
        const tr = await user.getIdTokenResult(true);
        const ent = readEntitlement(tr.claims);
        if (ent.kind === "lifetime" || ent.kind === "subscription") return true;
      } catch {
        // 토큰 갱신 일시 실패 — 다음 폴링에서 재시도.
      }

      const elapsed = Date.now() - start;
      if (elapsed >= ENTITLEMENT_HARD_CEILING_MS) return false;
      if (visible) {
        if (sawHidden) {
          pollsAfterReturn += 1;
          if (pollsAfterReturn >= ENTITLEMENT_RETURN_GRACE_POLLS) return false;
        } else if (elapsed >= maxMs) {
          return false;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, currentInterval));
      currentInterval = Math.min(
        Math.round(currentInterval * ENTITLEMENT_POLL_BACKOFF),
        ENTITLEMENT_POLL_MAX_INTERVAL_MS,
      );
    }
  } finally {
    if (hasDocument) document.removeEventListener("visibilitychange", onVisibility);
  }
}

/** 안드로이드 앱(TWA)은 웹 Digital Goods 위임이 Android 13+ 에서 깨지므로 네이티브 브릿지로 결제한다. */
function usesAndroidBridge(): boolean {
  return isAndroidApp() && !isIosPurchaseAvailable();
}

export function useProPurchase(): ProPurchase {
  const { firebaseUser, isGuest } = useAuth();
  const { t } = useLanguage();
  const available = useClientValue(detectPurchaseEnv, false);

  const [proActive, setProActive] = useState(false);
  const [price, setPrice] = useState<string | null>(null);
  const [purchasing, setPurchasing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState<ProNotice | null>(null);
  // 안드로이드 결제 브릿지에 실어 보낼 세션 토큰을 미리 받아 둔다. 클릭 시점에 fetch 를 await 하면
  // 그 사이 user-activation 이 만료돼 결제 intent 가 Chrome 게이트에 걸릴 수 있다.
  const bridgeTokenRef = useRef<string | null>(null);
  // 결제/복원 대기 폴링 취소용 — 언마운트 또는 다른 결제 액션 시작 시 이전 폴링을 끊는다.
  const pollAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => pollAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!available) return;
    const iosOk = isIosPurchaseAvailable();
    const digitalGoodsOk = isAndroidPurchaseAvailable();
    if (iosOk) initIosPurchaseListener();
    let cancelled = false;
    void (async () => {
      try {
        const nextPrice = iosOk
          ? await getIosProPrice()
          : digitalGoodsOk
            ? await getAndroidProPrice()
            : null;
        if (!cancelled && nextPrice) setPrice(nextPrice);
      } catch (err) {
        console.warn("[pro] 가격 조회 실패(가격 없이 표시):", err instanceof Error ? err.message : String(err));
      }
      if (!firebaseUser) return;
      try {
        const tokenResult = await firebaseUser.getIdTokenResult();
        const ent = readEntitlement(tokenResult.claims as Record<string, unknown>);
        if (!cancelled) setProActive(isPaidPro(ent));
      } catch {
        // 권한 조회 실패 — 구매 버튼은 그대로 노출(복원/구매로 봉합 가능).
      }
      if (usesAndroidBridge()) {
        try {
          const token = await fetchNativeBridgeToken(firebaseUser);
          if (!cancelled && token) bridgeTokenRef.current = token;
        } catch {
          // 프리페치 실패는 무해 — 구매 시 한 번 더 받아온다.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [available, firebaseUser]);

  const startPoll = (): AbortController => {
    pollAbortRef.current?.abort();
    const controller = new AbortController();
    pollAbortRef.current = controller;
    return controller;
  };

  const grant = (titleKey: "settings.pro.purchaseDone" | "settings.pro.restoreDone"): true => {
    setProActive(true);
    setNotice({ title: t(`${titleKey}.title`), description: t(`${titleKey}.desc`), tone: "success" });
    return true;
  };

  const purchase = async (source: PurchaseSource): Promise<boolean> => {
    if (!PURCHASES_ENABLED || isGuest) return false;
    if (purchasing || restoring) return false; // 이중 실행/상호 충돌 방지.
    // 완료(purchase_completed)는 서버 검증 라우트가 남기므로 여기선 "눌렀다" 만.
    track("purchase_started", { platform: detectEventPlatform(), source });
    const controller = startPoll();
    setPurchasing(true);
    try {
      if (usesAndroidBridge()) {
        // 미리 받아 둔 토큰이 있으면 await 없이 동기 발화 — user-activation 게이트를 확실히 통과한다.
        const bridgeToken =
          bridgeTokenRef.current ?? (await fetchNativeBridgeToken(firebaseUser));
        notifyAndroidPurchase(bridgeToken ?? undefined);
        const ok = firebaseUser
          ? await waitForNativeEntitlement(firebaseUser, { signal: controller.signal })
          : false;
        if (ok) return grant("settings.pro.purchaseDone");
        // 언마운트로 중단된 경우엔 띄울 화면이 없다.
        if (!controller.signal.aborted) {
          setNotice({
            title: t("settings.pro.purchaseIncomplete.title"),
            description: t("settings.pro.purchaseIncomplete.desc"),
            tone: "error",
          });
        }
        return false;
      }

      const outcome = isIosPurchaseAvailable() ? await purchaseIosPro() : await purchaseAndroidPro();
      if (outcome.status === "success") return grant("settings.pro.purchaseDone");
      if (outcome.status === "pending") {
        setNotice({
          title: t("settings.pro.pending.title"),
          description: t("settings.pro.pending.desc"),
          tone: "success",
        });
      } else if (outcome.status === "error") {
        setNotice({
          title: t("settings.pro.purchaseFailed.title"),
          description: outcome.message || t("settings.pro.purchaseFailed.desc"),
          tone: "error",
        });
      }
      // cancelled 는 사용자의 정상 취소 — 안내 없이 조용히 종료.
      return false;
    } catch (err) {
      console.error("[pro] 결제 실패:", err instanceof Error ? err.message : String(err));
      setNotice({
        title: t("settings.pro.purchaseFailed.title"),
        description: t("settings.pro.purchaseFailed.desc"),
        tone: "error",
      });
      return false;
    } finally {
      setPurchasing(false);
    }
  };

  const restore = async (): Promise<boolean> => {
    if (purchasing || restoring) return false;
    const controller = startPoll();
    setRestoring(true);
    const restoreNone = (description?: string) =>
      setNotice({
        title: t("settings.pro.restoreNone.title"),
        description: description || t("settings.pro.restoreNone.desc"),
        tone: "error",
      });
    try {
      if (usesAndroidBridge()) {
        notifyAndroidRestore();
        const ok = firebaseUser
          ? await waitForNativeEntitlement(firebaseUser, {
              maxMs: ENTITLEMENT_RESTORE_TIMEOUT_MS,
              signal: controller.signal,
            })
          : false;
        if (ok) return grant("settings.pro.restoreDone");
        if (!controller.signal.aborted) restoreNone();
        return false;
      }

      const outcome = isIosPurchaseAvailable() ? await restoreIosPro() : await restoreAndroidPro();
      if (outcome.status === "success") return grant("settings.pro.restoreDone");
      if (outcome.status === "error") restoreNone(outcome.message);
      return false;
    } catch (err) {
      console.error("[pro] 복원 실패:", err instanceof Error ? err.message : String(err));
      restoreNone();
      return false;
    } finally {
      setRestoring(false);
    }
  };

  return {
    available,
    price,
    proActive,
    purchasing,
    restoring,
    needsAccount: isGuest,
    notice,
    clearNotice: () => setNotice(null),
    purchase,
    restore,
  };
}
