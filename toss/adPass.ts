/**
 * 보상형 광고 → AI 이용권(adPass) 흐름. 페이월 시트와 홈 안내 카드가 같은 함수를 쓴다(DRY).
 *
 *   1) 프리로드된 보상형 광고 노출 → userEarnedReward 를 받았을 때만 다음 단계
 *   2) POST /api/toss/ad-pass  (서버가 claim adPassUntil 을 박는다)
 *   3) getIdToken(true) 로 새 claim 이 실린 토큰을 받아 즉시 AI 게이트 통과
 */
import { getAuth_ } from '../lib/firebase';
import { clearPaymentRequired } from '../lib/paymentRequired';
import { authedFetch } from './authedFetch';
import { preloadFullScreenAd, showPreloadedAd } from './ads';

export type AdPassOutcome =
  /** 이용권이 열렸다(또는 이미 열려 있었다). */
  | 'unlocked'
  /** 광고를 끝까지 보지 않았다 — 보상 없음, 조용히 종료. */
  | 'skipped'
  /** 지금 보여줄 광고가 없다(no fill·미지원 버전·로딩 중). 잠시 후 다시. */
  | 'no_ad'
  /** 광고는 봤지만 서버 반영에 실패했다. */
  | 'error';

export function prepareAdPass(): void {
  preloadFullScreenAd('rewarded');
}

/** 절대 throw 하지 않는다 — 모든 실패는 AdPassOutcome 으로 돌려준다(호출부는 결과 문구만 띄운다). */
export async function unlockAiWithAd(refreshUser: () => Promise<void>): Promise<AdPassOutcome> {
  try {
    const result = await showPreloadedAd('rewarded');
    if (result === 'unavailable') return 'no_ad';
    if (result === 'dismissed') return 'skipped';
    const response = await authedFetch('/api/toss/ad-pass', { method: 'POST' });
    if (!response.ok) return 'error';
    await getAuth_().currentUser?.getIdToken(true);
    await refreshUser();
    clearPaymentRequired();
    return 'unlocked';
  } catch {
    return 'error';
  }
}

/** 사용자에게 보여줄 결과 문구. unlocked 는 화면이 바뀌므로 문구가 필요 없다. */
export function adPassMessage(outcome: AdPassOutcome): string {
  switch (outcome) {
    case 'no_ad': return '지금은 볼 수 있는 광고가 없어요. 잠시 후 다시 시도해 주세요.';
    case 'skipped': return '광고를 끝까지 보면 AI 맞춤 기능이 열려요.';
    case 'error': return 'AI 기능을 열지 못했어요. 잠시 후 다시 시도해 주세요.';
    case 'unlocked': return '';
  }
}
