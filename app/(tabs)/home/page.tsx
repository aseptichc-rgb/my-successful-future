"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import {
  onDailyMotivationSnapshot,
  onFutureVisionSnapshot,
  onAffirmationCheckinSnapshot,
  getAffirmationLogYmds,
  getKstYmd,
} from "@/lib/firebase";
import { docKey } from "@/lib/docKey";
import { useTodayData } from "@/lib/today-context";
import { addKstDays } from "@/lib/kstDate";
import { currentHomeMode } from "@/lib/homeMode";
import { pickTodayPlan, pickTodayAffirmationIndex } from "@/lib/planRotation";
import { suggestStepUp } from "@/lib/goalStepUp";
import { WEEKLY_REVIEW_DAYS } from "@/lib/weeklyReview";
import { authedFetch } from "@/lib/authedFetch";
import { isPaymentRequired } from "@/lib/paymentRequired";
import { notifyAndroidWidgetRefresh } from "@/lib/widgetBridge";
import { refreshIosWidget } from "@/lib/iosWidget";
import {
  hasShownIosNotificationPrompt,
  isIosNotificationAvailable,
  syncIosNotifications,
} from "@/lib/notificationBridge";
import {
  buildNotificationTexts,
  decideEveningSlot,
  normalizeNotificationPrefs,
} from "@/lib/notificationPolicy";
import { fetchNotificationContent, type NotificationServerContent } from "@/lib/notificationSync";
import MotivationCard from "@/components/home/MotivationCard";
import TodayCard from "@/components/home/TodayCard";
import FutureVisionCard from "@/components/home/FutureVisionCard";
import NoticeSlot from "@/components/home/NoticeSlot";
import ExtraGoalRows from "@/components/home/ExtraGoalRows";
import DailyPlanCard from "@/components/home/DailyPlanCard";
import WeekRhythmRing from "@/components/home/WeekRhythmRing";
import ExecutionPlanSheet from "@/components/woop/ExecutionPlanSheet";
import type { CheckinSubmitResult } from "@/components/affirmations/AffirmationCheckin";
import TabHeader from "@/components/nav/TabHeader";
import SettingsButton from "@/components/nav/SettingsButton";
import { useLanguage } from "@/lib/i18n";
import type { DailyMotivation, FutureVision } from "@/types";
import TabBottomAd from "@/components/ads/TabBottomAd";

/* ─────────────────────────────────────────────────────────────────
 * Anima 오늘 탭 — "오늘 하나"
 * ─────────────────────────────────────────────────────────────────
 *  순서는 고정이다:
 *    알림 슬롯(최대 1장) → ① 오늘의 한마디(명언) → ② 오늘 카드(다짐 1줄 전사 + 목표 실행 체크)
 *    → 추가 목표 행 → 오늘의 if-then → ③ 7일 리듬 링
 *  선택 입력(잘한 일 · 내일 첫 행동 · 주간 회고)은 기록 탭으로, 내 꿈·다짐·목표·실행 설계
 *  편집은 내 꿈 탭으로 갔다 — 이 화면에 자유 입력칸은 없다(원탭 우선, 타이핑은 항상 선택).
 *
 *  ⚠️ 섹션 순서는 절대 고정이다 — 시간대에 따라 카드를 재배치하면 같은 버튼이
 *  매일 다른 자리에 오고, 습관이 학습하는 위치 단서(context cue)가 깨진다.
 *  homeMode 는 "무엇을 보여줄지"만 정하고 "어디에 둘지"는 절대 정하지 않는다.
 *
 *  · Large Title nav · Grouped Inset Lists · 오렌지 스트릭 칩(→ 성장 탭)
 * ────────────────────────────────────────────────────────────────── */

