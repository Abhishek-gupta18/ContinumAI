import type { MemoryNode } from '../../api/types';
import { PROVIDER_THEMES } from '../../data/dashboardData';
import { COLONY_COLORS } from '../../utils/colonyPhysics';
import { kindLabel } from '../providers/logic';

export type ContextRole = 'included' | 'summarized' | 'excluded';

export interface GraphNode extends MemoryNode {
  agent: string;
  agentLabel: string;
  color: string;
  clusterId: string;
  contextRole: ContextRole;
  summarizedByCheckpointId: string | null;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: 'prev' | 'reference';
  style: 'solid' | 'dashed';
  color: string;
}

export interface GraphCluster {
  id: string;
  label: string;
  checkpointId: string | null;
  nodeIds: string[];
}

export interface GraphAgentSummary {
  agent: string;
  label: string;
  count: number;
  color: string;
}

export interface GraphModel {
  nodes: GraphNode[];
  edges: GraphEdge[];
  clusters: GraphCluster[];
  agents: GraphAgentSummary[];
}

function normalizeAgentKey(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return 'custom';
  if (lower === 'none') return 'none';
  if (
    lower.includes('openai_compat') ||
    lower.includes('openai-compat') ||
    lower === 'compat'
  ) {
    return 'openai_compat';
  }
  if (lower.includes('openrouter')) return 'openrouter';
  if (
    lower.includes('openai') ||
    lower.includes('gpt') ||
    /^o[134](-|$)/.test(lower)
  ) {
    return 'openai';
  }
  if (lower.includes('gemini') || lower.includes('google')) return 'gemini';
  if (lower.includes('claude') || lower.includes('anthropic')) return 'claude';
  if (
    lower.includes('nvidia') ||
    lower.includes('nim') ||
    lower.includes('llama') ||
    lower.includes('nemotron') ||
    lower.includes('mistral')
  ) {
    return 'nvidia';
  }
  return lower;
}

export function deriveAgent(
  node: Pick<MemoryNode, 'provider' | 'model_used' | 'status_at_this_point'>,
): string {
  if (node.status_at_this_point === 'blocked') {
    return 'none';
  }
  if (node.provider && node.provider.trim() !== '') {
    return normalizeAgentKey(node.provider);
  }
  if (node.model_used && node.model_used.trim() !== '') {
    return normalizeAgentKey(node.model_used);
  }
  return 'custom';
}

export function providerLabel(
  agentOrProvider: string | null | undefined,
  modelUsed?: string | null,
): string {
  const raw =
    agentOrProvider && agentOrProvider.trim() !== ''
      ? agentOrProvider
      : modelUsed && modelUsed.trim() !== ''
        ? modelUsed
        : '';

  if (!raw) return 'None';
  const key = normalizeAgentKey(raw);
  if (key === 'none') return 'None';
  if (key === 'openai_compat') return 'OpenAI-compatible';
  if (key === 'openrouter') return 'OpenRouter';
  if (key === 'custom') return 'Custom';
  return kindLabel(key);
}

export function agentColor(agent: string): string {
  switch (normalizeAgentKey(agent)) {
    case 'openai':
      return COLONY_COLORS.gptTurn;
    case 'gemini':
      return COLONY_COLORS.geminiTurn;
    case 'claude':
      return COLONY_COLORS.claudeTurn;
    case 'nvidia':
      return PROVIDER_THEMES.nvidia.color;
    case 'openrouter':
    case 'openai_compat':
      return COLONY_COLORS.openrouterTurn;
    case 'none':
      return '#64748B';
    default:
      return '#C4B5FD';
  }
}

function checkpointLabel(content: string | null | undefined): string {
  const firstLine = String(content ?? '')
    .split(/\r?\n/)[0]
    .trim();
  return firstLine || 'Start';
}

