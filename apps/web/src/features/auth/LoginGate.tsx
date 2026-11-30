import { Lock, Sparkles } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { brainApi } from '../../api/http-client';

interface LoginGateProps {
  onAuthenticated: () => void;
}

export function LoginGate({ onAuthenticated }: LoginGateProps) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!password.trim()) return;
    setSubmitting(true);
    setError('');
    try {
      await brainApi.login(password);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--surface-canvas)] p-4">
      <form
        onSubmit={handleSubmit}
        className="modal-panel w-full max-w-sm rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] p-6 shadow-xl"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-[var(--text-primary)]">Brain Hub</h1>
            <p className="text-xs text-[var(--text-secondary)]">个人任务与 AI 中枢控制台</p>
          </div>
        </div>

        <div className="mt-6">
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            访问密码
          </label>
          <div className="relative mt-1.5">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="password"
              autoFocus
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="输入 BRAIN_HUB_AUTH_PASSWORD"
              className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] pl-9 pr-3 text-sm text-[var(--text-primary)] focus:border-indigo-500 focus:outline-none"
            />
          </div>
          {error ? <p className="mt-2 text-xs text-rose-500">{error}</p> : null}
        </div>

        <button
          type="submit"
          disabled={submitting || !password.trim()}
          className="pressable mt-5 flex h-10 w-full items-center justify-center rounded-lg bg-indigo-600 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          {submitting ? '正在验证...' : '进入工作台'}
        </button>
      </form>
    </div>
  );
}
