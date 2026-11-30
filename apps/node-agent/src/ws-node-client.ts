import {
  HubToNodeFrameSchema,
  type HubToNodeFrame,
  type HubTurnStartFrame,
  type NodeToHubFrame
} from '@brain-hub/protocol';
import { WebSocket } from 'ws';
import { discoverAntigravityProjects, LocalAntigravityRunner } from './antigravity-runner.js';

export interface NodeAgentConfig {
  hubWsUrl: string;
  nodeToken: string;
  nodeId: string;
  nodeName: string;
  defaultModel: string;
  defaultProjectId: string;
}

export class BrainNodeClient {
  private readonly runner = new LocalAntigravityRunner();
  private readonly activeTurns = new Map<string, AbortController>();
  private socket: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private stopped = false;

  constructor(private readonly config: NodeAgentConfig) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    for (const controller of this.activeTurns.values()) {
      controller.abort();
    }
    this.activeTurns.clear();
    this.socket?.close(1000, 'node agent stopped');
    this.socket = null;
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private connect(): void {
    if (this.stopped) return;
    this.clearTimers();

    console.log(`[brain-node] connecting to ${this.config.hubWsUrl} as ${this.config.nodeId}...`);
    const ws = new WebSocket(this.config.hubWsUrl, {
      headers: {
        Authorization: `Bearer ${this.config.nodeToken}`
      }
    });
    this.socket = ws;

    ws.on('open', () => {
      this.reconnectAttempt = 0;
      const projects = discoverAntigravityProjects();
      this.sendFrame({
        type: 'node.hello',
        nodeId: this.config.nodeId,
        name: this.config.nodeName,
        version: '0.1.0',
        defaultModel: this.config.defaultModel,
        capabilities: ['antigravity', 'local-files'],
        projects
      });
    });

    ws.on('message', raw => {
      let frame: HubToNodeFrame;
      try {
        frame = HubToNodeFrameSchema.parse(JSON.parse(raw.toString('utf8')));
      } catch (err) {
        console.warn('[brain-node] ignored invalid hub frame:', err);
        return;
      }

      if (frame.type === 'hub.welcome') {
        console.log(
          `[brain-node] connected (generation=${frame.generation}, heartbeat=${frame.heartbeatIntervalMs}ms)`
        );
        this.heartbeatTimer = setInterval(() => {
          this.sendFrame({
            type: 'node.heartbeat',
            nodeId: this.config.nodeId,
            busyTurnIds: [...this.activeTurns.keys()]
          });
        }, frame.heartbeatIntervalMs);
        return;
      }

      if (frame.type === 'hub.turn.start') {
        void this.handleTurnStart(frame);
        return;
      }

      if (frame.type === 'hub.turn.cancel') {
        this.activeTurns.get(frame.turnId)?.abort();
      }
    });

    ws.on('close', (code, reason) => {
      this.clearTimers();
      if (this.stopped) return;
      console.warn(
        `[brain-node] disconnected (code=${code}, reason=${reason.toString('utf8') || 'none'})`
      );
      this.scheduleReconnect();
    });

    ws.on('error', err => {
      console.warn(`[brain-node] websocket error: ${err.message}`);
    });
  }

  private scheduleReconnect(): void {
    const delayMs = Math.min(30_000, 1500 * 2 ** Math.min(this.reconnectAttempt, 5));
    this.reconnectAttempt += 1;
    console.log(`[brain-node] reconnecting in ${delayMs}ms...`);
    this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
  }

  private async handleTurnStart(frame: HubTurnStartFrame): Promise<void> {
    const controller = new AbortController();
    this.activeTurns.set(frame.turnId, controller);

    try {
      const result = await this.runner.runTurn({
        conversationId: frame.conversationId,
        title: frame.title,
        prompt: frame.prompt,
        model: frame.model ?? this.config.defaultModel,
        projectId: frame.projectId ?? this.config.defaultProjectId,
        signal: controller.signal,
        onAccepted: conversationId => {
          this.sendFrame({
            type: 'node.turn.accepted',
            turnId: frame.turnId,
            conversationId
          });
        }
      });

      this.sendFrame({
        type: 'node.turn.completed',
        turnId: frame.turnId,
        conversationId: result.conversationId,
        replyText: result.replyText
      });
    } catch (err) {
      this.sendFrame({
        type: 'node.turn.failed',
        turnId: frame.turnId,
        error: err instanceof Error ? err.message : '本机执行失败'
      });
    } finally {
      this.activeTurns.delete(frame.turnId);
    }
  }

  private sendFrame(frame: NodeToHubFrame): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(frame));
    }
  }
}