export function buildGraphModel(nodes: MemoryNode[]): GraphModel {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return { nodes: [], edges: [], clusters: [], agents: [] };
  }

  const nodeById = new Map<string, MemoryNode>();
  for (const n of nodes) {
    if (n && n.node_id) {
      nodeById.set(n.node_id, n);
    }
  }

  let latestCheckpointIdx = -1;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i]?.type === 'checkpoint') {
      latestCheckpointIdx = i;
    }
  }
  const latestCheckpointId =
    latestCheckpointIdx >= 0 ? nodes[latestCheckpointIdx].node_id : null;

  const clusters: GraphCluster[] = [];
  let currentCluster: GraphCluster = {
    id: 'cluster-start',
    label: 'Start',
    checkpointId: null,
    nodeIds: [],
  };

  const agentCounts = new Map<string, number>();
  const graphNodes: GraphNode[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const raw = nodes[i];
    if (!raw || !raw.node_id) continue;

    if (raw.type === 'checkpoint') {
      if (currentCluster.nodeIds.length > 0 || clusters.length > 0) {
        clusters.push(currentCluster);
      }
      currentCluster = {
        id: `cluster-${raw.node_id}`,
        label: checkpointLabel(raw.content),
        checkpointId: raw.node_id,
        nodeIds: [],
      };
    }

    currentCluster.nodeIds.push(raw.node_id);

    const agent = deriveAgent(raw);
    const label = providerLabel(agent);
    const color = agentColor(agent);
    agentCounts.set(agent, (agentCounts.get(agent) ?? 0) + 1);

    let contextRole: ContextRole = 'included';
    let summarizedByCheckpointId: string | null = null;
    if (raw.status_at_this_point === 'blocked') {
      contextRole = 'excluded';
    } else if (latestCheckpointIdx !== -1 && i < latestCheckpointIdx) {
      contextRole = 'summarized';
      summarizedByCheckpointId = latestCheckpointId;
    } else if (
      raw.status_at_this_point === 'done' ||
      i === latestCheckpointIdx
    ) {
      contextRole = 'included';
    }

    graphNodes.push({
      ...raw,
      failed_providers: Array.isArray(raw.failed_providers)
        ? raw.failed_providers
        : [],
      references: Array.isArray(raw.references) ? raw.references : null,
      reply: raw.reply ?? null,
      provider: raw.provider ?? null,
      prev_id: raw.prev_id ?? null,
      agent,
      agentLabel: label,
      color,
      clusterId: currentCluster.id,
      contextRole,
      summarizedByCheckpointId,
    });
  }

  if (currentCluster.nodeIds.length > 0) {
    clusters.push(currentCluster);
  }

  const graphNodeById = new Map<string, GraphNode>(
    graphNodes.map((n) => [n.node_id, n]),
  );

  const edges: GraphEdge[] = [];
  const seenEdgeIds = new Set<string>();

  for (const gn of graphNodes) {
    if (gn.prev_id && nodeById.has(gn.prev_id) && gn.prev_id !== gn.node_id) {
      const edgeId = `prev:${gn.prev_id}->${gn.node_id}`;
      if (!seenEdgeIds.has(edgeId)) {
        seenEdgeIds.add(edgeId);
        edges.push({
          id: edgeId,
          source: gn.prev_id,
          target: gn.node_id,
          kind: 'prev',
          style: 'solid',
          color: gn.color,
        });
      }
    }

    if (Array.isArray(gn.references)) {
      for (const refId of gn.references) {
        if (refId && graphNodeById.has(refId) && refId !== gn.node_id) {
          const edgeId = `ref:${refId}->${gn.node_id}`;
          if (!seenEdgeIds.has(edgeId)) {
            seenEdgeIds.add(edgeId);
            edges.push({
              id: edgeId,
              source: refId,
              target: gn.node_id,
              kind: 'reference',
              style: 'dashed',
              color: COLONY_COLORS.decision,
            });
          }
        }
      }
    }
  }

  const agents: GraphAgentSummary[] = Array.from(agentCounts.entries()).map(
    ([agent, count]) => ({
      agent,
      label: providerLabel(agent),
      count,
      color: agentColor(agent),
    }),
  );

  return {
    nodes: graphNodes,
    edges,
    clusters,
    agents,
  };
}
