import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));
/** 앱인토스 콘솔 '인앱 광고'에서 발급한 광고 그룹 ID — 공개값(번들에 포함돼도 무방). toss/ads.ts 가 읽는다. */
const TOSS_AD_KEYS = ['NEXT_PUBLIC_TOSS_AD_BANNER_ID', 'NEXT_PUBLIC_TOSS_AD_REWARDED_ID', 'NEXT_PUBLIC_TOSS_AD_INTERSTITIAL_ID'];
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, path('..'), 'NEXT_PUBLIC_');
  if (command === 'build') {
    const required = ['API_KEY', 'AUTH_DOMAIN', 'PROJECT_ID', 'STORAGE_BUCKET', 'MESSAGING_SENDER_ID', 'APP_ID'];
    const missing = required.map((key) => `NEXT_PUBLIC_FIREBASE_${key}`).filter((key) => !env[key]?.trim());
    if (missing.length) throw new Error(`Missing public Firebase configuration: ${missing.join(', ')}`);
    // 테스트 광고 ID 로 출시하면 광고가 떠도 수익이 0 이다(뷰티고에서 실제로 겪은 사고).
    // 콘솔 '인앱 광고'에서 발급한 광고 그룹 ID 가 없으면 운영 번들을 만들지 않는다.
    // QR 테스트용으로 일부러 테스트 광고만 쓰려면 TOSS_ALLOW_TEST_ADS=1 로 빌드한다.
    const missingAds = TOSS_AD_KEYS.filter((key) => !env[key]?.trim());
    if (missingAds.length && process.env.TOSS_ALLOW_TEST_ADS !== '1') {
      throw new Error(`Missing Toss ad group IDs: ${missingAds.join(', ')} — 콘솔에서 발급한 ID 를 .env.local 에 넣거나, 테스트 번들이면 TOSS_ALLOW_TEST_ADS=1 로 빌드하세요.`);
    }
  }
  const define = Object.fromEntries(Object.entries(env).map(([key, value]) => [`process.env.${key}`, JSON.stringify(value)]));
  return {
    plugins: [react(), tailwindcss()],
    // Only explicitly public Firebase configuration is compiled into this bundle.
    define: { ...define,
      'process.env.NEXT_PUBLIC_APP_STORE_URL': 'undefined',
      'process.env.NEXT_PUBLIC_PLAY_STORE_URL': 'undefined',
      'process.env.NEXT_PUBLIC_APP_VERSION': JSON.stringify('1.0.0'),
      'process.env.ENTITLEMENT_REQUIRED': JSON.stringify('true'),
      // 미설정 키도 반드시 정의해 둔다 — 브라우저엔 process 가 없어 참조 자체가 ReferenceError 가 된다.
      ...Object.fromEntries(TOSS_AD_KEYS.map((key) => [`process.env.${key}`, JSON.stringify(env[key]?.trim() || '')])),
      'process.env.NEXT_PUBLIC_PRIVACY_CONTACT_EMAIL': JSON.stringify(env.NEXT_PUBLIC_PRIVACY_CONTACT_EMAIL || 'aseptichc@gmail.com'),
    },
    publicDir: path('../public'),
    resolve: {
      dedupe: ['react', 'react-dom', 'firebase', '@emotion/react'],
      alias: [
        { find: /^@\/lib\/i18n$/, replacement: path('./i18n.ts') },
        { find: '@/lib/auth-context', replacement: path('./auth-context.tsx') },
        { find: '@/lib/authedFetch', replacement: path('./authedFetch.ts') },
        { find: '@/components/nav/BackButton', replacement: path('./components/Hidden.tsx') },
        { find: '@/components/home/CoachHomeButton', replacement: path('./components/Hidden.tsx') },
        { find: '@/components/home/GuestLinkCard', replacement: path('./components/Hidden.tsx') },
        { find: '@/components/home/StoreReviewCard', replacement: path('./components/Hidden.tsx') },
        { find: '@/components/home/TrialBanner', replacement: path('./components/TrialNotice.tsx') },
        { find: '@/components/ads/TabBottomAd', replacement: path('./components/BannerAd.tsx') },
        // 토스 버전은 결제를 팔지 않는다 — 결제 훅을 '결제 불가' 스텁으로 교체(toss/useProPurchase.ts).
        { find: '@/lib/useProPurchase', replacement: path('./useProPurchase.ts') },
        { find: '@/components/progress/ShareStreakButton', replacement: path('./components/ShareButton.tsx') },
        { find: 'next/navigation', replacement: path('./navigation.tsx') },
        { find: 'next/link', replacement: path('./Link.tsx') },
        { find: 'next/image', replacement: path('./Image.tsx') },
        { find: '@', replacement: path('..') },
      ],
    },
    build: { target: 'es2020', sourcemap: false },
    server: { fs: { allow: [path('..')] } },
  };
});
