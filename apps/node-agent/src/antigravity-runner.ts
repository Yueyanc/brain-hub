import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { AntigravityProjectInfo } from '@brain-hub/protocol';

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface TranscriptStep {
  step_index?: number;
  type?: string;
  status?: string;
  content?: string;
  tool_calls?: unknown[];
}

function resolveAppDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ANTIGRAVITY_APP_DATA_DIR && existsSync(env.ANTIGRAVITY_APP_DATA_DIR)) {
    return env.ANTIGRAVITY_APP_DATA_DIR;
  }
  return join(homedir(), '.gemini', 'antigravity');
}

function buildCleanAgentApiEnv(
  baseEnv: NodeJS.ProcessEnv,
  projectId: string
): NodeJS.ProcessEnv {
  const home = homedir();
  const existingPath = String(baseEnv.PATH || '').split(delimiter).filter(Boolean);
  const extraDirs = [
    join(home, '.gemini', 'antigravity', 'bin'),
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  ];

  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    PATH: [...new Set([...existingPath, ...extraDirs])].join(delimiter)
  };

  for (const key of [
    'ANTIGRAVITY_AGENT',
    'ANTIGRAVITY_CONVERSATION_ID',
    'ANTIGRAVITY_SOURCE_METADATA',
    'ANTIGRAVITY_TRAJECTORY_ID',
    'INVOCATION_ID'
  ]) {
    delete env[key];
  }

  if (projectId) {
    env.AGENTAPI_PROJECT_ID = projectId;
    env.ANTIGRAVITY_PROJECT_ID = projectId;
  }
  return env;
}

function resolveAgentApiCommand(env: NodeJS.ProcessEnv = process.env): [string, ...string[]] {
  const wrapper = join(homedir(), '.gemini', 'antigravity', 'bin', 'agentapi');
  if (existsSync(wrapper)) return [wrapper];

  if (env.ANTIGRAVITY_AGENTAPI_EXE && existsSync(env.ANTIGRAVITY_AGENTAPI_EXE)) {
    return [env.ANTIGRAVITY_AGENTAPI_EXE, 'agentapi'];
  }

  const macBin = '/Applications/Antigravity.app/Contents/Resources/bin/language_server';
  if (existsSync(macBin)) return [macBin, 'agentapi'];

  return ['agentapi'];
}

function runAgentApi(
  subArgs: string[],
  options: { projectId?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number }> {
  return new Promise(resolve => {
    const env = options.env ?? process.env;
    const [exe, ...prefix] = resolveAgentApiCommand(env);
    const child = spawn(exe, [...prefix, ...subArgs], {
      env: buildCleanAgentApiEnv(env, options.projectId ?? ''),
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }, options.timeoutMs ?? 25_000);

    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ ok: false, stdout: '', stderr: error.message, exitCode: -1 });
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        stdout: Buffer.concat(out).toString('utf8').trim(),
        stderr: Buffer.concat(err).toString('utf8').trim(),
        exitCode: code ?? -1
      });
    });
  });
}

export function discoverAntigravityProjects(): AntigravityProjectInfo[] {
  const dir = join(homedir(), '.gemini', 'config', 'projects');
  const projects: AntigravityProjectInfo[] = [
    { id: '', name: '默认全局', path: '' }
  ];
  if (!existsSync(dir)) return projects;

  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
          id?: string;
          name?: string;
          sidecar?: boolean;
          projectResources?: { resources?: Array<{ gitFolder?: { folderUri?: string } }> };
        };
        if (!parsed.id || parsed.sidecar) continue;
        const folderUri = parsed.projectResources?.resources?.[0]?.gitFolder?.folderUri ?? '';
        projects.push({
          id: String(parsed.id),
          name: String(parsed.name || parsed.id),
          path: folderUri.replace(/^file:\/\//, '')
        });
      } catch {
        // Skip unreadable project file
      }
    }
  } catch {
    // Ignore
  }

  return projects;
}

function readTranscriptSteps(conversationId: string, appDataDir: string): TranscriptStep[] {
  const logsDir = join(appDataDir, 'brain', conversationId, '.system_generated', 'logs');
  const fullPath = join(logsDir, 'transcript_full.jsonl');
  const compactPath = join(logsDir, 'transcript.jsonl');
  const target = existsSync(fullPath) ? fullPath : existsSync(compactPath) ? compactPath : '';
  if (!target) return [];

  try {
    const raw = readFileSync(target, 'utf8');
    const steps: TranscriptStep[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        steps.push(JSON.parse(trimmed) as TranscriptStep);
      } catch {
        // Ignore partial line while writer flushes
      }
    }
    return steps;
  } catch {
    return [];
  }
}

function getMaxStepIndex(conversationId: string, appDataDir: string): number {
  let maxIdx = -1;
  for (const step of readTranscriptSteps(conversationId, appDataDir)) {
    if (typeof step.step_index === 'number' && step.step_index > maxIdx) {
      maxIdx = step.step_index;
    }
  }
  return maxIdx;
}

