import type {
  AuthStatus,
  BackupSnapshot,
  BrainSession,
  BrainTurn,
  ConfirmTriggerRunInput,
  ConnectedNodeStatus,
  CreateTaskInput,
  FeishuChannelStatus,
  FeishuRecipient,
  MoveTaskInput,
  MoveTaskResponse,
  OpsActionRecord,
  SendChatTurnInput,
  Task,
  TriggerRollbackInput,
  TriggerRun,
  UpdateTaskInput,
  VersionInfo
} from '@brain-hub/protocol';

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message);
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    },
    ...init
  });

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Non-JSON response
    }
  }

  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      String(json.message || `请求失败 (${res.status})`),
      typeof json.error === 'string' ? json.error : undefined
    );
  }

  return json as T;
}

export const brainApi = {
  getAuthStatus(): Promise<AuthStatus> {
    return requestJson('/api/auth/status');
  },

  login(password: string): Promise<{ ok: boolean; authenticated: boolean }> {
    return requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password })
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/logout', { method: 'POST', body: '{}' });
  },

  async listTasks(query = ''): Promise<Task[]> {
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
    const data = await requestJson<{ tasks: Task[] }>(`/api/tasks${qs}`);
    return data.tasks;
  },

  async createTask(input: CreateTaskInput): Promise<Task> {
    const data = await requestJson<{ task: Task }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.task;
  },

  async updateTask(taskId: string, patch: UpdateTaskInput): Promise<Task> {
    const data = await requestJson<{ task: Task }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });
    return data.task;
  },

  moveTask(taskId: string, input: MoveTaskInput): Promise<MoveTaskResponse> {
    return requestJson(`/api/tasks/${encodeURIComponent(taskId)}/move`, {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },

  deleteTask(taskId: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
  },

  async listPendingRuns(): Promise<TriggerRun[]> {
    const data = await requestJson<{ runs: TriggerRun[] }>('/api/triggers/pending');
    return data.runs;
  },

  async confirmTriggerRun(
    runId: string,
    overrides: ConfirmTriggerRunInput
  ): Promise<TriggerRun> {
    const data = await requestJson<{ run: TriggerRun }>(
      `/api/trigger-runs/${encodeURIComponent(runId)}/confirm`,
      {
        method: 'POST',
        body: JSON.stringify(overrides)
      }
    );
    return data.run;
  },

  async cancelTriggerRun(runId: string): Promise<TriggerRun> {
    const data = await requestJson<{ run: TriggerRun }>(
      `/api/trigger-runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST', body: '{}' }
    );
    return data.run;
  },

  async retryTriggerRun(runId: string): Promise<TriggerRun> {
    const data = await requestJson<{ run: TriggerRun }>(
      `/api/trigger-runs/${encodeURIComponent(runId)}/retry`,
      { method: 'POST', body: '{}' }
    );
    return data.run;
  },

  async rerunTaskTrigger(taskId: string, triggerId: string): Promise<TriggerRun> {
    const data = await requestJson<{ run: TriggerRun }>(
      `/api/tasks/${encodeURIComponent(taskId)}/triggers/${encodeURIComponent(triggerId)}/rerun`,
      { method: 'POST', body: '{}' }
    );
    return data.run;
  },

  async getFeishuStatus(): Promise<FeishuChannelStatus> {
    const data = await requestJson<{ status: FeishuChannelStatus }>('/api/channels/feishu/status');
    return data.status;
  },

  async searchFeishuRecipients(query = ''): Promise<FeishuRecipient[]> {
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
    const data = await requestJson<{ recipients: FeishuRecipient[] }>(
      `/api/channels/feishu/recipients${qs}`
    );
    return data.recipients;
  },

  getFeishuOAuthUrl(): Promise<{ url: string }> {
    return requestJson('/api/channels/feishu/oauth/start');
  },

  listNodes(): Promise<{ nodes: ConnectedNodeStatus[]; cloudGeminiConfigured: boolean }> {
    return requestJson('/api/nodes');
  },

  async listChatSessions(): Promise<BrainSession[]> {
    const data = await requestJson<{ sessions: BrainSession[] }>('/api/chat/sessions');
    return data.sessions;
  },

  async getChatSession(sessionId: string): Promise<BrainSession> {
    const data = await requestJson<{ session: BrainSession }>(
      `/api/chat/sessions/${encodeURIComponent(sessionId)}`
    );
    return data.session;
  },

  async createChatSession(title: string): Promise<BrainSession> {
    const data = await requestJson<{ session: BrainSession }>('/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ title })
    });
    return data.session;
  },

  sendChatTurn(
    sessionId: string,
    input: SendChatTurnInput
  ): Promise<{ userTurn: BrainTurn; assistantTurn: BrainTurn; immediateTasks: Task[] }> {
    return requestJson(`/api/chat/sessions/${encodeURIComponent(sessionId)}/turns`, {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },

  async getVersionInfo(force = false): Promise<VersionInfo> {
    const qs = force ? '?force=true' : '';
    const data = await requestJson<{ info: VersionInfo }>(`/api/system/version${qs}`);
    return data.info;
  },

  async createBackup(): Promise<BackupSnapshot> {
    const data = await requestJson<{ snapshot: BackupSnapshot }>('/api/system/backup', {
      method: 'POST',
      body: '{}'
    });
    return data.snapshot;
  },

  async triggerUpgrade(targetVersion?: string): Promise<OpsActionRecord> {
    const data = await requestJson<{ action: OpsActionRecord }>('/api/system/upgrade', {
      method: 'POST',
      body: JSON.stringify(targetVersion ? { targetVersion } : {})
    });
    return data.action;
  },

  async triggerRollback(input: TriggerRollbackInput): Promise<OpsActionRecord> {
    const data = await requestJson<{ action: OpsActionRecord }>('/api/system/rollback', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.action;
  }
};
