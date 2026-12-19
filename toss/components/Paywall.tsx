import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '@toss/tds-mobile';
import { clearPaymentRequired, getPaymentRequired, subscribePaymentRequired } from '../../lib/paymentRequired';
import Sheet from '../../components/ui/Sheet';
import { useAuth } from '../auth-context';
import { adPassMessage, prepareAdPass, unlockAiWithAd } from '../adPass';
import { isFullScreenAdSupported } from '../ads';

/**
 * AI 맞춤 기능이 막혔을 때(서버 402) 뜨는 시트. 토스 버전은 결제를 팔지 않으므로, 결제 대신
 * 보상형 광고 1편으로 24시간 이용권을 여는 선택지를 준다. 언제든 닫을 수 있고, 무료 기록 기능은
 * 광고 없이 그대로 쓸 수 있다는 점을 함께 알린다(강제 시청 아님).
 */
export default function Paywall() {
  const visible = useSyncExternalStore(subscribePaymentRequired, getPaymentRequired, () => false);
  const { refreshUser } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  // 시트가 열릴 때 보상형 광고를 미리 받아 둔다 — 버튼을 누른 순간 바로 재생되도록.
  useEffect(() => { if (visible) prepareAdPass(); }, [visible]);
  if (!visible) return null;

  const close = () => { setMessage(''); clearPaymentRequired(); };

  const canWatch = isFullScreenAdSupported();
  const watch = async () => {
    setBusy(true); setMessage('');
    const outcome = await unlockAiWithAd(refreshUser);
    setBusy(false);
    if (outcome !== 'unlocked') setMessage(adPassMessage(outcome));
  };

  return <Sheet title="AI 맞춤 체험이 끝났어요" onClose={close}>
    <div role="dialog" aria-modal="true" aria-label="AI 맞춤 기능 이용 안내">
      <p className="my-5 text-[var(--label-2)]">
        {canWatch
          ? '광고 1편을 끝까지 보면 AI 맞춤 기능을 24시간 동안 다시 쓸 수 있어요. 오늘의 실천과 하루 기록은 광고 없이도 계속 사용할 수 있어요.'
          : '오늘의 실천과 하루 기록은 계속 사용할 수 있어요. 토스 앱을 최신 버전으로 업데이트하면 광고를 보고 AI 맞춤 기능을 열 수 있어요.'}
      </p>
      {message && <p role="status" className="mb-3 text-sm text-[var(--label-2)]">{message}</p>}
      {canWatch && <Button display="block" disabled={busy} onClick={() => void watch()}>{busy ? '광고를 불러오고 있어요' : '광고 보고 24시간 열기'}</Button>}
      <button type="button" className="toss-row justify-center" disabled={busy} onClick={close}>{canWatch ? '다음에 할게요' : '확인'}</button>
    </div>
  </Sheet>;
}
