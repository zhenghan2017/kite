import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import type { AgentType, ProjectDir } from '../types';

interface NewSessionModalProps {
  open: boolean;
  onClose: () => void;
  projects: ProjectDir[];
  homeDir: string;
  onCreate: (opts: {
    title: string;
    cwd: string;
    agentType: AgentType;
    customCommand: string;
    skipPermissions: boolean;
  }) => Promise<void>;
}

const AGENTS: { id: AgentType; label: string; desc: string }[] = [
  { id: 'agy', label: 'Antigravity (agy)', desc: '支持审批与完成通知' },
  { id: 'shell', label: '终端 (zsh)', desc: '交互式登录 Shell' },
  { id: 'claude', label: 'Claude Code', desc: '启动 claude CLI' },
  { id: 'custom', label: '自定义命令', desc: '运行指定命令' },
];

export function NewSessionModal({
  open,
  onClose,
  projects,
  homeDir,
  onCreate,
}: NewSessionModalProps) {
  const [agentType, setAgentType] = useState<AgentType>('agy');
  const [cwd, setCwd] = useState(projects[0]?.path || homeDir || '~');
  const [cwdTouched, setCwdTouched] = useState(false);
  const [title, setTitle] = useState('');
  const [customCommand, setCustomCommand] = useState('');
  const [skipPermissions, setSkipPermissions] = useState<boolean>(() => {
    const saved = localStorage.getItem('kite_skip_permissions');
    return saved === null ? true : saved === '1';
  });
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Sync default project cwd once projects finish loading from bootstrap
  useEffect(() => {
    if (!cwdTouched && projects.length > 0 && (cwd === '~' || cwd === homeDir || !cwd)) {
      setCwd(projects[0].path);
    }
  }, [projects, homeDir, cwdTouched, cwd]);

  useEffect(() => {
    if (open) setErrorMsg(null);
  }, [open]);

  if (!open) return null;

  const supportsSkipPerms = agentType === 'agy' || agentType === 'claude';

  const handleToggleSkip = () => {
    setSkipPermissions((prev) => {
      const next = !prev;
      localStorage.setItem('kite_skip_permissions', next ? '1' : '0');
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (agentType === 'custom' && !customCommand.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await onCreate({
        title,
        cwd,
        agentType,
        customCommand,
        skipPermissions: supportsSkipPerms ? skipPermissions : false,
      });
      setTitle('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '创建窗口失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div className="fixed inset-0 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      <form
        onSubmit={handleSubmit}
        className="pb-safe relative z-10 flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl"
        style={{ backgroundColor: 'var(--kite-bg)' }}
      >
        {/* iOS Sheet Navigation Header */}
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="text-[15px] active:opacity-60"
            style={{ color: 'var(--kite-accent)' }}
          >
            取消
          </button>
          <h3 className="text-[15px] font-semibold">新建窗口</h3>
          <button
            type="submit"
            disabled={busy || (agentType === 'custom' && !customCommand.trim())}
            className="text-[15px] font-semibold active:opacity-60 disabled:opacity-40"
            style={{ color: 'var(--kite-accent)' }}
          >
            {busy ? '创建中' : '创建'}
          </button>
        </div>

        {/* Scrollable Inset Grouped Form */}
        <div className="flex-1 overflow-y-auto px-4 pb-5 pt-4">
          {errorMsg && (
            <div
              className="mb-3 rounded-xl px-3.5 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--kite-danger-soft)',
                color: 'var(--kite-danger)',
              }}
            >
              {errorMsg}
            </div>
          )}
          {/* Section 1: Launch Type */}
          <div className="px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
            启动方式
          </div>
          <div
            className="overflow-hidden rounded-xl"
            style={{ backgroundColor: 'var(--kite-surface)' }}
          >
            {AGENTS.map((a, idx) => {
              const selected = agentType === a.id;
              return (
                <div key={a.id}>
                  {idx > 0 && (
                    <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />
                  )}
                  <button
                    type="button"
                    onClick={() => setAgentType(a.id)}
                    className="flex w-full items-center justify-between px-4 py-2.5 text-left active:opacity-70"
                  >
                    <div>
                      <div className="text-[14px] font-medium">{a.label}</div>
                      <div className="text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                        {a.desc}
                      </div>
                    </div>
                    {selected && (
                      <Check
                        className="h-4 w-4 shrink-0 stroke-[2.5]"
                        style={{ color: 'var(--kite-accent)' }}
                      />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
          <p className="mt-1.5 px-3 text-[11px]" style={{ color: 'var(--kite-muted)' }}>
            新窗口将统一创建在本机 tmux 会话 <span className="font-mono">agy</span> 下。
          </p>

          {/* Permission Bypass Switch (--dangerously-skip-permissions) */}
          {supportsSkipPerms && (
            <div className="mt-4">
              <div className="px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                权限选项
              </div>
              <div
                className="flex items-center justify-between gap-3 rounded-xl px-4 py-2.5"
                style={{ backgroundColor: 'var(--kite-surface)' }}
              >
                <div className="min-w-0">
                  <div className="text-[14px] font-medium">跳过所有权限问询</div>
                  <div className="mt-0.5 truncate font-mono text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                    --dangerously-skip-permissions
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={skipPermissions}
                  onClick={handleToggleSkip}
                  className="relative h-[30px] w-[50px] shrink-0 rounded-full transition-colors"
                  style={{
                    backgroundColor: skipPermissions ? 'var(--kite-green)' : 'var(--kite-surface-2)',
                  }}
                >
                  <span
                    className="absolute top-[2px] h-[26px] w-[26px] rounded-full bg-white shadow-sm transition-transform"
                    style={{
                      left: '2px',
                      transform: skipPermissions ? 'translateX(20px)' : 'translateX(0px)',
                    }}
                  />
                </button>
              </div>
            </div>
          )}

          {agentType === 'custom' && (
            <div className="mt-4">
              <div className="px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                启动命令
              </div>
              <div
                className="overflow-hidden rounded-xl px-4 py-2.5"
                style={{ backgroundColor: 'var(--kite-surface)' }}
              >
                <input
                  type="text"
                  required
                  value={customCommand}
                  onChange={(e) => setCustomCommand(e.target.value)}
                  placeholder="例如: codex 或 npm run dev"
                  className="w-full bg-transparent font-mono text-[13px] outline-none placeholder:text-[var(--kite-muted)]"
                  style={{ color: 'var(--kite-text)' }}
                />
              </div>
            </div>
          )}

          {/* Section 2: Working Directory */}
          <div className="mt-5">
            <div className="px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
              工作目录
            </div>
            {projects.length > 0 && (
              <div className="no-scrollbar mb-2 flex gap-1.5 overflow-x-auto pb-0.5">
                {projects.map((p) => {
                  const selected = cwd === p.path;
                  return (
                    <button
                      key={p.path}
                      type="button"
                      onClick={() => {
                        setCwd(p.path);
                        setCwdTouched(true);
                        if (!title) setTitle(p.name);
                      }}
                      className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--kite-accent)' : 'var(--kite-surface)',
                        color: selected ? 'var(--kite-accent-fg)' : 'var(--kite-text)',
                      }}
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>
            )}
            <div
              className="overflow-hidden rounded-xl px-4 py-2.5"
              style={{ backgroundColor: 'var(--kite-surface)' }}
            >
              <input
                type="text"
                value={cwd}
                onChange={(e) => {
                  setCwd(e.target.value);
                  setCwdTouched(true);
                }}
                placeholder="~/project/your-repo"
                className="w-full bg-transparent font-mono text-[13px] outline-none placeholder:text-[var(--kite-muted)]"
                style={{ color: 'var(--kite-text)' }}
              />
            </div>
          </div>

          {/* Section 3: Window Title */}
          <div className="mt-5">
            <div className="px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
              窗口名称（可选）
            </div>
            <div
              className="overflow-hidden rounded-xl px-4 py-2.5"
              style={{ backgroundColor: 'var(--kite-surface)' }}
            >
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="留空默认使用目录名"
                className="w-full bg-transparent text-[14px] outline-none placeholder:text-[var(--kite-muted)]"
                style={{ color: 'var(--kite-text)' }}
              />
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
