import { useEffect, useRef, useState } from 'react';
import { TossAds } from '@apps-in-toss/web-framework';
import { adGroupId, initBanners } from '../ads';

/**
 * 탭 화면 콘텐츠 맨 아래에 붙는 앱인토스 배너 1개.
 * 공통 화면은 `@/components/ads/TabBottomAd`(웹·스토어 앱에선 아무것도 안 그림)를 렌더하고,
 * 토스 빌드에서만 vite alias 로 이 컴포넌트가 들어온다.
 *
 * 정책: 상단 배치 금지(하단 OK) · 화면당 1개 · 컨테이너 너비 100%/높이 미지정 · 타깃 안은 비워 둔다.
 * 광고가 없으면(no fill·미지원) 자리를 차지하지 않도록 숨긴다.
 */
export default function BannerAd({ placement }: { placement: string }) {
  const slotRef = useRef<HTMLDivElement>(null);
  const [filled, setFilled] = useState(true);

  useEffect(() => {
    let destroy: (() => void) | null = null;
    let disposed = false;
    void initBanners().then((ready) => {
      if (disposed || !ready || !slotRef.current) { if (!ready && !disposed) setFilled(false); return; }
      try {
        destroy = TossAds.attachBanner(adGroupId('banner'), slotRef.current, {
          theme: 'light', tone: 'blackAndWhite', variant: 'card',
          callbacks: {
            onNoFill: () => setFilled(false),
            onAdFailedToRender: () => setFilled(false),
            onAdRendered: () => setFilled(true),
          },
        }).destroy;
      } catch { setFilled(false); }
    });
    return () => { disposed = true; try { destroy?.(); } catch { /* 이미 정리됨 */ } };
  }, []);

  return (
    <section aria-label="광고" data-ad-placement={placement} className={filled ? 'px-4 pt-6' : 'hidden'}>
      <div ref={slotRef} style={{ width: '100%' }} />
    </section>
  );
}
