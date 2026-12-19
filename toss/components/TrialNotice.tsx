import { useEffect, useState } from 'react';
import { useAuth } from '../auth-context';
import { adPassMessage, prepareAdPass, unlockAiWithAd } from '../adPass';
import { isFullScreenAdSupported } from '../ads';

const MS_PER_DAY = 86_400_000;
const CLOCK_TICK_MS = 60_000;

/**
 * 홈 알림 슬롯의 체험 안내(공통 TrialBanner 자리 — NoticeSlot 이 체험 중/만료일 때만 렌더).
 * 결제 유도 대신:
 *   체험 중   — 남은 일수
 *   체험 끝남 — 광고 1편으로 AI 맞춤 기능 24시간 열기(선택). 광고 이용권이 열려 있으면
 *              computeTrialStatus 가 'none' 이라 슬롯이 이 컴포넌트를 그리지 않는다.
 */
export default function TrialNotice() {
  const { entitlement, trialEndsAt, refreshUser } = useAuth();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const expired = entitlement.kind === 'free' && typeof trialEndsAt === 'number' && trialEndsAt <= now;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { if (expired) prepareAdPass(); }, [expired]);

  if (entitlement.kind === 'trial') {
    const days = Math.max(1, Math.ceil((entitlement.trialEndsAt - now) / MS_PER_DAY));
    return <p className="rounded-2xl bg-white p-4 text-sm text-[var(--label-2)]">AI 맞춤 기능을 {days}일 더 체험할 수 있어요. 오늘의 실천과 기록은 체험 후에도 계속 사용할 수 있어요.</p>;
  }
  if (!expired || !isFullScreenAdSupported()) return null;

  const watch = async () => {
    setBusy(true); setMessage('');
    const outcome = await unlockAiWithAd(refreshUser);
    setBusy(false);
    if (outcome !== 'unlocked') setMessage(adPassMessage(outcome));
  };
  return <div className="rounded-2xl bg-white p-4">
    <p className="text-sm text-[var(--label-2)]">AI 맞춤 체험이 끝났어요. 광고 1편을 보면 맞춤 응원과 미래의 나를 24시간 동안 다시 받을 수 있어요.</p>
    {message && <p role="status" className="mt-2 text-xs text-[var(--label-2)]">{message}</p>}
    <button type="button" disabled={busy} onClick={() => void watch()}
      className="mt-3 rounded-full px-4 py-2 text-sm font-semibold text-white" style={{ background: 'var(--soul)' }}>
      {busy ? '광고를 불러오고 있어요' : '광고 보고 24시간 열기'}
    </button>
  </div>;
}
