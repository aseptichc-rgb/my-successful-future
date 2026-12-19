/**
 * 탭 화면 맨 아래 광고 자리 — 웹·iOS·안드로이드에서는 아무것도 그리지 않는다.
 *
 * 토스 미니앱 빌드(toss/vite.config.ts)만 이 모듈을 toss/components/BannerAd 로 바꿔 끼워
 * 앱인토스 배너를 붙인다. 스토어 앱에 광고를 넣지 않기 위해 공통 화면은 이 빈 자리만 안다.
 */
export default function TabBottomAd(props: { placement: "home" | "record" | "progress" | "history" }) {
  void props;
  return null;
}
