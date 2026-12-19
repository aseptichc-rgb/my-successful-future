/**
 * 결제 훅(useProPurchase)의 공개 타입 — 구현과 분리해 둔다.
 *
 * 토스 빌드는 결제 훅을 '결제 불가' 스텁(toss/useProPurchase.ts)으로 바꿔 끼우는데, 스텁이 타입을
 * 구현 파일에서 가져오면 구현의 네이티브 브릿지 의존성까지 타입체크에 끌려 들어온다. 그래서 타입만
 * 이 파일에 두고 양쪽이 공유한다.
 */
export type PurchaseSource = "onboarding" | "settings";

export interface ProNotice {
  title: string;
  description?: string;
  tone?: "success" | "error";
}

export interface ProPurchase {
  /** 이 기기에서 인앱결제가 가능한가(iOS StoreKit / 안드로이드 앱). 서버 렌더는 false. */
  available: boolean;
  /** 스토어가 준 현지 가격 문자열. 못 받으면 null(안드로이드 결제 시트가 가격을 보여준다). */
  price: string | null;
  /** 이미 유료 권한이 있는가. */
  proActive: boolean;
  purchasing: boolean;
  restoring: boolean;
  /** 게스트 — 구매 대신 계정 연결을 안내해야 한다. */
  needsAccount: boolean;
  /** 결제/복원 결과 안내. 화면이 NoticeDialog 로 띄운다. */
  notice: ProNotice | null;
  clearNotice: () => void;
  /** 결제 시작. 권한 부여가 확인되면 true. 취소·실패·미완료·게스트면 false. */
  purchase: (source: PurchaseSource) => Promise<boolean>;
  /** 구매 복원. 권한이 복원되면 true. */
  restore: () => Promise<boolean>;
}
