/**
 * 앱인토스 광고 단일 진입점 — 광고 그룹 ID·지원 여부·전면/보상형 노출을 한곳에서 다룬다.
 *
 * 수익 구조(유료 결제 없음):
 *   - 보상형: 14일 AI 체험이 끝난 사용자가 원할 때 1편 보고 AI 맞춤 기능을 24시간 연다(서버 adPass).
 *   - 배너:   오늘·기록·성장 탭 콘텐츠 맨 아래에 1개씩(상단 금지 정책).
 *   - 전면:   성장 탭/지난 기록 진입 같은 화면 전환 시점에만, KST 하루 1회. 첫 화면·종료 시 금지.
 *
 * ⚠️ 광고 그룹 ID 를 소스에 하드코딩하지 않는다. 빌드 시 NEXT_PUBLIC_TOSS_AD_*_ID 로 주입한다
 *    (vite.config.ts 가 값이 없으면 운영 빌드를 막는다 — 테스트 ID 로 출시해 수익 0 이 되는 사고 방지).
 *    QR 테스트(private-apps)와 로컬 개발에서는 항상 테스트 ID 를 쓴다. 실제 ID 로 테스트하면 정책 위반.
 *
 * 모든 함수는 throw 하지 않는다. 광고가 없거나(no fill) 미지원 토스 앱 버전이어도 앱은 그대로 동작해야
 * 한다(정책: 광고 미노출 시에도 서비스 정상 이용).
 */
import { loadFullScreenAd, showFullScreenAd, TossAds } from '@apps-in-toss/web-framework';
import { todayKstYmd } from '../lib/kstDate';

/** 앱인토스 공식 테스트 광고 그룹 ID. */
const TEST_AD_IDS = {
  banner: 'ait-ad-test-banner-id',
  rewarded: 'ait-ad-test-rewarded-id',
  interstitial: 'ait-ad-test-interstitial-id',
} as const;

export type AdSlot = keyof typeof TEST_AD_IDS;

const RELEASE_AD_IDS: Record<AdSlot, string> = {
  banner: process.env.NEXT_PUBLIC_TOSS_AD_BANNER_ID ?? '',
  rewarded: process.env.NEXT_PUBLIC_TOSS_AD_REWARDED_ID ?? '',
  interstitial: process.env.NEXT_PUBLIC_TOSS_AD_INTERSTITIAL_ID ?? '',
};

/** 콘솔 QR 테스트 번들은 private-apps 도메인에서 열린다 — 실제 광고 ID 를 쓰면 정책 위반. */
function isPrivateTestHost(): boolean {
  return typeof location !== 'undefined' && location.hostname.includes('.private-apps.');
}

export function adGroupId(slot: AdSlot): string {
  if (import.meta.env.DEV || isPrivateTestHost()) return TEST_AD_IDS[slot];
  return RELEASE_AD_IDS[slot] || TEST_AD_IDS[slot];
}

function safe<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch { return fallback; }
}

export const isFullScreenAdSupported = () =>
  safe(() => loadFullScreenAd.isSupported() && showFullScreenAd.isSupported(), false);
export const isBannerSupported = () =>
  safe(() => TossAds.initialize.isSupported() && TossAds.attachBanner.isSupported(), false);

// ── 배너 초기화(앱 루트에서 1회) ─────────────────────────────────────────
let bannerInit: Promise<boolean> | null = null;

/** TossAds SDK 초기화. 여러 배너가 동시에 불러도 한 번만 실행된다. 실패하면 false. */
export function initBanners(): Promise<boolean> {
  if (bannerInit) return bannerInit;
  bannerInit = new Promise<boolean>((resolve) => {
    if (!isBannerSupported()) { resolve(false); return; }
    try {
      TossAds.initialize({ callbacks: { onInitialized: () => resolve(true), onInitializationFailed: () => resolve(false) } });
    } catch { resolve(false); }
  });
  return bannerInit;
}

