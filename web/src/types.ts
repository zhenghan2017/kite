export type SessionStatus = 'running' | 'waiting_approval' | 'idle' | 'exited';
export type AgentType = 'agy' | 'claude' | 'codex' | 'shell' | 'custom';
export type ApprovalMode = 'smart' | 'always' | 'off';

export type ApprovalScope = 'once' | 'rule' | 'session';

export interface PendingApproval {
  id: string;
  sessionId: string | null;
  sessionTitle?: string | null;
  conversationId: string | null;
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  ruleKey?: string;
  ruleLabel?: string;
  createdAt: number;
  expiresAt: number;
}

export interface TodoStep {
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed' | string;
}

export interface ProcessTimelineItem {
  id: string;
  type: 'thought' | 'tool';
  text?: string;
  toolName?: string;
  title?: string;
  status?: 'in_progress' | 'pending' | 'completed' | 'failed' | string;
}

export interface WindowTurn {
  id: string;
  index: number;
  lineIndex: number | null;
  ratio: number;
  prompt: string;
  fullPrompt?: string;
  preview: string;
  thought?: string;
  answer?: string;
  steps?: TodoStep[];
  timeline?: ProcessTimelineItem[];
  createdAt?: string | null;
}

export interface ScrollInfo {
  inCopyMode: boolean;
  scrollPosition: number;
  historySize: number;
  paneHeight: number;
}

export interface QueuedMessage {
  id: string;
  text: string;
  createdAt: number;
}

export type SessionBackend = 'acp' | 'tmux';
export type AgentExecutionMode = 'default' | 'accept-edits' | 'auto' | 'plan';

export interface LiveToolCall {
  id: string;
  name: string;
  kind?: string;
  title: string;
  status: 'in_progress' | 'pending' | 'completed' | 'failed' | string;
}

export interface AskQuestionItem {
  question: string;
  options: string[];
  isMultiSelect: boolean;
}

export interface PendingQuestion {
  id: string;
  questions: AskQuestionItem[];
  createdAt: number;
}

export interface KiteSession {
  id: string;
  backend?: SessionBackend;
  acpSessionId?: string | null;
  tmuxName: string;
  tmuxSession: string;
  tmuxWindowId: string;
  tmuxWindowIndex: number;
  tmuxWindowName?: string;
  title: string;
  cwd: string;
  agentType: AgentType;
  command: string;
  currentCommand?: string;
  skipPermissions?: boolean;
  allowedRules?: string[];
  status: SessionStatus;
  conversationId: string | null;
  lastSummary: string;
  createdAt: number;
  lastActivityAt: number;
  pendingApproval: PendingApproval | null;
  pendingApprovalCount?: number;
  pendingQuestion?: PendingQuestion | null;
  queuedMessages?: QueuedMessage[];
  model?: string | null;
  mode?: AgentExecutionMode;
  usageUsed?: number;
  usageSize?: number;
}

export interface KiteSettings {
  approvalMode: ApprovalMode;
  pushEnabled: boolean;
  subscriptionCount: number;
}

export interface ProjectDir {
  name: string;
  path: string;
}

export interface UsageBucket {
  id: string;
  name: string;
  window: string;
  description?: string;
  remainingFraction: number;
  remainingPercent: number;
  resetTime: string | null;
}

export interface UsageGroup {
  name: string;
  description: string;
  buckets: UsageBucket[];
}

export interface UsageInfo {
  description: string;
  groups: UsageGroup[];
  fetchedAt: number;
}

export type ArtifactKind = 'image' | 'video' | 'audio' | 'pdf' | 'markdown' | 'text' | 'other';
export type ArtifactCategory = 'artifact' | 'file' | 'upload' | 'scratch';

export interface SessionArtifact {
  id: string;
  name: string;
  displayPath: string;
  ext: string;
  kind: ArtifactKind;
  category: ArtifactCategory;
  labelHint?: string;
  size: number;
  mtimeMs: number;
  committed?: boolean;
}

export interface SavedConversation {
  id: string;
  title: string;
  firstPrompt: string;
  lastPrompt: string;
  turnCount: number;
  artifactCount: number;
  createdAt: string | null;
  updatedAt: number;
}

export interface GitDiffFile {
  path: string;
  status: 'M' | 'A' | 'D' | 'R' | '?' | string;
  staged: boolean;
  additions: number;
  deletions: number;
  truncated: boolean;
  diff: string;
}

export interface GitStatusResponse {
  ok: boolean;
  isRepo: boolean;
  branch: string;
  repoRoot: string;
  files: GitDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  via: 'tailscale' | 'token' | 'none';
  tailscaleUser: string | null;
}

export interface ModelOption {
  id: string;
  label: string;
  effort: string;
}

export interface ModelFamily {
  family: string;
  options: ModelOption[];
}

export interface ModelsInfo {
  models: { id: string; label: string; family: string; effort: string }[];
  families: ModelFamily[];
  defaultModelLabel: string | null;
  fetchedAt: number;
}

export interface BootstrapResponse {
  sessions: KiteSession[];
  pendingApprovals: PendingApproval[];
  projects: ProjectDir[];
  homeDir: string;
  vapidPublicKey: string;
  tailscaleUrl: string | null;
  settings: KiteSettings;
  usage: UsageInfo | null;
  models?: ModelsInfo | null;
}
