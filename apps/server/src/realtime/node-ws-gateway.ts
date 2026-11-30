import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  NodeToHubFrameSchema,
  type AntigravityProjectInfo,
  type ConnectedNodeStatus,
  type HubToNodeFrame,
  type NodeToHubFrame
} from '@brain-hub/protocol';
import type { NodeRepository } from '@brain-hub/db';
import { WebSocket, WebSocketServer } from 'ws';
import { timingSafeStringEqual } from '../auth/password-hasher.js';
import type { RealtimeEventBus } from './event-bus.js';

export interface ActiveNodeConnection {
  nodeId: string;
  name: string;
  generation: number;
  defaultModel: string;
  capabilities: string[];
  projects: AntigravityProjectInfo[];
  busyTurnIds: Set<string>;
  lastHeartbeatAt: string;
  socket: WebSocket;
}

export interface NodeTurnCallbacks {
  onAccepted?: (conversationId: string) => void;
  onProgress?: (stage: string, text?: string) => void;
}

interface PendingTurnExecution {
  nodeId: string;
  resolve: (result: { conversationId: string; replyText: string }) => void;
  reject: (err: Error) => void;
  callbacks: NodeTurnCallbacks;
  timer: NodeJS.Timeout;
}

const HEARTBEAT_INTERVAL_MS = 20_000;
const TURN_TIMEOUT_MS = 180_000;

export class NodeWsGateway {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly activeConnections = new Map<string, ActiveNodeConnection>();
  private readonly pendingTurns = new Map<string, PendingTurnExecution>();
  private generationCounter = 0;

  constructor(
    private readonly nodeToken: string,
    private readonly nodeRepo: NodeRepository,
    private readonly eventBus: RealtimeEventBus
  ) {}

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const reqUrl = new URL(request.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/ws/node') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const authHeader = String(request.headers.authorization || '');
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const queryToken = reqUrl.searchParams.get('token')?.trim() ?? '';
    const providedToken = bearerToken || queryToken;

    if (!this.nodeToken || !providedToken || !timingSafeStringEqual(providedToken, this.nodeToken)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(request, socket, head, ws => {
      this.attachSocket(ws);
    });
  }

  private attachSocket(ws: WebSocket): void {
    let registeredNodeId: string | null = null;
    let socketGeneration = 0;

    ws.on('message', raw => {
      let frame: NodeToHubFrame;
      try {
        const json = JSON.parse(raw.toString('utf8'));
        frame = NodeToHubFrameSchema.parse(json);
      } catch {
        ws.close(1003, 'invalid protocol frame');
        return;
      }

      if (frame.type === 'node.hello') {
        this.generationCounter += 1;
        socketGeneration = this.generationCounter;
        registeredNodeId = frame.nodeId;

        const previous = this.activeConnections.get(frame.nodeId);
        const now = new Date().toISOString();
        const conn: ActiveNodeConnection = {
          nodeId: frame.nodeId,
          name: frame.name,
          generation: socketGeneration,
          defaultModel: frame.defaultModel,
          capabilities: frame.capabilities,
          projects: frame.projects,
          busyTurnIds: new Set(),
          lastHeartbeatAt: now,
          socket: ws
        };
        this.activeConnections.set(frame.nodeId, conn);

        this.nodeRepo.upsertNode({
          nodeId: frame.nodeId,
          name: frame.name,
          defaultModel: frame.defaultModel,
          capabilities: frame.capabilities,
          projects: frame.projects,
          lastHeartbeatAt: now
        });

        this.sendFrame(ws, {
          type: 'hub.welcome',
          nodeId: frame.nodeId,
          generation: socketGeneration,
          heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS
        });

        if (previous && previous.socket !== ws && previous.socket.readyState === WebSocket.OPEN) {
          previous.socket.close(4001, 'superseded by newer generation');
        }

        this.eventBus.publish({
          type: 'node.status.changed',
          node: this.toStatus(conn, true)
        });
        return;
      }

      if (!registeredNodeId) {
        ws.close(1002, 'expected node.hello first');
        return;
      }

      const active = this.activeConnections.get(registeredNodeId);
      if (!active || active.generation !== socketGeneration) {
        return;
      }

      if (frame.type === 'node.heartbeat') {
        const now = new Date().toISOString();
        active.lastHeartbeatAt = now;
        active.busyTurnIds = new Set(frame.busyTurnIds);
        this.nodeRepo.touchHeartbeat(registeredNodeId, now);
        return;
      }

      if (frame.type === 'node.turn.accepted') {
        active.busyTurnIds.add(frame.turnId);
        this.pendingTurns.get(frame.turnId)?.callbacks.onAccepted?.(frame.conversationId);
        return;
      }

      if (frame.type === 'node.turn.progress') {
        this.pendingTurns.get(frame.turnId)?.callbacks.onProgress?.(frame.stage, frame.text);
        return;
      }

      if (frame.type === 'node.turn.completed') {
        active.busyTurnIds.delete(frame.turnId);
        const pending = this.pendingTurns.get(frame.turnId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingTurns.delete(frame.turnId);
          pending.resolve({
            conversationId: frame.conversationId,
            replyText: frame.replyText
          });
        }
        return;
      }

      if (frame.type === 'node.turn.failed') {
        active.busyTurnIds.delete(frame.turnId);
        const pending = this.pendingTurns.get(frame.turnId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingTurns.delete(frame.turnId);
          pending.reject(new Error(frame.error));
        }
      }
    });

    ws.on('close', () => {
      if (!registeredNodeId) return;
      const current = this.activeConnections.get(registeredNodeId);
      // Critical invariant (Paperclip pattern): stale socket close MUST NOT evict a newer generation!
      if (!current || current.generation !== socketGeneration) {
        return;
      }

      this.activeConnections.delete(registeredNodeId);
      this.eventBus.publish({
        type: 'node.status.changed',
        node: this.toStatus(current, false)
      });

      for (const [turnId, pending] of this.pendingTurns.entries()) {
        if (pending.nodeId === registeredNodeId) {
          clearTimeout(pending.timer);
          this.pendingTurns.delete(turnId);
          pending.reject(new Error(`执行节点「${current.name}」连接断开`));
        }
      }
    });
  }

  private sendFrame(ws: WebSocket, frame: HubToNodeFrame): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  }