// ── 전면/보상형: load → show → load 순서 ────────────────────────────────
/** 광고 그룹별 프리로드 상태. 같은 adGroupId 는 한 번에 하나만 프리로드된다. */
const loaded: Record<'rewarded' | 'interstitial', boolean> = { rewarded: false, interstitial: false };
const loading: Record<'rewarded' | 'interstitial', boolean> = { rewarded: false, interstitial: false };

/** 다음 노출을 위해 미리 불러온다. 이미 불러왔거나 불러오는 중이면 no-op. */
export function preloadFullScreenAd(slot: 'rewarded' | 'interstitial'): void {
  if (loaded[slot] || loading[slot] || !isFullScreenAdSupported()) return;
  loading[slot] = true;
  try {
    loadFullScreenAd({
      options: { adGroupId: adGroupId(slot) },
      onEvent: (event) => { if (event.type === 'loaded') { loaded[slot] = true; loading[slot] = false; } },
      onError: () => { loading[slot] = false; },
    });
  } catch { loading[slot] = false; }
}

export function isFullScreenAdReady(slot: 'rewarded' | 'interstitial'): boolean {
  return loaded[slot];
}

export type FullScreenResult = 'rewarded' | 'dismissed' | 'unavailable';

/**
 * 프리로드된 전면/보상형 광고를 띄우고 닫힐 때까지 기다린다.
 *   'rewarded'    — 보상형을 끝까지 봤다(userEarnedReward). 보상은 이것만 근거로 준다.
 *   'dismissed'   — 닫았다(보상형이면 중도 종료 → 보상 없음).
 *   'unavailable' — 미지원·미로드·노출 실패.
 * 닫힌 뒤에는 다음 노출을 위해 다시 프리로드한다.
 */
export function showPreloadedAd(slot: 'rewarded' | 'interstitial'): Promise<FullScreenResult> {
  if (!loaded[slot] || !isFullScreenAdSupported()) {
    preloadFullScreenAd(slot);
    return Promise.resolve('unavailable');
  }
  loaded[slot] = false;
  return new Promise<FullScreenResult>((resolve) => {
    let earned = false;
    let settled = false;
    const finish = (result: FullScreenResult) => {
      if (settled) return;
      settled = true;
      preloadFullScreenAd(slot);
      resolve(result);
    };
    try {
      showFullScreenAd({
        options: { adGroupId: adGroupId(slot) },
        onEvent: (event) => {
          if (event.type === 'userEarnedReward') earned = true;
          else if (event.type === 'dismissed') finish(earned ? 'rewarded' : 'dismissed');
          else if (event.type === 'failedToShow') finish('unavailable');
        },
        onError: () => finish('unavailable'),
      });
    } catch { finish('unavailable'); }
  });
}

// ── 전면 광고 빈도 제한 ─────────────────────────────────────────────────
const INTERSTITIAL_DAY_KEY = 'anima:toss:interstitialDay';
/** 앱을 연 직후엔 전면 광고를 띄우지 않는다(정책: 진입 직후 노출 금지). */
const INTERSTITIAL_MIN_SESSION_MS = 60_000;
const sessionStartedAt = Date.now();

function readStoredDay(): string | null {
  return safe(() => localStorage.getItem(INTERSTITIAL_DAY_KEY), null);
}

/**
 * 화면 전환 시점에 호출. 오늘(KST) 이미 한 번 봤거나, 앱을 연 지 얼마 안 됐거나,
 * 광고가 준비되지 않았으면 아무것도 하지 않는다. 사용자를 기다리게 하지 않도록 프리로드된
 * 광고만 띄운다.
 */
export function maybeShowInterstitial(): void {
  const today = todayKstYmd();
  if (readStoredDay() === today) return;
  if (Date.now() - sessionStartedAt < INTERSTITIAL_MIN_SESSION_MS) { preloadFullScreenAd('interstitial'); return; }
  if (!isFullScreenAdReady('interstitial')) { preloadFullScreenAd('interstitial'); return; }
  safe(() => localStorage.setItem(INTERSTITIAL_DAY_KEY, today), undefined);
  void showPreloadedAd('interstitial');
}
