import {KeyRound, Lock, ShieldCheck, Trash2, Unlock} from 'lucide-react';
import React, {useState} from 'react';
import type {VaultSecurityInfo} from '../services/cryptoVault';
import {formatBytes} from '../utils/format';

interface VaultSecurityViewProps {
  securityInfo: VaultSecurityInfo | null;
  trackCount: number;
  playlistCount: number;
  onEnablePasscode: (passcode: string) => Promise<void>;
  onDisablePasscode: () => Promise<void>;
  onLockNow: () => void;
  onClearVault: () => Promise<void>;
}

export const VaultSecurityView: React.FC<VaultSecurityViewProps> = ({
  securityInfo,
  trackCount,
  playlistCount,
  onEnablePasscode,
  onDisablePasscode,
  onLockNow,
  onClearVault,
}) => {
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmInput, setConfirmInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const handleSetPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    if (passcodeInput.length < 4) {
      setError('암호는 최소 4자 이상 입력해 주세요.');
      return;
    }
    if (passcodeInput !== confirmInput) {
      setError('입력한 두 암호가 일치하지 않습니다.');
      return;
    }
    setBusy(true);
    try {
      await onEnablePasscode(passcodeInput);
      setPasscodeInput('');
      setConfirmInput('');
      setMessage('PBKDF2 + AES-256-GCM 사용자 암호 잠금이 활성화되었습니다.');
    } catch (err) {
      setError(err instanceof Error ? err.message : '암호 설정에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisablePasscode = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await onDisablePasscode();
      setMessage('장치 전용 암호화 키 모드로 전환되었습니다.');
    } catch (err) {
      setError(err instanceof Error ? err.message : '잠금 해제에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Encryption Summary Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-5">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            <span>내부 저장 암호화 규격</span>
          </div>
          <p className="mt-2 text-xl font-semibold font-mono text-zinc-900 dark:text-zinc-100">
            {securityInfo?.algorithm || 'AES-256-GCM'}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            모든 곡 목록·MP3 바이너리·링크 기록 암호화 저장
          </p>
        </div>

        <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-5">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">오프라인 암호화 보관 용량</p>
          <p className="mt-2 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {formatBytes(securityInfo?.encryptedAudioBytes || 0)}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            암호화 레코드 {securityInfo?.encryptedRecordsCount || 0}건 · {trackCount}곡 · {playlistCount}개 목록
          </p>
        </div>

        <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-5">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">현재 키 보호 모드</p>
          <p className="mt-2 text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            {securityInfo?.mode === 'passcode' ? '사용자 암호 잠금' : '장치 키 자동 암호화'}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            복호화 키는 메모리에서만 유지되며 서버로 전송되지 않습니다
          </p>
        </div>
      </div>

      {/* Passcode Lock Configuration */}
      <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[var(--brand-accent)]" />
              보관함 암호 잠금 설정
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              암호를 설정하면 기존 모든 MP3와 플레이리스트를 PBKDF2(150,000회) 키로 즉시 재암호화하며, 잠금 시 암호 없이는 재생 및 열람이 불가능합니다.
            </p>
          </div>
          {securityInfo?.mode === 'passcode' && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onLockNow}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] min-h-[40px]"
              >
                <Lock className="w-3.5 h-3.5" />
                지금 잠그기
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleDisablePasscode}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 min-h-[40px]"
              >
                <Unlock className="w-3.5 h-3.5" />
                암호 잠금 해제
              </button>
            </div>
          )}
        </div>

        {message && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
            {message}
          </div>
        )}
        {error && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <form onSubmit={handleSetPasscode} className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <input
            type="password"
            value={passcodeInput}
            onChange={(e) => setPasscodeInput(e.target.value)}
            placeholder="새 보관함 암호 (4자 이상)"
            className="px-3.5 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 min-h-[44px]"
          />
          <input
            type="password"
            value={confirmInput}
            onChange={(e) => setConfirmInput(e.target.value)}
            placeholder="암호 다시 입력"
            className="px-3.5 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 min-h-[44px]"
          />
          <button
            type="submit"
            disabled={busy || !passcodeInput || !confirmInput}
            className="px-4 py-2.5 text-sm font-medium rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 disabled:opacity-40 min-h-[44px]"
          >
            {securityInfo?.mode === 'passcode' ? '암호 변경 및 재암호화' : '암호 잠금 적용'}
          </button>
        </form>
      </div>

      {/* Reset Vault */}
      <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            암호화 보관함 초기화
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            기기에 저장된 모든 MP3 오디오와 플레이리스트 데이터를 영구 삭제합니다.
          </p>
        </div>

        {confirmClear ? (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={async () => {
                await onClearVault();
                setConfirmClear(false);
              }}
              className="px-3.5 py-2 text-xs font-medium rounded-xl bg-red-600 text-white hover:bg-red-700 min-h-[40px]"
            >
              영구 삭제 확인
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="px-3.5 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 min-h-[40px]"
            >
              취소
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-500/10 shrink-0 min-h-[40px]"
          >
            <Trash2 className="w-3.5 h-3.5" />
            보관함 비우기
          </button>
        )}
      </div>
    </div>
  );
};