function extractFinalReply(
  steps: TranscriptStep[],
  afterStepIndex: number
): { found: boolean; isFinal: boolean; text: string; errorText: string } {
  const recent = steps.filter(
    s => typeof s.step_index === 'number' && s.step_index > afterStepIndex
  );
  if (recent.length === 0) {
    return { found: false, isFinal: false, text: '', errorText: '' };
  }

  let bestFinal = '';
  let bestAny = '';
  let lastError = '';

  for (const step of recent) {
    if (step.type === 'ERROR_MESSAGE' && step.content) {
      lastError = String(step.content).trim();
    }
    if (step.type === 'PLANNER_RESPONSE') {
      const text = String(step.content || '').trim();
      const toolCalls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      const isDone = !step.status || step.status === 'DONE';
      if (text) {
        bestAny = text;
        if (toolCalls.length === 0 && isDone) {
          bestFinal = text;
        }
      }
    }
  }

  if (bestFinal) return { found: true, isFinal: true, text: bestFinal, errorText: '' };
  if (bestAny) return { found: true, isFinal: false, text: bestAny, errorText: '' };
  return { found: false, isFinal: false, text: '', errorText: lastError };
}

export class LocalAntigravityRunner {
  private readonly appDataDir: string;
  private readonly lsAddress: string;
  private readonly csrfToken: string;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {
    this.appDataDir = resolveAppDataDir(env);
    this.lsAddress = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
    this.csrfToken = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  }

  private async callLsApi(
    method: string,
    body: Record<string, unknown>
  ): Promise<{ ok: boolean; data: Record<string, unknown> | null; error: string }> {
    if (!this.lsAddress || !this.csrfToken) {
      return { ok: false, data: null, error: 'LS API unavailable' };
    }
    try {
      const res = await fetch(`http://${this.lsAddress}/product.v1.ConversationService/${method}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': this.csrfToken
        },
        body: JSON.stringify(body)
      });
      const json = (await res.json()) as Record<string, unknown>;
      return {
        ok: res.ok,
        data: json,
        error: res.ok ? '' : String(json.message || `HTTP ${res.status}`)
      };
    } catch (err) {
      return { ok: false, data: null, error: err instanceof Error ? err.message : 'LS API error' };
    }
  }

  async runTurn(params: {
    conversationId: string | null;
    title: string;
    prompt: string;
    model: string;
    projectId: string;
    signal: AbortSignal;
    onAccepted?: (conversationId: string) => void;
  }): Promise<{ conversationId: string; replyText: string }> {
    let conversationId = params.conversationId;
    let baselineStep = conversationId ? getMaxStepIndex(conversationId, this.appDataDir) : -1;

    if (!conversationId) {
      conversationId = await this.createConversation(params);
      baselineStep = -1;
      params.onAccepted?.(conversationId);
    } else {
      params.onAccepted?.(conversationId);
      const sendRes = await runAgentApi(
        [
          'send-message',
          `--title=${params.title.replace(/[\r\n]+/g, ' ').slice(0, 64)}`,
          conversationId,
          params.prompt
        ],
        { env: this.env }
      );
      if (!sendRes.ok) {
        throw new Error(sendRes.stderr || sendRes.stdout || 'agentapi send-message 失败');
      }
    }

    return this.waitForReply(conversationId, baselineStep, params.signal);
  }

  private async createConversation(params: {
    title: string;
    prompt: string;
    model: string;
    projectId: string;
  }): Promise<string> {
    const safeTitle = params.title.replace(/[\r\n]+/g, ' ').slice(0, 64) || 'Brain Hub';

    if (this.lsAddress && this.csrfToken) {
      const body: Record<string, unknown> = {
        title: safeTitle,
        model: params.model || 'pro',
        tags: ['brain-hub'],
        prompt: [{ text: params.prompt }]
      };
      if (params.projectId) body.projectId = params.projectId;
      const rpc = await this.callLsApi('CreateConversation', body);
      const cid = (rpc.data?.conversation as { id?: string } | undefined)?.id;
      if (rpc.ok && cid) return cid;
    }

    const args = ['new-conversation', `--title=${safeTitle}`];
    if (params.model) args.push(`--model=${params.model}`);
    args.push(params.prompt);

    const res = await runAgentApi(args, { projectId: params.projectId, env: this.env });
    if (res.ok) {
      const match = res.stdout.match(UUID_RE);
      if (match?.[0]) return match[0];
    }
    throw new Error(res.stderr || res.stdout || 'agentapi new-conversation 失败');
  }

  private async waitForReply(
    conversationId: string,
    afterStepIndex: number,
    signal: AbortSignal
  ): Promise<{ conversationId: string; replyText: string }> {
    const deadline = Date.now() + 170_000;
    let lastFallbackText = '';

    while (Date.now() < deadline) {
      if (signal.aborted) {
        throw new Error('任务已被取消');
      }

      const steps = readTranscriptSteps(conversationId, this.appDataDir);
      const extracted = extractFinalReply(steps, afterStepIndex);
      if (extracted.found && extracted.isFinal) {
        return { conversationId, replyText: extracted.text };
      }
      if (extracted.found && extracted.text) {
        lastFallbackText = extracted.text;
      }
      if (extracted.errorText) {
        throw new Error(extracted.errorText);
      }

      await new Promise(resolve => setTimeout(resolve, 900));
    }

    if (lastFallbackText) {
      return { conversationId, replyText: lastFallbackText };
    }
    throw new Error('等待 Antigravity 回复超时');
  }
}
