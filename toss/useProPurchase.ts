/**
 * 토스 빌드용 useProPurchase — 결제를 아예 지원하지 않는 스텁.
 *
 * 토스 미니앱은 유료 상품을 팔지 않고 광고로 운영한다(외부 스토어 결제 안내는 앱인토스 정책 위반).
 * 공통 온보딩·설정이 쓰는 결제 훅을 vite alias 로 이 파일로 바꿔 끼워, 스토어 결제 브릿지와
 * 그 의존성(네이티브 인증 브릿지)이 토스 번들에 들어오지 않게 한다. available=false 이므로
 * 온보딩 평생권 제안(lib/onboardingOffer)도 열리지 않는다.
 */
import { isPaidPro } from '../lib/entitlement';
import type { ProPurchase, PurchaseSource } from '../lib/proPurchaseTypes';
import { useAuth } from './auth-context';

const unavailable = async (source?: PurchaseSource) => { void source; return false; };

export type { ProPurchase, PurchaseSource };

export function useProPurchase(): ProPurchase {
  const { entitlement } = useAuth();
  return {
    available: false,
    price: null,
    proActive: isPaidPro(entitlement),
    purchasing: false,
    restoring: false,
    needsAccount: false,
    notice: null,
    clearNotice: () => {},
    purchase: unavailable,
    restore: () => unavailable(),
  };
}
