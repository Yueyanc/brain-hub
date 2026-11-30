import type { AntigravityProjectInfo } from '@brain-hub/protocol';
import type { BrainDatabase } from './connection.js';

export interface StoredNodeRecord {
  nodeId: string;
  name: string;
  defaultModel: string;
  capabilities: string[];
  projects: AntigravityProjectInfo[];
  lastHeartbeatAt: string | null;
  updatedAt: string;
}

interface NodeRow {
  node_id: string;
  name: string;
  default_model: string;
  capabilities_json: string;
  projects_json: string;
  last_heartbeat_at: string | null;
  updated_at: string;
}

export class NodeRepository {
  constructor(private readonly db: BrainDatabase) {}

  upsertNode(record: {
    nodeId: string;
    name: string;
    defaultModel: string;
    capabilities: string[];
    projects: AntigravityProjectInfo[];
    lastHeartbeatAt: string;
  }): void {
    const now = new Date().toISOString();
    this.db.raw
      .prepare(
        `INSERT INTO nodes (node_id, name, default_model, capabilities_json, projects_json, last_heartbeat_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(node_id) DO UPDATE SET
           name = excluded.name,
           default_model = excluded.default_model,
           capabilities_json = excluded.capabilities_json,
           projects_json = excluded.projects_json,
           last_heartbeat_at = excluded.last_heartbeat_at,
           updated_at = excluded.updated_at`
      )
      .run(
        record.nodeId,
        record.name,
        record.defaultModel,
        JSON.stringify(record.capabilities),
        JSON.stringify(record.projects),
        record.lastHeartbeatAt,
        now
      );
  }

  touchHeartbeat(nodeId: string, timestamp: string): void {
    this.db.raw
      .prepare('UPDATE nodes SET last_heartbeat_at = ?, updated_at = ? WHERE node_id = ?')
      .run(timestamp, timestamp, nodeId);
  }

  listNodes(): StoredNodeRecord[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM nodes ORDER BY updated_at DESC')
      .all() as unknown as NodeRow[];

    return rows.map(row => ({
      nodeId: row.node_id,
      name: row.name,
      defaultModel: row.default_model,
      capabilities: JSON.parse(row.capabilities_json) as string[],
      projects: JSON.parse(row.projects_json) as AntigravityProjectInfo[],
      lastHeartbeatAt: row.last_heartbeat_at,
      updatedAt: row.updated_at
    }));
  }
}
