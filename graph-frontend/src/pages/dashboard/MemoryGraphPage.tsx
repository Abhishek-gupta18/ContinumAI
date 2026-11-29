import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { MemoryNode, SessionSummary } from '../../api/types';
import { getSessionNodes, getSessions } from '../../api/endpoints';
import { ApiError } from '../../api/http';
import { KnowledgeGlobeBackground } from '../../components/KnowledgeGlobeBackground';
import { useDashboard } from '../../context/DashboardContext';
import { buildGraphModel } from '../../features/graph/buildGraphModel';
import { sortSessions } from '../../features/playground/logic';

export const MemoryGraphPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const isDemo = searchParams.get('demo') === '1';
  const urlSessionId = searchParams.get('session') ?? '';

  const { selectedSessionId, setSelectedSessionId } = useDashboard();

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  const [nodes, setNodes] = useState<MemoryNode[]>([]);
  const [nodesForSession, setNodesForSession] = useState<string | null>(null);
  const [nodesLoading, setNodesLoading] = useState(false);
  const [nodesError, setNodesError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const sessionsRef = useRef<SessionSummary[]>([]);

  // Demo mode: dynamically load demo data ONLY when ?demo=1
  useEffect(() => {
    if (!isDemo) return;
    let alive = true;
    setSessionsLoading(true);
    setSessionsError(null);
    setNodesError(null);

    import('../../features/graph/demoData')
      .then((mod) => {
        if (!alive) return;
        setSessions([mod.DEMO_SESSION_SUMMARY]);
        sessionsRef.current = [mod.DEMO_SESSION_SUMMARY];
        setSelectedSessionId(mod.DEMO_SESSION_SUMMARY.id);
        setNodes(mod.DEMO_NODES);
        setNodesForSession(mod.DEMO_SESSION_SUMMARY.id);
      })
      .catch((err) => {
        if (!alive) return;
        setSessionsError(err instanceof Error ? err.message : 'Failed to load demo data.');
      })
      .finally(() => {
        if (alive) setSessionsLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [isDemo, setSelectedSessionId]);

  // Real mode: fetch authenticated sessions from gateway
  useEffect(() => {
    if (isDemo) return;
    let alive = true;
    setSessionsLoading(true);
    setSessionsError(null);

    getSessions()
      .then((resp) => {
        if (!alive) return;
        const sorted = sortSessions(resp.sessions);
        setSessions(sorted);
        sessionsRef.current = sorted;

        if (sorted.length === 0) {
          setNodes([]);
          setNodesForSession(null);
          return;
        }

        const fromUrl = urlSessionId
          ? sorted.find((s) => s.id === urlSessionId)
          : undefined;
        const fromCtx = selectedSessionId
          ? sorted.find((s) => s.id === selectedSessionId)
          : undefined;
        const target = fromUrl ?? fromCtx ?? sorted[0];

        if (target.id !== selectedSessionId) {
          setSelectedSessionId(target.id);
        }
        if (urlSessionId !== target.id) {
          setSearchParams({ session: target.id }, { replace: true });
        }
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 401) {
          setSessionsError('Your session has expired.');
        } else {
          setSessionsError(
            err instanceof Error ? err.message : 'Could not load sessions.',
          );
        }
      })
      .finally(() => {
        if (alive) setSessionsLoading(false);
      });

    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDemo, reloadToken]);

  const activeSessionId = isDemo
    ? sessions[0]?.id ?? ''
    : (urlSessionId && sessions.some((s) => s.id === urlSessionId)
        ? urlSessionId
        : selectedSessionId);

  // Fetch nodes for active session in real mode
  useEffect(() => {
    if (isDemo || sessionsLoading || sessionsError) return;
    if (!activeSessionId || !sessionsRef.current.some((s) => s.id === activeSessionId)) {
      return;
    }
    if (activeSessionId === nodesForSession) return;

    let alive = true;
    setNodesLoading(true);
    setNodesError(null);

    getSessionNodes(activeSessionId)
      .then((resp) => {
        if (!alive) return;
        setNodes(resp.nodes);
        setNodesForSession(resp.session_id);
      })
      .catch((err) => {
        if (!alive) return;
        setNodes([]);
        setNodesForSession(null);
        if (err instanceof ApiError && err.status === 401) {
          setNodesError('Your session has expired.');
        } else {
          setNodesError(
            err instanceof Error
              ? err.message
              : 'Could not load memory nodes for this session.',
          );
        }
      })
      .finally(() => {
        if (alive) setNodesLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [
    isDemo,
    activeSessionId,
    sessionsLoading,
    sessionsError,
    nodesForSession,
    reloadToken,
  ]);

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      if (isDemo) return;
      setSelectedSessionId(sessionId);
      setSearchParams({ session: sessionId });
    },
    [isDemo, setSearchParams, setSelectedSessionId],
  );

  const handleRetry = useCallback(() => {
    sessionsRef.current = [];
    setNodesForSession(null);
    setNodes([]);
    setReloadToken((t) => t + 1);
  }, []);

  const visibleNodes = useMemo(
    () => (nodesForSession === activeSessionId ? nodes : []),
    [nodes, nodesForSession, activeSessionId],
  );

  const model = useMemo(() => buildGraphModel(visibleNodes), [visibleNodes]);

  return (
    <div className="space-y-4 h-full flex flex-col">
      {/* Title Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-2 border-b border-[#232733]/60 shrink-0">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#F1F3F9]">
            Shared Memory Graph
          </h1>
          <p className="text-xs sm:text-sm text-[#8A92A6] mt-1">
            Obsidian-style linked memory chains. Nodes retain full conversational context across model failovers.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isDemo && (
            <span className="text-xs font-mono-code text-amber-200 bg-amber-400/15 border border-amber-400/35 px-2.5 py-1 rounded-lg">
              Demo data
            </span>
          )}
          <span className="text-xs font-mono-code text-[#BFD4FF] bg-[#12151C] border border-[#232733] px-2.5 py-1 rounded-lg">
            {nodesLoading ? '…' : model.nodes.length} Memory Nodes
          </span>
        </div>
      </div>

      {/* Full-bleed Spatial Knowledge Globe Window */}
      <div className="relative flex-1 min-h-[640px] rounded-xl overflow-hidden border border-[#232733] bg-[#080A12]">
        <KnowledgeGlobeBackground
          model={model}
          sessions={sessions}
          selectedSessionId={activeSessionId}
          onSelectSession={handleSelectSession}
          loading={sessionsLoading}
          nodesLoading={nodesLoading}
          error={sessionsError || nodesError}
          onRetry={handleRetry}
          isDemo={isDemo}
        />
      </div>
    </div>
  );
};