/** Long date for the Large Title subtitle ("2026년 5월 24일 화요일"). */
function formatLongDate(ymd: string, locale: string): string {
  const [y, m, d] = ymd.split("-").map((s) => parseInt(s, 10));
  if (!y || !m || !d) return ymd;
  try {
    const date = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat(
      locale === "ko" ? "ko-KR" : locale === "es" ? "es-ES" : locale === "zh" ? "zh-CN" : "en-US",
      { year: "numeric", month: "long", day: "numeric", weekday: "long", timeZone: "UTC" },
    ).format(date);
  } catch {
    return ymd;
  }
}

/** 헤더 우상단 스트릭 칩 — 탭하면 성장 탭. */
function HeaderChip({
  bg,
  ariaLabel,
  onClick,
  children,
}: {
  bg: string;
  ariaLabel: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:opacity-80 transition-opacity"
      style={{ background: bg }}
    >
      {children}
    </button>
  );
}

export default function HomeDashboardPage() {
  const router = useRouter();
  const { user, firebaseUser, refreshUser } = useAuth();
  const { t, locale } = useLanguage();

  // 미래의 나·목표는 홈에서 읽기 전용 — 수정은 /settings 에서. 항상 user 의 최신 값을 반영하도록
  // 별도 state 없이 user 에서 직접 파생한다(설정 화면에서 수정 후 돌아왔을 때 즉시 동기화).
  const goals = user?.goals ?? [];

  // 오늘 문서·날짜·해금 판정 — 탭들이 공유하는 컨텍스트(lib/today-context)에서 읽는다.
  const {
    uid,
    ymd,
    currentKey,
    entryLoaded,
    achievedGoals,
    goalSaving,
    toggleGoalAchieved: handleToggleGoalAchieved,
    plans,
    planUnlock,
    goalSlots: slots,
    proUnlockAll,
    yesterdayFirstAction,
  } = useTodayData();

  // 7일 리듬 링 — 최근 7일 체크인 날짜. null = 아직 로딩(또는 실패 → 링 생략).
  const [weekCheckedYmds, setWeekCheckedYmds] = useState<Set<string> | null>(null);
  // 체크인 직후 보상 — 이번 세션에서 방금 체크인했을 때만 채워진다.
  const [reward, setReward] = useState<CheckinSubmitResult | null>(null);
  // 오늘의 if-then 카드 CTA 가 여는 실행 설계 시트 — 기본은 빠른 설계(quick, 키보드 0회).
  const [planSheetOpen, setPlanSheetOpen] = useState(false);

  // 오늘의 동기부여/미래 일상 — 키 불일치(= 아직 이 계정·날짜의 스냅샷 없음)가 곧 로딩 상태다.
  const [motivationSnap, setMotivationSnap] = useState<{
    key: string;
    m: DailyMotivation | null;
  } | null>(null);
  const [motivationError, setMotivationError] = useState<string | null>(null);
  const ensureRequestedYmdRef = useRef<string | null>(null);
  const [alreadyCheckedInToday, setAlreadyCheckedInToday] = useState(false);

  const [visionSnap, setVisionSnap] = useState<{ key: string; v: FutureVision | null } | null>(
    null,
  );
  const [visionError, setVisionError] = useState<string | null>(null);
  const ensureRequestedVisionYmdRef = useRef<string | null>(null);

  // 시간대 모드는 "무엇을 보여줄지"만 정한다 — 섹션 순서는 절대 바뀌지 않는다.
  // (렌더마다 재계산해 화면을 열어둔 채 시간 경계를 넘겨도 다음 렌더에 반영된다.)
  const homeMode = currentHomeMode();

  // 알림에 실을 실제 콘텐츠(오늘의 명언 · 미완 과업 넛지)를 서버에서 한 번만 받아 둔다.
  // iOS 는 예약 시점에 문구가 확정돼 있어야 해서 필요하고, Android 는 Worker 가 발송 직전에
  // 직접 부르므로 불필요하다 — 그래서 iOS 에서만 호출한다(웹/Android 는 요청 자체가 없다).
  // 아래 sync 는 목표를 체크할 때마다 다시 도는데, 여기까지 매번 재요청하면 /api/widget/today 를
  // 연타하게 되므로 (계정, 날짜) 당 1회로 묶는다.
  const [notifContent, setNotifContent] = useState<{
    key: string;
    content: NotificationServerContent;
  } | null>(null);
  useEffect(() => {
    if (!firebaseUser || !isIosNotificationAvailable()) return;
    let cancelled = false;
    const key = docKey(firebaseUser.uid, ymd);
    void fetchNotificationContent().then((content) => {
      if (!cancelled) setNotifContent({ key, content });
    });
    return () => {
      cancelled = true;
    };
  }, [firebaseUser, ymd]);

  // iOS 로컬 알림 재동기화 — 홈 방문/목표 체크 때마다 14일 예약 창을 앞으로 밀고,
  // 오늘 목표를 모두 체크했으면 오늘 저녁 리마인더를 침묵시킨다("한 일에는 침묵",
  // lib/notificationPolicy). 그 침묵 자리에만 미완 과업 넛지가 대신 들어간다(총 발송량 증가 0).
  // 권한 프롬프트: 이 기기에서 아직 한 번도 안 띄웠으면 첫 홈 방문에서 1회 허용한다.
  // 과거처럼 "설정 저장·목표 100% 완주" 에만 묶으면 그 두 경로를 안 거친 대부분 사용자가
  // .notDetermined 로 남아 알림이 영영 예약되지 않았다(아침 다짐 알림 0건 버그).
  // 이후에는 목표를 방금 다 채운 순간(가치 체감 직후)에만 다시 허용 — 시스템 특성상
  // 이미 결정된 권한에는 프롬프트가 다시 뜨지 않으므로 중복 노출도 없다.
  // 웹/Android 에서는 no-op. entryLoaded 전에는 achievedGoals 가 비어 "미완료"로 오판하므로 대기.
  const allGoalsDoneToday =
    goals.length > 0 && goals.every((g) => achievedGoals.includes(g));
  useEffect(() => {
    if (!user || !entryLoaded) return;
    // 콘텐츠가 아직/영영 없어도 동기화는 진행한다 — 정적 폴백 문구로라도 알림은 나가야 한다.
    const content = notifContent?.key === currentKey ? notifContent.content : null;
    const prefs = normalizeNotificationPrefs(user.notificationPrefs);
    // 오늘 저녁 슬롯이 무엇을 보낼지는 **여기서** 정한다. 서버는 "넛지 허용일인가 + 밀린 게
    // 있는가" 까지만 판정해 문구를 내려주고, "오늘 할 일을 다 했는가" 는 이 화면만 안다.
    // 과업 넛지는 침묵할 자리에만 들어가므로, 그 자리가 아니면 아예 넘기지 않는다 —
    // 네이티브가 정책을 한 번 더 해석하지 않도록(플랫폼은 실행만) 판정을 여기서 닫는다.
    const eveningPendingTask =
      decideEveningSlot({
        todayActionsDone: allGoalsDoneToday,
        eveningEnabled: prefs.eveningEnabled,
        pendingTaskEnabled: prefs.pendingTaskEnabled,
        hasPendingTask: content?.eveningPendingTask != null,
        // 서버가 이미 넛지 허용일에만 문구를 실어 준다 — 있다는 것 자체가 허용일이라는 뜻.
        isNudgeDay: true,
      }) === "pendingTask"
        ? content?.eveningPendingTask
        : null;
    void syncIosNotifications({
      prefs,
      todayGoalDone: allGoalsDoneToday,
      allowPrompt: allGoalsDoneToday || !hasShownIosNotificationPrompt(),
      texts: buildNotificationTexts(t, {
        morningOverrides: content?.morningOverrides,
        eveningPendingTask,
      }),
    });
  }, [user, entryLoaded, allGoalsDoneToday, t, notifContent, currentKey]);

  useEffect(() => {
    if (!firebaseUser) return;
    const key = docKey(firebaseUser.uid, ymd);
    let cancelled = false;
    const unsub = onDailyMotivationSnapshot(
      firebaseUser.uid,
      ymd,
      (m) => {
        if (cancelled) return;
        setMotivationSnap({ key, m });
        if (m) setMotivationError(null);
        if (!m && ensureRequestedYmdRef.current !== ymd) {
          ensureRequestedYmdRef.current = ymd;
          authedFetch("/api/daily-motivation", {
            method: "POST",
            body: JSON.stringify({ ymd }),
          })
            .then(async (res) => {
              // 402 는 업그레이드 시트가 안내한다 — 인라인 에러로 같은 말을 겹치지 않는다.
              if (isPaymentRequired(res)) return;
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error((data as { error?: string }).error || "동기부여 카드를 만들지 못했어요.");
              }
            })
            .catch((err) => {
              if (cancelled) return;
              setMotivationError(err instanceof Error ? err.message : String(err));
            });
        }
      },
      // 구독 실패(권한/네트워크) 시 스켈레톤에 갇히지 않도록 로딩을 풀고 에러를 표시한다.
      // 이 키의 스냅샷이 이미 도착해 있었다면 화면의 카드는 유지한다.
      () => {
        if (cancelled) return;
        setMotivationSnap((cur) => (cur && cur.key === key ? cur : { key, m: null }));
        setMotivationError("동기부여 카드를 불러오지 못했어요.");
      },
    );
    return () => {
      cancelled = true;
      unsub();
    };
  }, [firebaseUser, ymd]);

  const handleRegenerateMotivation = useCallback(async () => {
    // Android intent 는 현재 탭 user-activation 이 살아 있는 첫 await 전에만 신호.
    // 네이티브가 짧게 유예한 후 실제 저장본을 다시 읽는다.
    notifyAndroidWidgetRefresh();
    setMotivationError(null);
    try {
      const res = await authedFetch("/api/daily-motivation", {
        method: "POST",
        body: JSON.stringify({ ymd, force: true }),
      });
      // Pro 전용 — 업그레이드 시트가 이미 떴으므로 조용히 종료한다.
      if (isPaymentRequired(res)) return;
      const data = (await res.json().catch(() => ({}))) as {
        motivation?: DailyMotivation;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "다시 받기에 실패했어요.");
      if (data.motivation) {
        setMotivationSnap({ key: currentKey, m: data.motivation });
      }
      // motivation 의 quote/author/goalsSnapshot 이 바뀌었으므로 iOS 위젯도 즉시 갱신.
      void refreshIosWidget();
    } catch (err) {
      setMotivationError(err instanceof Error ? err.message : String(err));
    }
  }, [currentKey, ymd]);

  /** 지금 계정·날짜의 동기부여 스냅샷 — 도착 전(키 불일치)에는 null = 로딩 중. */
  const curMotivation = motivationSnap?.key === currentKey ? motivationSnap : null;
  const motivation = curMotivation?.m ?? null;
  const motivationLoading = curMotivation === null;

  // ── 미래 일상 비전: 구독 + 캐시 미스 시 자동 생성 (동기부여 카드와 동일 패턴) ──
  // futurePersona 가 비어 있으면 빈 비전을 만들지 않고 CTA 만 보여준다(서버 호출 생략).
  useEffect(() => {
    if (!firebaseUser) return;
    const personaWritten = Boolean((user?.futurePersona ?? "").trim());
    const key = docKey(firebaseUser.uid, ymd);
    let cancelled = false;
    const unsub = onFutureVisionSnapshot(
      firebaseUser.uid,
      ymd,
      (v) => {
        if (cancelled) return;
        setVisionSnap({ key, v });
        // 새 비전이 도착하면(스냅샷/재생성 성공) 직전 재생성 오류 메시지는 더 이상 유효하지 않다.
        if (v) setVisionError(null);
        if (!v && personaWritten && ensureRequestedVisionYmdRef.current !== ymd) {
          ensureRequestedVisionYmdRef.current = ymd;
          authedFetch("/api/future-vision", {
            method: "POST",
            body: JSON.stringify({ ymd }),
          })
            .then(async (res) => {
              // 402 는 업그레이드 시트가 안내한다 — 인라인 에러로 같은 말을 겹치지 않는다.
              if (isPaymentRequired(res)) return;
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error((data as { error?: string }).error || "꿈이 이뤄진 하루를 만들지 못했어요.");
              }
              // 첫 생성으로 오늘 비전 문서가 생겼으니 iOS 위젯도 같은 하루를 받도록 한다.
              // Android 는 자동 생성(useEffect)에 user-activation 이 없어 정주기 폴백이 담당.
              void refreshIosWidget();
            })
            .catch((err) => {
              if (cancelled) return;
              setVisionError(err instanceof Error ? err.message : String(err));
            });
        }
      },
      (err) => {
        // 구독 자체가 실패(예: 규칙 미배포로 read 거부)하면 스켈레톤에 갇히지 않도록
        // 로딩을 풀고 오류 문구를 노출한다. 이미 도착한 이 키의 비전은 유지한다.
        if (cancelled) return;
        setVisionSnap((cur) => (cur && cur.key === key ? cur : { key, v: null }));
        setVisionError(err instanceof Error ? err.message : t("futureVision.error"));
      },
    );
    return () => {
      cancelled = true;
      unsub();
    };
  }, [firebaseUser, ymd, user?.futurePersona, t]);

  const handleRegenerateFutureVision = useCallback(async () => {
    notifyAndroidWidgetRefresh();
    setVisionError(null);
    try {
      const res = await authedFetch("/api/future-vision", {
        method: "POST",
        body: JSON.stringify({ ymd, force: true }),
      });
      // Pro 전용 — 업그레이드 시트가 이미 떴으므로 조용히 종료한다.
      if (isPaymentRequired(res)) return;
      const data = (await res.json().catch(() => ({}))) as {
        vision?: FutureVision;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "또 다른 하루를 그리지 못했어요.");
      if (data.vision) {
        setVisionSnap({ key: currentKey, v: data.vision });
      }
      // 재생성으로 오늘 비전 문서가 바뀌었으니 위젯도 깨워 같은 하루를 보게 한다
      //  (동기부여 카드 재생성과 동일 — 안 하면 위젯이 옛 비전을 들고 있어 앱과 불일치).
      void refreshIosWidget();
    } catch (err) {
      setVisionError(err instanceof Error ? err.message : String(err));
    }
  }, [currentKey, ymd]);

  /** 지금 계정·날짜의 비전 스냅샷 — 도착 전(키 불일치)에는 null = 로딩 중. */
  const curVision = visionSnap?.key === currentKey ? visionSnap : null;
  const vision = curVision?.v ?? null;
  const visionLoading = curVision === null;

  const handleSubmitMissionResponse = useCallback(
    async (text: string) => {
      notifyAndroidWidgetRefresh();
      const res = await authedFetch("/api/mission-response", {
        method: "POST",
        body: JSON.stringify({ ymd, text }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        isFirst?: boolean;
        identityTag?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) throw new Error(data.error || "응답을 저장하지 못했어요.");
      // mission response 가 영구화되면 affirmation 진척도가 함께 갱신될 수 있어 위젯도 깨운다.
      void refreshIosWidget();
      return { isFirst: Boolean(data.isFirst), identityTag: data.identityTag || "" };
    },
    [ymd],
  );

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onAffirmationCheckinSnapshot(firebaseUser.uid, ymd, (checked) => {
      setAlreadyCheckedInToday(checked);
    });
    return unsub;
  }, [firebaseUser, ymd]);

  /* ── 재약속 카드의 "지금 체크인하기" CTA ──
   * 오늘 카드는 항상 같은 자리(고정 순서 ②)에 있으므로 탭 전환이 필요 없다.
   * nonce 를 올려 매 클릭마다 이펙트를 재실행하고, 카드로 스크롤 + 첫 입력칸 포커스를 수행한다.
   * (setState 동일값은 no-op 이라 nonce 없이는 두 번째 클릭이 아무 일도 하지 않는다.) */
  const checkinAnchorRef = useRef<HTMLDivElement | null>(null);
  const [checkinCtaNonce, setCheckinCtaNonce] = useState(0);

  const handleCheckinCta = useCallback(() => {
    setCheckinCtaNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (checkinCtaNonce === 0) return; // 최초 마운트에는 동작하지 않는다
    // 렌더가 끝나 카드가 DOM 에 붙은 뒤에 스크롤해야 위치가 정확하다.
    const raf = requestAnimationFrame(() => {
      const el = checkinAnchorRef.current;
      if (!el) return;
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        // 다짐이 없어 체크인 카드가 없을 수 있다 — 포커스는 best-effort.
        el.querySelector<HTMLInputElement>("input:not([disabled])")?.focus({ preventScroll: true });
      } catch {
        /* smooth 스크롤 미지원 구형 웹뷰 — 카드는 이미 화면에 있다 */
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [checkinCtaNonce]);

  /* ── 7일 리듬 링 데이터 ──
   * 기존 /progress 조회 함수(getAffirmationLogYmds)를 재사용한다 — 신규 쿼리 없음.
   * 체크인 성공(alreadyCheckedInToday 전이)마다 다시 읽어 오늘 칸이 즉시 채워진다.
   * 실패해도 링만 생략하고 홈 나머지는 정상 동작한다. */
  useEffect(() => {
    if (!firebaseUser) return;
    let cancelled = false;
    getAffirmationLogYmds(firebaseUser.uid, addKstDays(ymd, -(WEEKLY_REVIEW_DAYS - 1)), ymd)
      .then((ymds) => {
        if (!cancelled) setWeekCheckedYmds(new Set(ymds));
      })
      .catch((err) => {
        console.error("[home] 주간 리듬 조회 실패(링 생략):", err);
        if (!cancelled) setWeekCheckedYmds(null);
      });
    return () => {
      cancelled = true;
    };
  }, [firebaseUser, ymd, alreadyCheckedInToday]);

  // iOS 홈/잠금화면 위젯: 홈 진입 시 오늘 카드를 한 번 받아 위젯 공유 캐시에 공급한다.
  // 위젯 익스텐션은 스스로 인증 호출을 못 하므로 앱이 데이터를 밀어 넣는다. 웹/안드로이드는 no-op.
  useEffect(() => {
    if (!firebaseUser) return;
    void refreshIosWidget();
  }, [firebaseUser, ymd]);

  const handleAffirmationCheckin = useCallback(
    async (entries: Array<{ index: number; text: string }>): Promise<CheckinSubmitResult> => {
      notifyAndroidWidgetRefresh();
      const res = await authedFetch("/api/affirmation-checkin", {
        method: "POST",
        body: JSON.stringify({ ymd, entries }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        matched?: boolean;
        streakCount?: number;
        mismatchedIndices?: number[];
        focusIndex?: number;
        depth?: "focus" | "full";
        evidenceVotes?: number;
        evidenceTag?: string;
        freezeUsed?: number;
        goalStreakCount?: number;
        growthVotes?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) throw new Error(data.error || "체크인을 저장하지 못했어요.");
      if (data.matched) {
        await refreshUser().catch(() => {});
        void refreshIosWidget();
      }
      return {
        matched: Boolean(data.matched),
        streakCount: Number(data.streakCount ?? 0),
        mismatchedIndices: data.mismatchedIndices,
        focusIndex: data.focusIndex,
        depth: data.depth,
        evidenceVotes: data.evidenceVotes,
        evidenceTag: data.evidenceTag,
        freezeUsed: data.freezeUsed,
        goalStreakCount: data.goalStreakCount,
        growthVotes: data.growthVotes,
      };
    },
    [ymd, refreshUser],
  );

  const futureText = user?.futurePersona || "";
  const streakCount = user?.affirmationStreak?.count ?? 0;
  const longDate = formatLongDate(ymd, locale);
  // 오늘의 if-then — 홈과 위젯이 같은 순수 회전(lib/planRotation)을 써 항상 일치한다.
  const todayPlan = pickTodayPlan(plans, uid, ymd);
  // 회전 대상 개수 — 카드의 "매일 하나씩 돌아가며" 안내 조건(회전과 같은 active 판정).
  const activePlanCount = plans.filter((p) => p.active !== false).length;

  const affirmations = user?.successAffirmations ?? [];
  // 오늘 새길 다짐 — 서버 체크인 트랜잭션과 같은 순수 함수를 공유하므로 판정이 어긋나지 않는다.
  const todayFocusIndex = pickTodayAffirmationIndex(uid, ymd, affirmations.length);

  // 오늘 확인할 목표는 첫 칸 하나(오늘 카드). 나머지(해금분)는 바로 아래 추가 목표 행에서 다룬다.
  const primaryGoal = (goals[0] ?? "").trim();

  // 스텝업 초안 — 첫 목표에 숫자가 있고 목표 달성 스트릭이 이어졌을 때만 나온다.
  const stepUpDraft = suggestStepUp(primaryGoal, user?.goalStreak?.count ?? 0);

  // 여정을 시작한 날(KST) — 리듬 링의 사전 적립 칸. Timestamp 형태가 깨져 있으면 생략한다.
  const onboardedYmd = (() => {
    const raw = user?.onboardedAt as { toDate?: () => Date } | undefined;
    if (!raw?.toDate) return null;
    try {
      return getKstYmd(raw.toDate());
    } catch {
      return null;
    }
  })();

  /* ───── render ───── */

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-[var(--bg-grouped)] pb-[calc(var(--tab-bar-h)+76px+env(safe-area-inset-bottom,0px))]">
      <TabHeader
        showLogo
        title={t("home.title")}
        subtitle={longDate}
        trailing={
          <>
            {/* 스트릭 칩 — 탭하면 성장 탭(히트맵·최고기록·정체성 장부). 탭 전환이라 replace. */}
            <HeaderChip
              bg="rgba(255,149,0,0.16)"
              ariaLabel={t("progress.chipAria")}
              onClick={() => router.replace("/progress")}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="var(--soul)" aria-hidden>
                <path d="M13 2L4.5 13.5h6L9 22l8.5-11.5h-6L13 2z" />
              </svg>
              <span className="text-[12px] font-semibold tracking-[0.4px] text-[var(--soul)]">
                {streakCount}
              </span>
            </HeaderChip>
            <SettingsButton />
          </>
        }
      />

      <main className="mx-auto w-full max-w-3xl">
        {/* ── 알림 슬롯 — 재약속·슬롯 해금·스텝업·선언 안내·스토어 리뷰·피드백·체험 배너 중 우선순위 1장만(lib/homeNotice) ── */}
        <NoticeSlot
          ymd={ymd}
          streak={user?.affirmationStreak}
          alreadyCheckedInToday={alreadyCheckedInToday}
          onCheckinCta={handleCheckinCta}
          declaration={affirmations[0] ?? ""}
          goal={primaryGoal}
          slots={slots}
          proUnlockAll={proUnlockAll}
          stepUpDraft={stepUpDraft}
          onEditAffirmations={() => router.push("/dream?sheet=affirmations")}
          onAddGoal={() => router.push("/dream?sheet=goals")}
          onRefineGoal={() => router.push("/dream?sheet=goals&refine=1")}
        />

        {/* ─── ① 오늘의 한마디 (명언 hero) ─── */}
        <div className="px-4 pt-4">
          <MotivationCard
            motivation={motivation}
            loading={motivationLoading}
            errorMessage={motivationError}
            onRegenerate={handleRegenerateMotivation}
            onSubmitResponse={handleSubmitMissionResponse}
            hasAffirmations={affirmations.length > 0}
          />
        </div>
        {motivationError && motivation && (
          <p className="mx-5 mt-3 text-[13px] text-[#FF3B30]">{motivationError}</p>
        )}

        {/* ─── ② 오늘 — 선언 1줄 전사 + 그 꿈을 사는 하루 + 목표 실행 체크(하루의 유일한 필수) ─── */}
        <div className="px-4 pt-5" ref={checkinAnchorRef}>
          <TodayCard
            affirmations={affirmations}
            focusIndex={todayFocusIndex}
            streakCount={streakCount}
            alreadyCheckedIn={alreadyCheckedInToday}
            reward={reward}
            onSubmitCheckin={handleAffirmationCheckin}
            onCheckedIn={setReward}
            goal={primaryGoal.length > 0 ? primaryGoal : null}
            goalAchieved={achievedGoals.includes(primaryGoal)}
            goalSaving={goalSaving}
            onToggleGoal={() => void handleToggleGoalAchieved(primaryGoal)}
            onSetGoal={() => router.push("/dream?sheet=goals")}
            visionSlot={
              <FutureVisionCard
                vision={vision}
                loading={visionLoading}
                errorMessage={visionError}
                onRegenerate={handleRegenerateFutureVision}
                hasFuturePersona={futureText.trim().length > 0}
                onWriteFuturePersona={() => router.push("/dream?sheet=futureSelf")}
              />
            }
          />
        </div>

        {/* ─── 추가로 해금한 목표 — 오늘 할 체크는 전부 이 화면에. 배지를 탭해 달성 토글(편집은 내 꿈 탭). ─── */}
        {goals.length > 1 && (
          <div className="mx-4 mt-3 overflow-hidden rounded-[12px] bg-[var(--bg-grouped-2)]">
            <ExtraGoalRows
              goals={goals}
              achievedGoals={achievedGoals}
              goalSaving={goalSaving}
              onToggle={(g) => void handleToggleGoalAchieved(g)}
              unlocked={slots.unlocked}
            />
          </div>
        )}

        {/* ─── 오늘의 if-then — 아침엔 전체, 그 외엔 한 줄 축약. 잠김/로딩 전엔 통째로 생략.
            잠긴 동안 남는 건 "어젯밤의 첫 행동" 뿐이다(잠금 예고는 내 꿈 탭의 익명 잠금 행 몫). ─── */}
        {(() => {
          if (!planUnlock) return null;
          const firstAction = homeMode === "morning" ? yesterdayFirstAction : null;
          if (planUnlock.kind !== "open" && !firstAction) return null;
          return (
            <div className="px-4 pt-4">
              <DailyPlanCard
                plan={todayPlan}
                activePlanCount={activePlanCount}
                yesterdayFirstAction={firstAction}
                compact={homeMode !== "morning"}
                unlock={planUnlock}
                onCreateCta={() => setPlanSheetOpen(true)}
              />
            </div>
          );
        })()}

        {/* ─── ③ 7일 리듬 링 — 무한 카운터 대신 손에 닿는 분모 ───
            다짐이 없으면 체크인할 행동 자체가 없다 — 0/7 링은 의미 없는 잔소리가 되므로 숨긴다. */}
        {affirmations.length > 0 && weekCheckedYmds && (
          <div className="px-4 pt-4">
            <WeekRhythmRing
              todayYmd={ymd}
              checkedYmds={weekCheckedYmds}
              startedYmd={onboardedYmd}
            />
          </div>
        )}
        {/* 광고 자리 — 웹·스토어 앱에선 렌더 없음, 토스 미니앱만 하단 배너(components/ads/TabBottomAd). */}
        <TabBottomAd placement="home" />
      </main>

      {/* 실행 설계 시트 — if-then 카드 CTA 로 이 자리에서 바로 연다(탭 이동 없음). */}
      {planSheetOpen && (
        <ExecutionPlanSheet
          uid={uid}
          goals={goals}
          identityLabels={user?.identities?.labels ?? []}
          onClose={() => setPlanSheetOpen(false)}
        />
      )}
    </div>
  );
}