  private toStatus(conn: ActiveNodeConnection, online: boolean): ConnectedNodeStatus {
    return {
      nodeId: conn.nodeId,
      name: conn.name,
      online,
      generation: conn.generation,
      defaultModel: conn.defaultModel,
      capabilities: conn.capabilities,
      projects: conn.projects,
      busyTurnCount: online ? conn.busyTurnIds.size : 0,
      lastHeartbeatAt: conn.lastHeartbeatAt
    };
  }

  listNodeStatuses(): ConnectedNodeStatus[] {
    const stored = this.nodeRepo.listNodes();
    const result = new Map<string, ConnectedNodeStatus>();

    for (const record of stored) {
      result.set(record.nodeId, {
        nodeId: record.nodeId,
        name: record.name,
        online: false,
        generation: 0,
        defaultModel: record.defaultModel,
        capabilities: record.capabilities,
        projects: record.projects,
        busyTurnCount: 0,
        lastHeartbeatAt: record.lastHeartbeatAt
      });
    }

    for (const active of this.activeConnections.values()) {
      result.set(active.nodeId, this.toStatus(active, true));
    }

    return [...result.values()].sort((a, b) => Number(b.online) - Number(a.online));
  }

  selectOnlineNode(preferredNodeId?: string | null): ActiveNodeConnection | null {
    if (preferredNodeId) {
      const preferred = this.activeConnections.get(preferredNodeId);
      if (preferred && preferred.socket.readyState === WebSocket.OPEN) {
        return preferred;
      }
    }
    for (const conn of this.activeConnections.values()) {
      if (conn.socket.readyState === WebSocket.OPEN) {
        return conn;
      }
    }
    return null;
  }

  executeTurn(
    node: ActiveNodeConnection,
    params: {
      turnId: string;
      sessionId: string;
      conversationId: string | null;
      title: string;
      prompt: string;
      model?: string;
      projectId?: string;
    },
    callbacks: NodeTurnCallbacks = {}
  ): Promise<{ conversationId: string; replyText: string }> {
    return new Promise((resolve, reject) => {
      if (node.socket.readyState !== WebSocket.OPEN) {
        reject(new Error(`节点「${node.name}」当前离线`));
        return;
      }

      const timer = setTimeout(() => {
        this.pendingTurns.delete(params.turnId);
        node.busyTurnIds.delete(params.turnId);
        this.sendFrame(node.socket, { type: 'hub.turn.cancel', turnId: params.turnId });
        reject(new Error('本机 Antigravity 节点执行超时'));
      }, TURN_TIMEOUT_MS);

      this.pendingTurns.set(params.turnId, {
        nodeId: node.nodeId,
        resolve,
        reject,
        callbacks,
        timer
      });

      node.busyTurnIds.add(params.turnId);
      this.sendFrame(node.socket, {
        type: 'hub.turn.start',
        turnId: params.turnId,
        sessionId: params.sessionId,
        conversationId: params.conversationId,
        title: params.title,
        prompt: params.prompt,
        model: params.model,
        projectId: params.projectId
      });
    });
  }

  closeAll(): void {
    for (const pending of this.pendingTurns.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Brain Hub 服务正在关闭'));
    }
    this.pendingTurns.clear();
    for (const conn of this.activeConnections.values()) {
      conn.socket.close(1001, 'server shutting down');
    }
    this.activeConnections.clear();
    this.wss.close();
  }
}
