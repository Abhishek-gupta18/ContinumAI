import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SessionSummary } from '../api/types';
import {
  type GraphModel,
  type GraphNode,
  providerLabel,
} from '../features/graph/buildGraphModel';

export type GlobeMode = 'room' | 'island' | 'mindmap' | 'connect';

export interface KnowledgeGlobeBackgroundProps {
  model: GraphModel;
  sessions: SessionSummary[];
  selectedSessionId: string;
  onSelectSession: (sessionId: string) => void;
  loading?: boolean;
  nodesLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  isDemo?: boolean;
}

const CAMERA_PRESETS: Record<
  GlobeMode,
  { pos: [number, number, number]; target: [number, number, number] }
> = {
  room: { pos: [14, 8.5, 22], target: [0, 1.5, 0] },
  island: { pos: [24, 16, 36], target: [0, 1.0, 0] },
  mindmap: { pos: [34, 22, 54], target: [0, 1.5, 0] },
  connect: { pos: [-30, 16, 48], target: [0, 1.0, 0] },
};

interface MakeBoxOpts {
  pos?: [number, number, number];
  rot?: [number, number, number];
  emissive?: boolean;
  emissiveColor?: number;
  emissiveIntensity?: number;
  roughness?: number;
  metalness?: number;
  map?: THREE.Texture | null;
  noShadow?: boolean;
}

function detectLightDevice(): { isCoarse: boolean; isLight: boolean } {
  if (typeof window === 'undefined') {
    return { isCoarse: false, isLight: false };
  }
  const isCoarse = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const lowMem = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;
  return { isCoarse, isLight: isCoarse || lowMem };
}

function formatActivity(iso: string | null): string {
  if (!iso) return 'No activity';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function computeNodePositions(
  model: GraphModel,
  mode: GlobeMode,
  activeClusterId: string | null,
): Map<string, [number, number, number]> {
  const positions = new Map<string, [number, number, number]>();
  const { nodes, agents } = model;
  const count = nodes.length;
  if (count === 0) return positions;

  if (mode === 'mindmap' || mode === 'connect') {
    if (count === 1) {
      positions.set(nodes[0].node_id, [0, 6, 17]);
      return positions;
    }
    if (count === 2) {
      positions.set(nodes[0].node_id, [-7.5, 5.5, 16.5]);
      positions.set(nodes[1].node_id, [7.5, 5.5, 16.5]);
      return positions;
    }
    if (count === 3) {
      positions.set(nodes[0].node_id, [-9.5, 4, 16]);
      positions.set(nodes[1].node_id, [0, 9.5, 18.5]);
      positions.set(nodes[2].node_id, [9.5, 4, 16]);
      return positions;
    }

    if (mode === 'connect') {
      for (let i = 0; i < count; i++) {
        const t = count > 1 ? i / (count - 1) : 0;
        const angle = t * Math.PI * 3.5 + 0.35;
        const r = 16 + (i % 3) * 2.2;
        const y = -8 + t * 18 + Math.sin(i * 1.4) * 1.4;
        positions.set(nodes[i].node_id, [
          Math.sin(angle) * r,
          y,
          Math.cos(angle) * r,
        ]);
      }
      return positions;
    }

    const goldenRatio = (1 + Math.sqrt(5)) / 2;
    for (let i = 0; i < count; i++) {
      const theta = (2 * Math.PI * i) / goldenRatio;
      const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
      const r = 20.5 + Math.sin(i * 1.7) * 1.1;
      const x = r * Math.sin(phi) * Math.sin(theta);
      const y = r * Math.cos(phi) + 1.5;
      const z = r * Math.sin(phi) * Math.cos(theta);
      positions.set(nodes[i].node_id, [x, y, z]);
    }
    return positions;
  }

  if (mode === 'room') {
    const clusterMembers = nodes.filter(
      (n) => !activeClusterId || n.clusterId === activeClusterId,
    );
    const otherMembers = nodes.filter(
      (n) => activeClusterId && n.clusterId !== activeClusterId,
    );

    const mCount = clusterMembers.length;
    clusterMembers.forEach((n, idx) => {
      const span = Math.PI * 1.3;
      const angle =
        mCount === 1
          ? 0
          : -span / 2 + (idx / Math.max(1, mCount - 1)) * span;
      const r = 12.2 + (idx % 2) * 1.6;
      const y = 1.8 + Math.sin(idx * 1.3) * 3.4;
      positions.set(n.node_id, [Math.sin(angle) * r, y, Math.cos(angle) * r]);
    });

    otherMembers.forEach((n, idx) => {
      const angle = (idx / Math.max(1, otherMembers.length)) * Math.PI * 2 + Math.PI;
      const r = 23;
      const y = -3 + ((idx % 5) - 2) * 3.2;
      positions.set(n.node_id, [Math.sin(angle) * r, y, Math.cos(angle) * r]);
    });
    return positions;
  }

  // mode === 'island': grouped by agent
  const agentIndexMap = new Map<string, number>();
  agents.forEach((a, idx) => agentIndexMap.set(a.agent, idx));
  const agentCounters = new Map<string, number>();
  const agentTotals = new Map<string, number>();
  for (const n of nodes) {
    agentTotals.set(n.agent, (agentTotals.get(n.agent) ?? 0) + 1);
  }
  const agentCount = Math.max(1, agents.length);

  for (const n of nodes) {
    const aIdx = agentIndexMap.get(n.agent) ?? 0;
    const localIdx = agentCounters.get(n.agent) ?? 0;
    agentCounters.set(n.agent, localIdx + 1);
    const localTotal = agentTotals.get(n.agent) ?? 1;

    const sectorAngle =
      agentCount === 1
        ? 0
        : (aIdx / agentCount) * Math.PI * 2 + 0.35;
    const hubX = Math.sin(sectorAngle) * 18.5;
    const hubY = (aIdx % 2 === 0 ? 1 : -1) * 3.5 + 1.5;
    const hubZ = Math.cos(sectorAngle) * 18.5;

    const subAngle = (localIdx / Math.max(1, localTotal)) * Math.PI * 2;
    const spread = localTotal === 1 ? 0 : Math.min(5.2, 1.8 + localTotal * 0.25);
    const x = hubX + Math.cos(subAngle) * spread;
    const y = hubY + Math.sin(localIdx * 1.4) * Math.min(3.5, spread * 0.65);
    const z = hubZ + Math.sin(subAngle) * spread;
    positions.set(n.node_id, [x, y, z]);
  }

  return positions;
}

export const KnowledgeGlobeBackground: React.FC<KnowledgeGlobeBackgroundProps> = ({
  model,
  sessions,
  selectedSessionId,
  onSelectSession,
  loading = false,
  nodesLoading = false,
  error = null,
  onRetry,
  isDemo = false,
}) => {
  const deviceInfo = useMemo(() => detectLightDevice(), []);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const calloutsLayerRef = useRef<HTMLDivElement | null>(null);
  const calloutSvgRef = useRef<SVGSVGElement | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const sessionWrapRef = useRef<HTMLDivElement | null>(null);

  const [mode, setMode] = useState<GlobeMode>(
    deviceInfo.isLight ? 'room' : 'mindmap',
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activeClusterId, setActiveClusterId] = useState<string | null>(null);
  const [activeAgentFilter, setActiveAgentFilter] = useState<string | null>(null);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [checkpointOnly, setCheckpointOnly] = useState(false);

  const [copiedField, setCopiedField] = useState<'prompt' | 'reply' | null>(null);
  const [roomStatus, setRoomStatus] = useState<string>('At studio');

  const modeRef = useRef<GlobeMode>(mode);
  const selectedIdRef = useRef<string | null>(selectedNodeId);
  const isLightRef = useRef<boolean>(deviceInfo.isLight);

  const sceneRefs = useRef<{
    globeGroup: THREE.Group;
    dynamicGroup: THREE.Group;
    interactiveMeshes: THREE.Mesh[];
    nodeMeshesById: Map<string, THREE.Mesh>;
    calloutItems: Array<{
      nodeId: string;
      orb: THREE.Mesh;
      el: HTMLButtonElement;
      lineEl: SVGLineElement;
      offset: number;
    }>;
    focusNode: (nodeId: string) => void;
    setCameraMode: (m: GlobeMode) => void;
    triggerRoomAction: (action: string) => void;
    clearDynamic: () => void;
    disposeDynamicObj: (obj: THREE.Object3D) => void;
  } | null>(null);

  const nodeById = useMemo(
    () => new Map<string, GraphNode>(model.nodes.map((n) => [n.node_id, n])),
    [model.nodes],
  );

  const selectedNode = useMemo(
    () => (selectedNodeId ? nodeById.get(selectedNodeId) ?? null : null),
    [nodeById, selectedNodeId],
  );

  const clusterById = useMemo(
    () => new Map(model.clusters.map((c) => [c.id, c])),
    [model.clusters],
  );

  // Sync activeClusterId when model changes
  useEffect(() => {
    if (model.clusters.length === 0) {
      setActiveClusterId(null);
    } else {
      setActiveClusterId((prev) =>
        prev && model.clusters.some((c) => c.id === prev)
          ? prev
          : model.clusters[model.clusters.length - 1].id,
      );
    }
    setSelectedNodeId((prev) =>
      prev && model.nodes.some((n) => n.node_id === prev) ? prev : null,
    );
    setActiveAgentFilter((prev) =>
      prev && model.agents.some((a) => a.agent === prev) ? prev : null,
    );
  }, [model]);

  useEffect(() => {
    selectedIdRef.current = selectedNodeId;
    if (selectedNode) {
      setActiveClusterId(selectedNode.clusterId);
    }
  }, [selectedNodeId, selectedNode]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  // Esc closes search, session menu, and deselects node; outside click closes popovers
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
        } else if (sessionMenuOpen) {
          setSessionMenuOpen(false);
        } else {
          setSelectedNodeId(null);
        }
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (searchWrapRef.current && !searchWrapRef.current.contains(target)) {
        setSearchOpen(false);
      }
      if (sessionWrapRef.current && !sessionWrapRef.current.contains(target)) {
        setSessionMenuOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('click', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('click', handleClickOutside);
    };
  }, [searchOpen, sessionMenuOpen]);

  // Filtered nodes (by search query, checkpoints-only, and agent filter chip)
  const matchingNodeIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const out = new Set<string>();
    for (const n of model.nodes) {
      if (activeAgentFilter && n.agent !== activeAgentFilter) continue;
      if (checkpointOnly && n.type !== 'checkpoint') continue;
      if (q) {
        const hay = [
          n.content,
          n.reply ?? '',
          n.node_id,
          n.agent,
          n.agentLabel,
          n.model_used,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.add(n.node_id);
    }
    return out;
  }, [model.nodes, activeAgentFilter, checkpointOnly, searchQuery]);

  const searchResults = useMemo(
    () => model.nodes.filter((n) => matchingNodeIds.has(n.node_id)),
    [model.nodes, matchingNodeIds],
  );

  // =========================================================
  // STATIC 3D STUDIO ROOM & RENDERER SETUP (ONCE)
  // =========================================================
  useEffect(() => {
    const container = containerRef.current;
    const calloutsLayer = calloutsLayerRef.current;
    const calloutSvg = calloutSvgRef.current;
    if (!container || !calloutsLayer || !calloutSvg) return;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;
    const dprCap = deviceInfo.isCoarse ? 1 : 1.5;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x080a12);
    scene.fog = new THREE.FogExp2(0x080a12, 0.0045);

    const preset = CAMERA_PRESETS[modeRef.current];
    const camera = new THREE.PerspectiveCamera(44, width / height, 0.5, 600);
    camera.position.set(...preset.pos);

    const renderer = new THREE.WebGLRenderer({
      antialias: !deviceInfo.isCoarse,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    renderer.shadowMap.enabled = !deviceInfo.isLight;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.cursor = 'grab';
    container.insertBefore(renderer.domElement, container.firstChild);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 8;
    controls.maxDistance = 130;
    controls.target.set(...preset.target);

    // Warm cozy studio interior vs. subtle cool outer globe rims
    scene.add(new THREE.HemisphereLight(0xffe7c2, 0x3b2d44, 1.35));
    scene.add(new THREE.AmbientLight(0x47384f, 0.95));

    const deskWarmLight = new THREE.PointLight(0xffb86c, 58, 26, 1.35);
    deskWarmLight.position.set(0, 3.6, -0.4);
    deskWarmLight.castShadow = !deviceInfo.isLight;
    scene.add(deskWarmLight);

    const pegboardWarmLight = new THREE.PointLight(0xffd7a3, 22, 14, 1.4);
    pegboardWarmLight.position.set(-1.8, 3.0, -4.2);
    scene.add(pegboardWarmLight);

    const mushroomPinkLight = new THREE.PointLight(0xff66b2, 16, 11, 1.4);
    mushroomPinkLight.position.set(1.35, 0.9, -3.2);
    scene.add(mushroomPinkLight);

    const cyanRimLight = new THREE.DirectionalLight(0x00e5ff, 0.75);
    cyanRimLight.position.set(-30, 35, 30);
    scene.add(cyanRimLight);

    const violetRimLight = new THREE.DirectionalLight(0xa855f7, 0.6);
    violetRimLight.position.set(35, -15, -25);
    scene.add(violetRimLight);

    const createdTextures: THREE.Texture[] = [];
    const trackTex = (tex: THREE.Texture) => {
      createdTextures.push(tex);
      return tex;
    };

    function makeBox(
      w: number,
      h: number,
      d: number,
      color: number,
      opts: MakeBoxOpts = {},
    ) {
      const geo = new THREE.BoxGeometry(w, h, d);
      const mat = opts.emissive
        ? new THREE.MeshStandardMaterial({
            color,
            emissive: opts.emissiveColor ?? color,
            emissiveIntensity: opts.emissiveIntensity ?? 1.2,
            roughness: 0.25,
            map: opts.map ?? null,
          })
        : new THREE.MeshStandardMaterial({
            color,
            roughness: opts.roughness !== undefined ? opts.roughness : 0.6,
            metalness: opts.metalness ?? 0.05,
            map: opts.map ?? null,
          });
      const mesh = new THREE.Mesh(geo, mat);
      if (opts.pos) mesh.position.set(...opts.pos);
      if (opts.rot) mesh.rotation.set(...opts.rot);
      mesh.castShadow = !opts.noShadow && !deviceInfo.isLight;
      mesh.receiveShadow = true;
      return mesh;
    }

    function makeHerringboneTexture() {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#7c4c29';
        ctx.fillRect(0, 0, 256, 256);
        const tones = ['#8c5730', '#734423', '#966037', '#683c1e'];
        for (let y = 0; y < 256; y += 16) {
          for (let x = 0; x < 256; x += 32) {
            ctx.fillStyle = tones[(x / 32 + y / 16) % tones.length];
            ctx.fillRect(x + 1, y + 1, 30, 14);
          }
        }
      }
      const tex = trackTex(new THREE.CanvasTexture(c));
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(4, 4);
      return tex;
    }

    function makeWoodTileTexture() {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#6f4224';
        ctx.fillRect(0, 0, 256, 256);
        const tones = ['#8a5530', '#754626', '#9b633b', '#663b1f'];
        for (let y = 0; y < 256; y += 32) {
          for (let x = 0; x < 256; x += 32) {
            ctx.fillStyle = tones[((x / 32) * 3 + y / 32) % tones.length];
            ctx.fillRect(x + 1, y + 1, 30, 30);
          }
        }
      }
      const tex = trackTex(new THREE.CanvasTexture(c));
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(2, 2);
      return tex;
    }

    function makeRugTexture() {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 192;
      const ctx = c.getContext('2d');
      if (ctx) {
        // Black outer border with crisp white square dots like the studio rug
        ctx.fillStyle = '#111827';
        ctx.fillRect(0, 0, 256, 192);
        ctx.fillStyle = '#f8fafc';
        for (let x = 8; x <= 248; x += 14) {
          ctx.fillRect(x - 3, 5, 6, 6);
          ctx.fillRect(x - 3, 181, 6, 6);
        }
        for (let y = 18; y <= 174; y += 14) {
          ctx.fillRect(5, y - 3, 6, 6);
          ctx.fillRect(245, y - 3, 6, 6);
        }
        // Rich crimson red interior + warm gold inner trim
        ctx.fillStyle = '#9f1b24';
        ctx.fillRect(18, 18, 220, 156);
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 3;
        ctx.strokeRect(24, 24, 208, 144);
        ctx.fillStyle = '#7f1d1d';
        ctx.fillRect(34, 34, 188, 124);
      }
      return trackTex(new THREE.CanvasTexture(c));
    }

    function makeBookshelfTexture() {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#5c361c';
        ctx.fillRect(0, 0, 256, 256);
        const bookCols = ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ec4899', '#e2e8f0'];
        for (let row = 0; row < 5; row++) {
          const shelfY = row * 50 + 6;
          ctx.fillStyle = '#3b2110';
          ctx.fillRect(8, shelfY, 240, 38);
          let bx = 12;
          let idx = row * 7;
          while (bx < 236) {
            const bw = 9 + ((idx * 5) % 8);
            const bh = 26 + ((idx * 7) % 10);
            ctx.fillStyle = bookCols[idx % bookCols.length];
            ctx.fillRect(bx, shelfY + (38 - bh), bw, bh);
            bx += bw + 3;
            idx++;
          }
          ctx.fillStyle = '#8d5832';
          ctx.fillRect(0, shelfY + 38, 256, 7);
        }
      }
      return trackTex(new THREE.CanvasTexture(c));
    }

    function makeCodeScreenTexture(accentHex: string) {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 160;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#0b1020';
        ctx.fillRect(0, 0, 256, 160);
        ctx.fillStyle = '#151e36';
        ctx.fillRect(0, 0, 56, 160);
        ctx.fillRect(56, 0, 200, 18);
        const cols = ['#38bdf8', accentHex, '#a78bfa', '#4ade80', '#f472b6'];
        for (let i = 0; i < 11; i++) {
          ctx.fillStyle = cols[i % cols.length];
          const indent = (i % 3) * 12;
          const w = 45 + ((i * 37) % 105);
          ctx.fillRect(68 + indent, 28 + i * 11, w, 5);
        }
      }
      return trackTex(new THREE.CanvasTexture(c));
    }

    function makeCuttingMatTexture() {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 192;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#157347';
        ctx.fillRect(0, 0, 256, 192);
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 3;
        ctx.strokeRect(10, 10, 236, 172);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        for (let x = 24; x < 240; x += 20) {
          ctx.beginPath();
          ctx.moveTo(x, 12);
          ctx.lineTo(x, 180);
          ctx.stroke();
        }
        for (let y = 24; y < 180; y += 20) {
          ctx.beginPath();
          ctx.moveTo(12, y);
          ctx.lineTo(244, y);
          ctx.stroke();
        }
      }
      return trackTex(new THREE.CanvasTexture(c));
    }

    // Center Studio Core
    const roomGroup = new THREE.Group();
    scene.add(roomGroup);

    const roomInteractiveMeshes: THREE.Object3D[] = [];
    const registerRoomInteract = (obj: THREE.Object3D, action: string) => {
      obj.userData.roomAction = action;
      roomInteractiveMeshes.push(obj);
      return obj;
    };

    const floorMesh = makeBox(11.8, 0.35, 10.8, 0xffffff, {
      pos: [0, -2.25, 0],
      roughness: 0.45,
      map: makeHerringboneTexture(),
    });

    roomGroup.add(
      makeBox(14.8, 0.7, 13.6, 0x2f6e33, { pos: [0, -2.95, 0], roughness: 0.9 }),
      makeBox(14.0, 0.5, 12.8, 0x3f8a43, { pos: [0, -2.55, 0], roughness: 0.85 }),
      floorMesh,
      makeBox(6.2, 0.05, 4.4, 0xffffff, {
        pos: [0.0, -2.04, 0.25],
        roughness: 0.9,
        map: makeRugTexture(),
      }),
      // Light beige woven doormat at centered front threshold
      makeBox(1.85, 0.04, 0.9, 0xe7dcc8, { pos: [0, -2.04, 5.05], roughness: 0.95 }),
    );

    // Centered wooden entry stairs
    for (let s = 0; s < 4; s++) {
      roomGroup.add(
        makeBox(2.4, 0.22, 0.55, 0x9c6236, { pos: [0, -2.9 + s * 0.22, 6.9 - s * 0.5] }),
      );
    }

    // Black Steel Glass Pavilion Structure (columns & roof beams)
    const frameMatPos: Array<[number, number, number]> = [
      [-5.85, 0.9, -5.35],
      [5.85, 0.9, -5.35],
      [-5.85, 0.9, 5.35],
      [5.85, 0.9, 5.35],
      [-1.55, 0.9, 5.35],
      [1.55, 0.9, 5.35],
      [-5.85, 0.9, 0],
      [5.85, 0.9, 0],
    ];
    frameMatPos.forEach((p) => {
      roomGroup.add(makeBox(0.24, 6.4, 0.24, 0x0f172a, { pos: p }));
    });
    roomGroup.add(
      makeBox(11.9, 0.22, 0.24, 0x0f172a, { pos: [0, 4.1, -5.35] }),
      makeBox(11.9, 0.22, 0.24, 0x0f172a, { pos: [0, 4.1, 5.35] }),
      makeBox(0.24, 0.22, 10.9, 0x0f172a, { pos: [-5.85, 4.1, 0] }),
      makeBox(0.24, 0.22, 10.9, 0x0f172a, { pos: [5.85, 4.1, 0] }),
      makeBox(11.8, 0.16, 0.16, 0x0f172a, { pos: [0, 4.1, 0] }),
      makeBox(0.16, 0.16, 10.8, 0x0f172a, { pos: [0, 4.1, 0] }),
    );

    const glassPaneMat = new THREE.MeshPhysicalMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.045,
      roughness: 0.08,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const frontLeftGlass = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 6.1), glassPaneMat);
    frontLeftGlass.position.set(-3.7, 0.95, 5.35);
    const frontRightGlass = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 6.1), glassPaneMat);
    frontRightGlass.position.set(3.7, 0.95, 5.35);
    const leftGlass = new THREE.Mesh(new THREE.PlaneGeometry(10.6, 6.1), glassPaneMat);
    leftGlass.position.set(-5.85, 0.95, 0);
    leftGlass.rotation.y = Math.PI / 2;
    roomGroup.add(frontLeftGlass, frontRightGlass, leftGlass);

    // Hinged wood-framed glass double doors at centered entrance
    const leftDoorPivot = new THREE.Group();
    leftDoorPivot.position.set(-1.55, -0.05, 5.35);
    leftDoorPivot.rotation.y = -0.58;
    const leftDoorGlass = new THREE.Mesh(
      new THREE.BoxGeometry(1.38, 3.85, 0.08),
      new THREE.MeshPhysicalMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.16,
        roughness: 0.1,
      }),
    );
    leftDoorGlass.position.set(0.75, 0, 0);
    registerRoomInteract(leftDoorGlass, 'doors');
    leftDoorPivot.add(
      leftDoorGlass,
      makeBox(1.5, 0.12, 0.12, 0x9c6236, { pos: [0.75, 1.95, 0] }),
      makeBox(1.5, 0.12, 0.12, 0x9c6236, { pos: [0.75, -1.95, 0] }),
      makeBox(0.12, 4.0, 0.12, 0x9c6236, { pos: [0.06, 0, 0] }),
      makeBox(0.12, 4.0, 0.12, 0x9c6236, { pos: [1.44, 0, 0] }),
      makeBox(1.4, 0.08, 0.12, 0x9c6236, { pos: [0.75, 0, 0] }),
    );
    roomGroup.add(leftDoorPivot);

    const rightDoorPivot = new THREE.Group();
    rightDoorPivot.position.set(1.55, -0.05, 5.35);
    rightDoorPivot.rotation.y = 0.58;
    const rightDoorGlass = new THREE.Mesh(
      new THREE.BoxGeometry(1.38, 3.85, 0.08),
      new THREE.MeshPhysicalMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.16,
        roughness: 0.1,
      }),
    );
    rightDoorGlass.position.set(-0.75, 0, 0);
    registerRoomInteract(rightDoorGlass, 'doors');
    rightDoorPivot.add(
      rightDoorGlass,
      makeBox(1.5, 0.12, 0.12, 0x9c6236, { pos: [-0.75, 1.95, 0] }),
      makeBox(1.5, 0.12, 0.12, 0x9c6236, { pos: [-0.75, -1.95, 0] }),
      makeBox(0.12, 4.0, 0.12, 0x9c6236, { pos: [-0.06, 0, 0] }),
      makeBox(0.12, 4.0, 0.12, 0x9c6236, { pos: [-1.44, 0, 0] }),
      makeBox(1.4, 0.08, 0.12, 0x9c6236, { pos: [-0.75, 0, 0] }),
    );
    roomGroup.add(rightDoorPivot);

    // Back Dark Matte Wall + Wall Art + (X) Neon Sign
    roomGroup.add(
      makeBox(11.6, 6.1, 0.28, 0x151822, { pos: [0, 0.95, -5.2], roughness: 0.78 }),
      makeBox(0.95, 1.25, 0.06, 0xf8fafc, { pos: [-1.8, 2.5, -4.98] }),
      makeBox(0.45, 0.45, 0.08, 0x111827, { pos: [-1.8, 2.5, -4.96] }),
      makeBox(0.95, 1.25, 0.06, 0xf8fafc, { pos: [-0.65, 2.5, -4.98] }),
      makeBox(0.45, 0.45, 0.08, 0x38bdf8, { pos: [-0.65, 2.5, -4.96] }),
    );

    const xRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.28, 0.04, 8, 24),
      new THREE.MeshStandardMaterial({
        color: 0xf472b6,
        emissive: 0xf472b6,
        emissiveIntensity: 1.2,
      }),
    );
    xRing.position.set(-1.22, 1.4, -4.96);
    roomGroup.add(xRing);

    // Left Wall: High Wooden Shelf + Warm Strip Light + Left Coding Desk
    roomGroup.add(
      makeBox(1.15, 0.2, 6.8, 0x8d5832, { pos: [-5.1, 2.55, -0.9], roughness: 0.5 }),
      makeBox(0.25, 0.12, 6.6, 0xffe4b5, {
        pos: [-4.9, 2.38, -0.9],
        emissive: true,
        emissiveColor: 0xffcf87,
        emissiveIntensity: 1.25,
      }),
      // Small decor items on high left shelf
      makeBox(0.45, 0.42, 0.5, 0xfef08a, { pos: [-5.1, 2.85, -2.5] }),
      makeBox(0.42, 0.55, 0.42, 0x38bdf8, { pos: [-5.1, 2.9, -1.6] }),
      makeBox(0.48, 0.38, 0.55, 0xf472b6, { pos: [-5.1, 2.84, -0.7] }),
      makeBox(0.45, 0.48, 0.45, 0x4ade80, { pos: [-5.1, 2.88, 0.5] }),
    );

    // Left Wooden Coding Desk + Dual Monitors + Pink Mushroom Lamp
    const codingDeskTop = makeBox(1.95, 0.22, 6.6, 0x8d5832, {
      pos: [-4.55, -0.45, -0.6],
      roughness: 0.45,
    });
    registerRoomInteract(codingDeskTop, 'coding_desk');
    const codeMon1Screen = makeBox(0.12, 1.05, 1.75, 0xffffff, {
      pos: [-5.04, 0.58, -1.55],
      rot: [0, 0.14, 0],
      map: makeCodeScreenTexture('#00e5ff'),
      emissive: true,
      emissiveColor: 0x38bdf8,
      emissiveIntensity: 0.75,
    });
    const codeMon2Screen = makeBox(0.12, 1.0, 1.65, 0xffffff, {
      pos: [-5.02, 0.55, 0.4],
      rot: [0, -0.14, 0],
      map: makeCodeScreenTexture('#f472b6'),
      emissive: true,
      emissiveColor: 0xa855f7,
      emissiveIntensity: 0.7,
    });
    registerRoomInteract(codeMon1Screen, 'coding_desk');
    registerRoomInteract(codeMon2Screen, 'coding_desk');

    roomGroup.add(
      codingDeskTop,
      makeBox(1.6, 1.6, 1.0, 0x1e293b, { pos: [-4.55, -1.35, -3.2] }),
      makeBox(1.6, 1.6, 1.0, 0x1e293b, { pos: [-4.55, -1.35, 2.0] }),
      makeBox(0.1, 1.18, 1.88, 0x0f172a, { pos: [-5.05, 0.58, -1.55], rot: [0, 0.14, 0] }),
      codeMon1Screen,
      makeBox(0.1, 1.12, 1.78, 0x0f172a, { pos: [-5.03, 0.55, 0.4], rot: [0, -0.14, 0] }),
      codeMon2Screen,
      // Pink Mushroom Lamp on back-left desk
      makeBox(0.18, 0.46, 0.18, 0xf8fafc, { pos: [-4.45, -0.05, -3.15] }),
      makeBox(0.68, 0.34, 0.68, 0xff66b2, {
        pos: [-4.45, 0.28, -3.15],
        emissive: true,
        emissiveColor: 0xff4da6,
        emissiveIntensity: 1.2,
      }),
    );

    // Cute White Blocky Robot on front-left desk corner (interactive!)
    const miniRobot = new THREE.Group();
    miniRobot.position.set(-4.05, -0.04, 1.85);
    miniRobot.rotation.y = 0.65;
    const robotHead = makeBox(0.48, 0.42, 0.45, 0xf8fafc, { pos: [0, 0.45, 0] });
    registerRoomInteract(robotHead, 'robot');
    const robotBody = makeBox(0.54, 0.56, 0.44, 0xe2e8f0, { pos: [0, 0, 0] });
    registerRoomInteract(robotBody, 'robot');
    const robotEyeL = makeBox(0.1, 0.1, 0.06, 0x00e5ff, {
      pos: [-0.1, 0.47, 0.22],
      emissive: true,
      emissiveIntensity: 1.6,
    });
    const robotEyeR = makeBox(0.1, 0.1, 0.06, 0x00e5ff, {
      pos: [0.1, 0.47, 0.22],
      emissive: true,
      emissiveIntensity: 1.6,
    });
    miniRobot.add(robotBody, robotHead, robotEyeL, robotEyeR);
    roomGroup.add(miniRobot);

    // Back-Left Turntable Nightstand (interactive!)
    const turntableBase = makeBox(1.15, 0.95, 1.0, 0x8d5832, { pos: [-2.15, -1.62, -4.15] });
    const turntableDeck = makeBox(0.8, 0.12, 0.68, 0xf8fafc, { pos: [-2.15, -1.08, -4.15] });
    registerRoomInteract(turntableDeck, 'turntable');
    const vinylDisc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.26, 0.26, 0.03, 18),
      new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.3 }),
    );
    vinylDisc.position.set(-2.22, -1.0, -4.15);
    registerRoomInteract(vinylDisc, 'turntable');
    const vinylLabel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.09, 0.09, 0.035, 14),
      new THREE.MeshStandardMaterial({
        color: 0xf472b6,
        emissive: 0xf472b6,
        emissiveIntensity: 0.7,
      }),
    );
    vinylDisc.add(vinylLabel);
    roomGroup.add(turntableBase, turntableDeck, vinylDisc);

    // Back-Center Cozy Dark-Blue Bed / Daybed + Glowing Terrarium Above
    roomGroup.add(
      makeBox(2.8, 0.55, 1.7, 0x1e293b, { pos: [0.65, -1.8, -3.85] }),
      makeBox(2.65, 0.28, 1.55, 0x263859, { pos: [0.65, -1.4, -3.85], roughness: 0.85 }),
      makeBox(0.7, 0.22, 1.1, 0x475569, { pos: [-0.25, -1.2, -3.85] }),
      // Console behind bed + glowing terrarium
      makeBox(2.2, 0.2, 0.95, 0x8d5832, { pos: [0.75, -0.55, -4.65] }),
    );
    const terrariumGlass = makeBox(1.55, 1.05, 0.85, 0x1e293b, { pos: [0.75, 0.08, -4.65] });
    registerRoomInteract(terrariumGlass, 'terrarium');
    const firefly1 = makeBox(0.16, 0.16, 0.16, 0xfacc15, {
      pos: [0.45, 0.2, -4.55],
      emissive: true,
      emissiveIntensity: 1.8,
    });
    const firefly2 = makeBox(0.14, 0.14, 0.14, 0xfacc15, {
      pos: [1.05, 0.05, -4.6],
      emissive: true,
      emissiveIntensity: 1.8,
    });
    roomGroup.add(
      terrariumGlass,
      makeBox(1.3, 0.45, 0.65, 0x22c55e, {
        pos: [0.75, -0.15, -4.65],
        emissive: true,
        emissiveColor: 0x16a34a,
        emissiveIntensity: 0.55,
      }),
      firefly1,
      firefly2,
      // Small cyan tablet beside terrarium
      makeBox(0.45, 0.34, 0.22, 0x38bdf8, {
        pos: [1.75, -0.28, -4.45],
        rot: [0, -0.35, 0],
        emissive: true,
        emissiveIntensity: 0.9,
      }),
    );

    // Back-Right Tall Warm Wooden Bookshelf + Hanging Green Vines
    roomGroup.add(
      makeBox(3.0, 5.4, 0.95, 0xffffff, {
        pos: [3.9, 0.65, -4.55],
        map: makeBookshelfTexture(),
      }),
      makeBox(0.32, 6.1, 10.6, 0xffffff, { pos: [5.68, 0.95, 0], map: makeWoodTileTexture() }),
    );
    for (let v = 0; v < 9; v++) {
      roomGroup.add(
        makeBox(0.35, 0.18, 0.35, 0x22c55e, {
          pos: [2.65 + (v % 2) * 0.25, 3.4 - v * 0.42, -4.05],
          rot: [0.1, 0.3, 0.2],
        }),
      );
    }

    // Hanging Black Dome Pendant Lamp (Back-Right)
    const pendantDome = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.65, 0.45, 16),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5, metalness: 0.2 }),
    );
    pendantDome.position.set(2.8, 2.15, -2.05);
    registerRoomInteract(pendantDome, 'pendant_lamp');
    const pendantBulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 12, 12),
      new THREE.MeshStandardMaterial({
        color: 0xffd27d,
        emissive: 0xffaa40,
        emissiveIntensity: 2.8,
      }),
    );
    pendantBulb.position.set(2.8, 1.92, -2.05);
    const pendantLight = new THREE.PointLight(0xffb86c, 26, 14, 1.4);
    pendantLight.position.set(2.8, 1.75, -2.05);
    roomGroup.add(
      makeBox(0.06, 1.8, 0.06, 0x0f172a, { pos: [2.8, 3.2, -2.05] }),
      pendantDome,
      pendantBulb,
      pendantLight,
    );

    // Center Maker Workbench Table + Green Cutting Mat + Stool + Incandescent Lamps
    const workbenchTop = makeBox(3.8, 0.22, 2.1, 0x8d5832, {
      pos: [0.0, -0.55, -0.35],
      roughness: 0.45,
    });
    registerRoomInteract(workbenchTop, 'workbench_lamp');
    roomGroup.add(
      workbenchTop,
      makeBox(0.9, 1.48, 1.8, 0x1e293b, { pos: [-1.25, -1.35, -0.35] }),
      makeBox(0.9, 1.48, 1.8, 0x1e293b, { pos: [1.25, -1.35, -0.35] }),
      makeBox(2.2, 0.04, 1.45, 0xffffff, {
        pos: [0.0, -0.42, -0.35],
        map: makeCuttingMatTexture(),
      }),
      makeBox(0.55, 0.28, 0.48, 0xf97316, { pos: [0.05, -0.26, -0.35] }),
      makeBox(0.2, 0.1, 0.2, 0x38bdf8, {
        pos: [0.55, -0.35, -0.45],
        emissive: true,
        emissiveIntensity: 1.1,
      }),
    );

    // Articulated Black Lamp + Warm Incandescent Bulb on Center Workbench
    const lampShade = makeBox(0.36, 0.22, 0.36, 0x0f172a, {
      pos: [0.9, 0.55, -0.75],
      rot: [0.35, 0, -0.2],
    });
    registerRoomInteract(lampShade, 'workbench_lamp');
    roomGroup.add(
      makeBox(0.38, 0.08, 0.38, 0x0f172a, { pos: [1.15, -0.4, -0.95] }),
      makeBox(0.08, 1.0, 0.08, 0x1e293b, { pos: [1.05, 0.1, -0.85], rot: [0.22, 0, 0.18] }),
      lampShade,
    );

    const lampBulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 14, 14),
      new THREE.MeshStandardMaterial({
        color: 0xffd27d,
        emissive: 0xffa940,
        emissiveIntensity: 3.2,
        roughness: 0.2,
      }),
    );
    lampBulb.position.set(0.85, 0.42, -0.7);
    registerRoomInteract(lampBulb, 'workbench_lamp');
    const lampHalo = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 14, 14),
      new THREE.MeshBasicMaterial({
        color: 0xffb347,
        transparent: true,
        opacity: 0.26,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    lampHalo.position.copy(lampBulb.position);
    const workbenchBulbLight = new THREE.PointLight(0xffaa44, 34, 15, 1.35);
    workbenchBulbLight.position.set(0.85, 0.35, -0.68);
    roomGroup.add(lampBulb, lampHalo, workbenchBulbLight);

    // Small Cozy Edison Incandescent Lamp on the Table Corner
    roomGroup.add(
      makeBox(0.34, 0.08, 0.34, 0x5c361c, { pos: [-1.35, -0.4, 0.25] }),
      makeBox(0.22, 0.06, 0.22, 0xd97706, {
        pos: [-1.35, -0.33, 0.25],
        metalness: 0.6,
        roughness: 0.3,
      }),
    );
    const edisonBulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 14, 14),
      new THREE.MeshStandardMaterial({
        color: 0xffe0a3,
        emissive: 0xff9f2e,
        emissiveIntensity: 3.4,
        roughness: 0.15,
      }),
    );
    edisonBulb.position.set(-1.35, -0.15, 0.25);
    registerRoomInteract(edisonBulb, 'workbench_lamp');
    const edisonHalo = new THREE.Mesh(
      new THREE.SphereGeometry(0.36, 14, 14),
      new THREE.MeshBasicMaterial({
        color: 0xffaa33,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    edisonHalo.position.copy(edisonBulb.position);
    const tableIncandescentLight = new THREE.PointLight(0xff9e3d, 28, 13, 1.35);
    tableIncandescentLight.position.set(-1.35, 0.02, 0.25);
    roomGroup.add(edisonBulb, edisonHalo, tableIncandescentLight);

    // Round Wooden Stool in front of Center Workbench (interactive: sit!)
    const stoolSeat = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 0.45, 0.14, 18),
      new THREE.MeshStandardMaterial({ color: 0x9c6236, roughness: 0.5 }),
    );
    stoolSeat.position.set(-0.75, -1.16, 1.25);
    registerRoomInteract(stoolSeat, 'stool');
    roomGroup.add(
      stoolSeat,
      makeBox(0.12, 0.85, 0.12, 0x5c361c, { pos: [-0.95, -1.62, 1.08] }),
      makeBox(0.12, 0.85, 0.12, 0x5c361c, { pos: [-0.55, -1.62, 1.08] }),
      makeBox(0.12, 0.85, 0.12, 0x5c361c, { pos: [-0.75, -1.62, 1.48] }),
    );

    // Right Side: Cozy Tan Leather Armchair (interactive: sit!)
    const armchairGroup = new THREE.Group();
    armchairGroup.position.set(3.6, -1.65, 1.85);
    armchairGroup.rotation.y = -0.78;
    const armchairSeat = makeBox(1.45, 0.45, 1.35, 0xc2814b, { pos: [0, -0.18, 0], roughness: 0.75 });
    registerRoomInteract(armchairSeat, 'armchair');
    const armchairBack = makeBox(1.5, 1.15, 0.35, 0xb06f3b, { pos: [0, 0.55, -0.55], roughness: 0.75 });
    registerRoomInteract(armchairBack, 'armchair');
    armchairGroup.add(
      armchairSeat,
      armchairBack,
      makeBox(0.28, 0.72, 1.35, 0xb06f3b, { pos: [-0.72, 0.18, 0], roughness: 0.75 }),
      makeBox(0.28, 0.72, 1.35, 0xb06f3b, { pos: [0.72, 0.18, 0], roughness: 0.75 }),
      makeBox(0.55, 0.48, 0.24, 0x2f855a, { pos: [0.15, 0.28, -0.28], rot: [-0.2, 0.15, 0.1] }),
    );
    roomGroup.add(armchairGroup);

    // Right Side: Tall Standing Floor Lamp with Warm Cream Shade (interactive!)
    const floorLampShade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.52, 0.78, 18),
      new THREE.MeshStandardMaterial({
        color: 0xfef3c7,
        emissive: 0xffcc80,
        emissiveIntensity: 1.5,
        roughness: 0.6,
      }),
    );
    floorLampShade.position.set(4.75, 0.75, 3.25);
    registerRoomInteract(floorLampShade, 'floor_lamp');
    const floorLampLight = new THREE.PointLight(0xffcb80, 32, 15, 1.35);
    floorLampLight.position.set(4.75, 0.55, 3.25);
    roomGroup.add(
      makeBox(0.48, 0.08, 0.48, 0x1e293b, { pos: [4.75, -2.02, 3.25] }),
      makeBox(0.1, 2.55, 0.1, 0x1e293b, { pos: [4.75, -0.75, 3.25] }),
      floorLampShade,
      floorLampLight,
    );

    // Articulated Interactive Roblox Character (stands, walks, sits, types!)
    const avatar = new THREE.Group();
    avatar.position.set(1.25, -2.07, 2.55);
    avatar.rotation.y = -2.6;

    const avatarBody = new THREE.Group();
    avatar.add(avatarBody);

    const faceCanvas = document.createElement('canvas');
    faceCanvas.width = 128;
    faceCanvas.height = 128;
    const fctx = faceCanvas.getContext('2d');
    if (fctx) {
      fctx.fillStyle = '#f5cd30';
      fctx.fillRect(0, 0, 128, 128);
      fctx.fillStyle = '#111827';
      fctx.beginPath();
      fctx.arc(44, 52, 8, 0, Math.PI * 2);
      fctx.fill();
      fctx.beginPath();
      fctx.arc(84, 52, 8, 0, Math.PI * 2);
      fctx.fill();
      fctx.lineWidth = 6;
      fctx.lineCap = 'round';
      fctx.beginPath();
      fctx.arc(64, 68, 22, 0.2 * Math.PI, 0.8 * Math.PI);
      fctx.stroke();
    }
    const faceTex = trackTex(new THREE.CanvasTexture(faceCanvas));

    // Head & Torso
    avatarBody.add(
      makeBox(0.84, 0.84, 0.84, 0xf5cd30, { pos: [0, 2.48, 0], map: faceTex }),
      makeBox(1.0, 1.05, 0.54, 0x0d69ac, { pos: [0, 1.52, 0] }),
    );

    // Articulated Arms (pivot at shoulders y = 1.98)
    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(-0.72, 1.98, 0);
    leftArmPivot.add(makeBox(0.38, 0.96, 0.38, 0xf5cd30, { pos: [0, -0.45, 0] }));
    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(0.72, 1.98, 0);
    rightArmPivot.add(makeBox(0.38, 0.96, 0.38, 0xf5cd30, { pos: [0, -0.45, 0] }));
    avatarBody.add(leftArmPivot, rightArmPivot);

    // Articulated Legs (pivot at hips y = 0.98)
    const leftLegPivot = new THREE.Group();
    leftLegPivot.position.set(-0.26, 0.98, 0);
    leftLegPivot.add(makeBox(0.44, 0.96, 0.44, 0x4b974b, { pos: [0, -0.48, 0] }));
    const rightLegPivot = new THREE.Group();
    rightLegPivot.position.set(0.26, 0.98, 0);
    rightLegPivot.add(makeBox(0.44, 0.96, 0.44, 0x4b974b, { pos: [0, -0.48, 0] }));
    avatarBody.add(leftLegPivot, rightLegPivot);
    roomGroup.add(avatar);

    // Floor click destination marker ring
    const walkMarker = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.48, 24),
      new THREE.MeshBasicMaterial({
        color: 0xffcf70,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
      }),
    );
    walkMarker.rotation.x = -Math.PI / 2;
    walkMarker.position.set(1.25, -2.01, 2.55);
    roomGroup.add(walkMarker);

    // Outer Garden Foliage, Colorful Flower Beds & Pink/Purple Mushrooms
    const gardenSpots: Array<{ pos: [number, number, number]; flower?: number; mushroom?: number }> = [
      { pos: [-3.4, -2.02, 5.95], flower: 0xef4444 },
      { pos: [-2.2, -2.02, 6.05], flower: 0xf472b6 },
      { pos: [2.2, -2.02, 6.05], flower: 0xfacc15 },
      { pos: [3.4, -2.02, 5.95], flower: 0x38bdf8 },
      { pos: [-5.8, -2.0, 5.4], mushroom: 0xf472b6 },
      { pos: [5.8, -2.0, 5.4], mushroom: 0xa855f7 },
      { pos: [-6.4, -2.0, -3.5], mushroom: 0xf472b6 },
      { pos: [-6.4, -2.0, 1.0], flower: 0xfef08a },
      { pos: [6.4, -2.0, -2.8], mushroom: 0xf472b6 },
      { pos: [6.4, -2.0, 1.5], flower: 0xf43f5e },
    ];
    gardenSpots.forEach((spot) => {
      const [gx, gy, gz] = spot.pos;
      roomGroup.add(makeBox(1.15, 0.72, 1.15, 0x22c55e, { pos: [gx, gy, gz] }));
      if (spot.mushroom) {
        roomGroup.add(
          makeBox(0.24, 0.48, 0.24, 0xf8fafc, { pos: [gx, gy + 0.45, gz] }),
          makeBox(0.85, 0.28, 0.85, spot.mushroom, {
            pos: [gx, gy + 0.78, gz],
            emissive: true,
            emissiveColor: spot.mushroom,
            emissiveIntensity: 0.45,
          }),
        );
      } else if (spot.flower) {
        roomGroup.add(
          makeBox(0.26, 0.26, 0.26, spot.flower, {
            pos: [gx - 0.22, gy + 0.48, gz + 0.15],
            emissive: true,
            emissiveIntensity: 0.55,
          }),
          makeBox(0.22, 0.34, 0.22, 0xf97316, {
            pos: [gx + 0.24, gy + 0.56, gz - 0.15],
            emissive: true,
            emissiveIntensity: 0.55,
          }),
        );
      }
    });

    scene.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(9.6, 36, 24),
        new THREE.MeshPhysicalMaterial({
          color: 0x8be9fd,
          transparent: true,
          opacity: 0.065,
          roughness: 0.08,
          metalness: 0.1,
          side: THREE.FrontSide,
          depthWrite: false,
        }),
      ),
    );
    scene.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(9.65, 20, 14),
        new THREE.MeshBasicMaterial({
          color: 0x00e5ff,
          wireframe: true,
          transparent: true,
          opacity: 0.07,
        }),
      ),
    );

    // Outer ambient Knowledge Globe lattice
    const globeGroup = new THREE.Group();
    scene.add(globeGroup);

    const meshNodeCount = deviceInfo.isLight ? 120 : 280;
    const palette = [0x00e5ff, 0x3b82f6, 0x8b5cf6, 0xf472b6];
    const meshPoints: THREE.Vector3[] = [];
    const nodeColors: number[] = [];
    const goldenRatio = (1 + Math.sqrt(5)) / 2;
    for (let i = 0; i < meshNodeCount; i++) {
      const theta = (2 * Math.PI * i) / goldenRatio;
      const phi = Math.acos(1 - (2 * (i + 0.5)) / meshNodeCount);
      const r = 22 + Math.sin(i * 1.7) * 0.8;
      meshPoints.push(
        new THREE.Vector3(
          r * Math.sin(phi) * Math.cos(theta),
          r * Math.cos(phi),
          r * Math.sin(phi) * Math.sin(theta),
        ),
      );
      const col = new THREE.Color(palette[i % palette.length]);
      nodeColors.push(col.r, col.g, col.b);
    }
    const pointsGeo = new THREE.BufferGeometry().setFromPoints(meshPoints);
    pointsGeo.setAttribute('color', new THREE.Float32BufferAttribute(nodeColors, 3));
    globeGroup.add(
      new THREE.Points(
        pointsGeo,
        new THREE.PointsMaterial({
          size: 0.55,
          vertexColors: true,
          transparent: true,
          opacity: 0.45,
          blending: THREE.AdditiveBlending,
        }),
      ),
    );

    const lineVerts: number[] = [];
    const lineCols: number[] = [];
    for (let i = 0; i < meshNodeCount; i++) {
      for (let j = i + 1; j < meshNodeCount; j++) {
        if (meshPoints[i].distanceTo(meshPoints[j]) < 5.0) {
          lineVerts.push(
            meshPoints[i].x,
            meshPoints[i].y,
            meshPoints[i].z,
            meshPoints[j].x,
            meshPoints[j].y,
            meshPoints[j].z,
          );
          const c1 = new THREE.Color(palette[i % palette.length]);
          const c2 = new THREE.Color(palette[j % palette.length]);
          lineCols.push(c1.r, c1.g, c1.b, c2.r, c2.g, c2.b);
        }
      }
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(lineVerts, 3));
    lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(lineCols, 3));
    globeGroup.add(
      new THREE.LineSegments(
        lineGeo,
        new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.13,
          blending: THREE.AdditiveBlending,
        }),
      ),
    );

    const dynamicGroup = new THREE.Group();
    globeGroup.add(dynamicGroup);

    const orbitRing = new THREE.Mesh(
      new THREE.RingGeometry(27.5, 27.75, 72),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.18,
      }),
    );
    orbitRing.rotation.x = Math.PI / 2.4;
    orbitRing.rotation.y = 0.25;
    scene.add(orbitRing);

    const starCount = deviceInfo.isLight ? 200 : 500;
    const starVerts: number[] = [];
    for (let i = 0; i < starCount; i++) {
      starVerts.push(
        (Math.random() - 0.5) * 260,
        (Math.random() - 0.5) * 260,
        (Math.random() - 0.5) * 260,
      );
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starVerts, 3));
    scene.add(
      new THREE.Points(
        starGeo,
        new THREE.PointsMaterial({
          color: 0x94a3b8,
          size: 0.45,
          transparent: true,
          opacity: 0.5,
        }),
      ),
    );

    // Camera transition state
    interface CamAnimState {
      startPos: THREE.Vector3;
      endPos: THREE.Vector3;
      startTarget: THREE.Vector3;
      endTarget: THREE.Vector3;
      t: number;
    }
    let camAnim: CamAnimState | null = null;

    // Interactive Room & Character State
    let workbenchLampsOn = true;
    let floorLampOn = true;
    let pendantLampOn = true;
    let turntableSpinning = true;
    let doorsOpen = true;
    let firefliesExcitedUntil = 0;
    let robotSpinUntil = 0;
    let avatarPosture: 'stand' | 'sit_armchair' | 'sit_stool' | 'typing' = 'stand';
    let targetYaw = avatar.rotation.y;
    let avatarTarget: THREE.Vector3 | null = null;
    let pendingArrivalAction: (() => void) | null = null;
    let walkMarkerAlpha = 0;
    const keysPressed = new Set<string>();

    const walkCharacterTo = (x: number, z: number, onArrive?: () => void) => {
      avatarPosture = 'stand';
      const clampedX = Math.max(-4.2, Math.min(4.2, x));
      const clampedZ = Math.max(-3.3, Math.min(4.3, z));
      avatarTarget = new THREE.Vector3(clampedX, -2.07, clampedZ);
      pendingArrivalAction = onArrive ?? null;
      walkMarker.position.set(clampedX, -2.01, clampedZ);
      walkMarkerAlpha = 0.85;
    };

    const triggerRoomAction = (action: string) => {
      switch (action) {
        case 'workbench_lamp': {
          workbenchLampsOn = !workbenchLampsOn;
          workbenchBulbLight.intensity = workbenchLampsOn ? 34 : 0;
          tableIncandescentLight.intensity = workbenchLampsOn ? 28 : 0;
          (lampBulb.material as THREE.MeshStandardMaterial).emissiveIntensity = workbenchLampsOn ? 3.2 : 0.1;
          (edisonBulb.material as THREE.MeshStandardMaterial).emissiveIntensity = workbenchLampsOn ? 3.4 : 0.1;
          lampHalo.visible = workbenchLampsOn;
          edisonHalo.visible = workbenchLampsOn;
          setRoomStatus(workbenchLampsOn ? 'Table lamps: ON' : 'Table lamps: OFF');
          break;
        }
        case 'floor_lamp': {
          floorLampOn = !floorLampOn;
          floorLampLight.intensity = floorLampOn ? 32 : 0;
          (floorLampShade.material as THREE.MeshStandardMaterial).emissiveIntensity = floorLampOn ? 1.5 : 0.08;
          setRoomStatus(floorLampOn ? 'Floor lamp: ON' : 'Floor lamp: OFF');
          break;
        }
        case 'pendant_lamp': {
          pendantLampOn = !pendantLampOn;
          pendantLight.intensity = pendantLampOn ? 26 : 0;
          (pendantBulb.material as THREE.MeshStandardMaterial).emissiveIntensity = pendantLampOn ? 2.8 : 0.1;
          setRoomStatus(pendantLampOn ? 'Pendant lamp: ON' : 'Pendant lamp: OFF');
          break;
        }
        case 'armchair': {
          if (avatarPosture === 'sit_armchair') {
            avatarPosture = 'stand';
            avatar.position.set(2.55, -2.07, 1.85);
            setRoomStatus('Standing up');
          } else {
            walkCharacterTo(2.75, 1.9, () => {
              avatarPosture = 'sit_armchair';
              avatar.position.set(3.45, -2.07, 1.85);
              targetYaw = -0.78;
              setRoomStatus('Relaxing in armchair');
            });
            setRoomStatus('Walking to armchair…');
          }
          break;
        }
        case 'stool': {
          if (avatarPosture === 'sit_stool') {
            avatarPosture = 'stand';
            avatar.position.set(-0.75, -2.07, 2.05);
            setRoomStatus('Standing up');
          } else {
            walkCharacterTo(-0.75, 1.45, () => {
              avatarPosture = 'sit_stool';
              avatar.position.set(-0.75, -2.07, 1.25);
              targetYaw = Math.PI;
              setRoomStatus('Working at workbench');
            });
            setRoomStatus('Walking to workbench…');
          }
          break;
        }
        case 'coding_desk': {
          walkCharacterTo(-3.05, -0.5, () => {
            avatarPosture = 'typing';
            targetYaw = -Math.PI / 2;
            setRoomStatus('Coding at desk');
          });
          setRoomStatus('Walking to coding desk…');
          break;
        }
        case 'turntable': {
          walkCharacterTo(-2.15, -2.95, () => {
            turntableSpinning = !turntableSpinning;
            targetYaw = Math.PI;
            setRoomStatus(turntableSpinning ? 'Turntable spinning' : 'Turntable paused');
          });
          setRoomStatus('Checking turntable…');
          break;
        }
        case 'terrarium': {
          walkCharacterTo(0.75, -2.55, () => {
            firefliesExcitedUntil = clock.getElapsedTime() + 6;
            targetYaw = Math.PI;
            setRoomStatus('Fireflies glowing!');
          });
          setRoomStatus('Visiting terrarium…');
          break;
        }
        case 'doors': {
          doorsOpen = !doorsOpen;
          setRoomStatus(doorsOpen ? 'Doors opened' : 'Doors closed');
          break;
        }
        case 'robot': {
          walkCharacterTo(-2.85, 1.75, () => {
            robotSpinUntil = clock.getElapsedTime() + 2.5;
            targetYaw = -Math.PI / 2;
            setRoomStatus('Greeting AI bot');
          });
          setRoomStatus('Walking to AI bot…');
          break;
        }
      }
    };

    const interactiveMeshes: THREE.Mesh[] = [];
    const nodeMeshesById = new Map<string, THREE.Mesh>();
    const calloutItems: Array<{
      nodeId: string;
      orb: THREE.Mesh;
      el: HTMLButtonElement;
      lineEl: SVGLineElement;
      offset: number;
    }> = [];

    const disposeDynamicObj = (root: THREE.Object3D) => {
      root.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh ||
          obj instanceof THREE.Points ||
          obj instanceof THREE.Line ||
          obj instanceof THREE.LineSegments
        ) {
          obj.geometry?.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material?.dispose();
          }
        }
      });
    };

    const clearDynamic = () => {
      while (dynamicGroup.children.length > 0) {
        const child = dynamicGroup.children[0];
        dynamicGroup.remove(child);
        disposeDynamicObj(child);
      }
      interactiveMeshes.length = 0;
      nodeMeshesById.clear();
      calloutItems.forEach((c) => {
        c.el.remove();
        c.lineEl.remove();
      });
      calloutItems.length = 0;
      while (calloutSvg.firstChild) {
        calloutSvg.removeChild(calloutSvg.firstChild);
      }
    };

    const focusNode = (nodeId: string) => {
      const orb = nodeMeshesById.get(nodeId);
      if (!orb) return;
      const worldPos = new THREE.Vector3();
      orb.getWorldPosition(worldPos);
      const dir =
        worldPos.lengthSq() > 0.01
          ? worldPos.clone().normalize()
          : new THREE.Vector3(0, 0.25, 1).normalize();
      camAnim = {
        startPos: camera.position.clone(),
        endPos: worldPos.clone().addScaledVector(dir, 22).add(new THREE.Vector3(0, 4, 0)),
        startTarget: controls.target.clone(),
        endTarget: worldPos.clone().multiplyScalar(0.35),
        t: 0,
      };
    };

    const setCameraMode = (nextMode: GlobeMode) => {
      const p = CAMERA_PRESETS[nextMode];
      camAnim = {
        startPos: camera.position.clone(),
        endPos: new THREE.Vector3(...p.pos),
        startTarget: controls.target.clone(),
        endTarget: new THREE.Vector3(...p.target),
        t: 0,
      };
      calloutsLayer.style.opacity = nextMode === 'room' ? '0.45' : '1';
    };

    sceneRefs.current = {
      globeGroup,
      dynamicGroup,
      interactiveMeshes,
      nodeMeshesById,
      calloutItems,
      focusNode,
      setCameraMode,
      triggerRoomAction,
      clearDynamic,
      disposeDynamicObj,
    };

    // Hit-testing: Graph nodes first (recursive=false), then room furniture, then room floor
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = { x: 0, y: 0 };

    const handlePointerDown = (e: PointerEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
      renderer.domElement.style.cursor = 'grabbing';
    };

    const handlePointerUp = (e: PointerEvent) => {
      renderer.domElement.style.cursor = 'grab';
      if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const graphHits = raycaster.intersectObjects(interactiveMeshes, false);
      if (graphHits.length > 0) {
        const hitOrb = graphHits[0].object as THREE.Mesh;
        const nodeId = hitOrb.userData.nodeId as string | undefined;
        if (nodeId) {
          setSelectedNodeId(nodeId);
          focusNode(nodeId);
          return;
        }
      }

      const roomHits = raycaster.intersectObjects(roomInteractiveMeshes, false);
      if (roomHits.length > 0) {
        const action = roomHits[0].object.userData.roomAction as string | undefined;
        if (action) {
          triggerRoomAction(action);
          return;
        }
      }

      const floorHits = raycaster.intersectObject(floorMesh, false);
      if (floorHits.length > 0) {
        const pt = floorHits[0].point;
        walkCharacterTo(pt.x, pt.z);
        setRoomStatus('Walking…');
      }
    };

    // Keyboard movement (WASD / Arrow keys + E to interact with nearest station)
    const stations: Array<{ action: string; x: number; z: number }> = [
      { action: 'armchair', x: 3.4, z: 1.85 },
      { action: 'stool', x: -0.75, z: 1.25 },
      { action: 'workbench_lamp', x: 0.2, z: -0.35 },
      { action: 'coding_desk', x: -4.0, z: -0.6 },
      { action: 'turntable', x: -2.15, z: -3.5 },
      { action: 'terrarium', x: 0.75, z: -3.5 },
      { action: 'floor_lamp', x: 4.7, z: 3.2 },
      { action: 'doors', x: 0, z: 5.0 },
      { action: 'robot', x: -3.8, z: 1.85 },
    ];

    const handleRoomKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        keysPressed.add(k);
        avatarTarget = null;
        pendingArrivalAction = null;
        if (avatarPosture !== 'stand') {
          avatarPosture = 'stand';
          setRoomStatus('Walking…');
        }
      } else if (k === 'e') {
        let bestAction: string | null = null;
        let bestDist = 3.2;
        for (const st of stations) {
          const d = Math.hypot(avatar.position.x - st.x, avatar.position.z - st.z);
          if (d < bestDist) {
            bestDist = d;
            bestAction = st.action;
          }
        }
        if (bestAction) {
          triggerRoomAction(bestAction);
        }
      }
    };

    const handleRoomKeyUp = (e: KeyboardEvent) => {
      keysPressed.delete(e.key.toLowerCase());
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('keydown', handleRoomKeyDown);
    window.addEventListener('keyup', handleRoomKeyUp);

    const updateSize = () => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };

    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(container);
    window.addEventListener('resize', updateSize);

    const clock = new THREE.Clock();
    const targetScaleVec = new THREE.Vector3();
    let animId = 0;

    const updateCallouts = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;

      calloutItems.forEach((c) => {
        const worldPos = new THREE.Vector3();
        c.orb.getWorldPosition(worldPos);
        const proj = worldPos.clone().project(camera);
        if (proj.z > 1) {
          c.el.style.display = 'none';
          c.lineEl.style.display = 'none';
          return;
        }
        c.el.style.display = 'flex';
        c.lineEl.style.display = 'block';

        const sx = (proj.x * 0.5 + 0.5) * w;
        const sy = (-proj.y * 0.5 + 0.5) * h;
        const side = sx >= w / 2 ? 1 : -1;
        const lx = Math.max(96, Math.min(w - 96, sx + side * 72));
        const ly = Math.max(76, Math.min(h - 68, sy + (c.offset % 2 === 0 ? -16 : 16)));

        c.el.style.left = `${lx}px`;
        c.el.style.top = `${ly}px`;
        c.lineEl.setAttribute('x1', String(sx));
        c.lineEl.setAttribute('y1', String(sy));
        c.lineEl.setAttribute('x2', String(lx));
        c.lineEl.setAttribute('y2', String(ly));
      });
    };

    const animate = () => {
      if (document.hidden) {
        animId = 0;
        return;
      }
      animId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.getElapsedTime();

      // Character movement (WASD/Arrows or click-to-walk)
      let moveX = 0;
      let moveZ = 0;
      if (keysPressed.has('w') || keysPressed.has('arrowup')) moveZ -= 1;
      if (keysPressed.has('s') || keysPressed.has('arrowdown')) moveZ += 1;
      if (keysPressed.has('a') || keysPressed.has('arrowleft')) moveX -= 1;
      if (keysPressed.has('d') || keysPressed.has('arrowright')) moveX += 1;

      let isWalking = false;
      if (moveX !== 0 || moveZ !== 0) {
        const len = Math.hypot(moveX, moveZ);
        const speed = 4.2 * dt;
        avatar.position.x = Math.max(-4.2, Math.min(4.2, avatar.position.x + (moveX / len) * speed));
        avatar.position.z = Math.max(-3.3, Math.min(4.3, avatar.position.z + (moveZ / len) * speed));
        targetYaw = Math.atan2(moveX, moveZ);
        isWalking = true;
      } else if (avatarTarget) {
        const dx = avatarTarget.x - avatar.position.x;
        const dz = avatarTarget.z - avatar.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.14) {
          const step = Math.min(dist, 4.2 * dt);
          avatar.position.x += (dx / dist) * step;
          avatar.position.z += (dz / dist) * step;
          targetYaw = Math.atan2(dx, dz);
          isWalking = true;
        } else {
          avatar.position.x = avatarTarget.x;
          avatar.position.z = avatarTarget.z;
          avatarTarget = null;
          if (pendingArrivalAction) {
            const cb = pendingArrivalAction;
            pendingArrivalAction = null;
            cb();
          }
        }
      }

      // Smooth character yaw rotation
      const angleDiff = Math.atan2(
        Math.sin(targetYaw - avatar.rotation.y),
        Math.cos(targetYaw - avatar.rotation.y),
      );
      avatar.rotation.y += angleDiff * Math.min(1, dt * 10);

      // Character posture & limb animation
      if (isWalking) {
        const stride = Math.sin(t * 11) * 0.65;
        leftLegPivot.rotation.x = stride;
        rightLegPivot.rotation.x = -stride;
        leftArmPivot.rotation.x = -stride * 0.75;
        rightArmPivot.rotation.x = stride * 0.75;
        avatarBody.position.y = Math.abs(Math.sin(t * 11)) * 0.08;
      } else if (avatarPosture === 'sit_armchair' || avatarPosture === 'sit_stool') {
        leftLegPivot.rotation.x = -Math.PI / 2;
        rightLegPivot.rotation.x = -Math.PI / 2;
        leftArmPivot.rotation.x = avatarPosture === 'sit_stool' ? -0.65 + Math.sin(t * 7) * 0.1 : -0.35;
        rightArmPivot.rotation.x = avatarPosture === 'sit_stool' ? -0.65 + Math.cos(t * 7) * 0.1 : -0.35;
        avatarBody.position.y = avatarPosture === 'sit_armchair' ? -0.46 : -0.38;
      } else if (avatarPosture === 'typing') {
        leftLegPivot.rotation.x = 0;
        rightLegPivot.rotation.x = 0;
        leftArmPivot.rotation.x = -0.95 + Math.sin(t * 12) * 0.14;
        rightArmPivot.rotation.x = -0.95 + Math.cos(t * 12) * 0.14;
        avatarBody.position.y = 0;
      } else {
        leftLegPivot.rotation.x *= 0.82;
        rightLegPivot.rotation.x *= 0.82;
        leftArmPivot.rotation.x *= 0.82;
        rightArmPivot.rotation.x *= 0.82;
        avatarBody.position.y = 0;
      }

      // Smooth double doors open/close
      const targetLeftDoor = doorsOpen ? -0.58 : 0;
      const targetRightDoor = doorsOpen ? 0.58 : 0;
      leftDoorPivot.rotation.y += (targetLeftDoor - leftDoorPivot.rotation.y) * Math.min(1, dt * 7);
      rightDoorPivot.rotation.y += (targetRightDoor - rightDoorPivot.rotation.y) * Math.min(1, dt * 7);

      // Walk destination ring fade
      if (walkMarkerAlpha > 0) {
        walkMarkerAlpha = Math.max(0, walkMarkerAlpha - dt * 1.4);
        (walkMarker.material as THREE.MeshBasicMaterial).opacity = walkMarkerAlpha;
      }

      // Ambient room & globe animations (skipped on light devices)
      if (!isLightRef.current) {
        if (modeRef.current === 'mindmap' || modeRef.current === 'connect') {
          globeGroup.rotation.y += dt * 0.04;
        }
        orbitRing.rotation.z -= dt * 0.07;

        if (turntableSpinning) {
          vinylDisc.rotation.y += dt * 2.2;
        }

        const fireflySpeed = t < firefliesExcitedUntil ? 7.5 : 2.2;
        firefly1.position.y = 0.2 + Math.sin(t * fireflySpeed) * 0.14;
        firefly2.position.y = 0.08 + Math.cos(t * fireflySpeed * 1.2) * 0.14;

        if (t < robotSpinUntil) {
          miniRobot.rotation.y += dt * 6.5;
          miniRobot.position.y = -0.04 + Math.abs(Math.sin(t * 8)) * 0.18;
        } else {
          miniRobot.position.y = -0.04 + Math.sin(t * 2.5) * 0.07;
          miniRobot.rotation.y = 0.65 + Math.sin(t * 1.1) * 0.18;
        }
      }

      interactiveMeshes.forEach((m) => {
        const nodeId = m.userData.nodeId as string | undefined;
        const isSelected = Boolean(nodeId && nodeId === selectedIdRef.current);
        const targetScale = isSelected
          ? isLightRef.current
            ? 1.45
            : 1.5 + Math.sin(t * 4) * 0.15
          : 1.0;
        targetScaleVec.set(targetScale, targetScale, targetScale);
        m.scale.lerp(targetScaleVec, 0.15);
      });

      if (camAnim) {
        camAnim.t = Math.min(camAnim.t + dt * 2.0, 1);
        const ease = 1 - Math.pow(1 - camAnim.t, 3);
        camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, ease);
        controls.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, ease);
        if (camAnim.t >= 1) camAnim = null;
      }

      controls.update();
      updateCallouts();
      renderer.render(scene, camera);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (animId) {
          cancelAnimationFrame(animId);
          animId = 0;
        }
      } else if (!animId) {
        clock.getDelta();
        animate();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    animate();

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('keydown', handleRoomKeyDown);
      window.removeEventListener('keyup', handleRoomKeyUp);
      if (animId) cancelAnimationFrame(animId);
      resizeObserver.disconnect();
      window.removeEventListener('resize', updateSize);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      controls.dispose();
      clearDynamic();
      sceneRefs.current = null;
      createdTextures.forEach((tex) => tex.dispose());
      disposeDynamicObj(scene);
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [deviceInfo.isCoarse, deviceInfo.isLight]);

  // =========================================================
  // DYNAMIC GRAPH SYNC (NODES, EDGES, CALLOUTS, FILTERS)
  // =========================================================
  useEffect(() => {
    const refs = sceneRefs.current;
    const calloutsLayer = calloutsLayerRef.current;
    const calloutSvg = calloutSvgRef.current;
    if (!refs || !calloutsLayer || !calloutSvg) return;

    refs.clearDynamic();
    if (model.nodes.length === 0) return;

    const posMap = computeNodePositions(model, mode, activeClusterId);
    const hasFilter =
      Boolean(activeAgentFilter) || checkpointOnly || searchQuery.trim() !== '';

    const smallSessionScale = model.nodes.length <= 3 ? 1.35 : 1.0;

    // Pick up to 8 callout nodes (checkpoints first, then recent nodes)
    const calloutSet = new Set<string>();
    if (model.nodes.length <= 8) {
      model.nodes.forEach((n) => calloutSet.add(n.node_id));
    } else {
      model.nodes
        .filter((n) => n.type === 'checkpoint')
        .forEach((n) => calloutSet.add(n.node_id));
      for (
        let i = model.nodes.length - 1;
        i >= 0 && calloutSet.size < 8;
        i--
      ) {
        calloutSet.add(model.nodes[i].node_id);
      }
    }

    model.nodes.forEach((node, idx) => {
      const coords = posMap.get(node.node_id) ?? [0, 5, 16];
      const isBlocked = node.status_at_this_point === 'blocked';
      const isMatch = !hasFilter || matchingNodeIds.has(node.node_id);
      const inRoomCluster =
        mode !== 'room' || !activeClusterId || node.clusterId === activeClusterId;
      const isVisible = isMatch && inRoomCluster;

      const baseRadius =
        (node.type === 'checkpoint' ? 1.1 : node.type === 'decision' ? 0.92 : 0.78) *
        smallSessionScale;

      const geo =
        node.type === 'checkpoint'
          ? new THREE.OctahedronGeometry(baseRadius, 1)
          : new THREE.SphereGeometry(baseRadius, 14, 12);

      const nodeHex = isBlocked ? 0x334155 : new THREE.Color(node.color).getHex();
      const mat = new THREE.MeshStandardMaterial({
        color: nodeHex,
        emissive: isBlocked ? 0x475569 : nodeHex,
        emissiveIntensity: !isVisible ? 0.12 : isBlocked ? 0.25 : 1.35,
        roughness: isBlocked ? 0.75 : 0.22,
        transparent: !isVisible || isBlocked,
        opacity: !isVisible ? 0.16 : isBlocked ? 0.55 : 1,
      });

      const orb = new THREE.Mesh(geo, mat);
      orb.position.set(...coords);
      orb.userData = { nodeId: node.node_id };
      refs.dynamicGroup.add(orb);
      refs.interactiveMeshes.push(orb);
      refs.nodeMeshesById.set(node.node_id, orb);

      // Distinct dim ring for blocked nodes
      if (isBlocked) {
        const ringGeo = new THREE.TorusGeometry(baseRadius * 1.45, 0.055, 8, 28);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0x9f1239,
          transparent: true,
          opacity: isVisible ? 0.65 : 0.18,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = Math.PI / 2.6;
        orb.add(ring);
      } else if (node.type === 'checkpoint') {
        const ringGeo = new THREE.TorusGeometry(baseRadius * 1.55, 0.045, 8, 32);
        const ringMat = new THREE.MeshBasicMaterial({
          color: nodeHex,
          transparent: true,
          opacity: isVisible ? 0.55 : 0.15,
          blending: THREE.AdditiveBlending,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = Math.PI / 2.4;
        orb.add(ring);
      }

      // Faint tether to studio core
      const tetherGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(...coords),
      ]);
      const tetherMat = new THREE.LineBasicMaterial({
        color: nodeHex,
        transparent: true,
        opacity: isVisible ? (mode === 'connect' ? 0.08 : 0.18) : 0.04,
        blending: THREE.AdditiveBlending,
      });
      refs.dynamicGroup.add(new THREE.Line(tetherGeo, tetherMat));

      if (calloutSet.has(node.node_id) && isVisible) {
        const labelBtn = document.createElement('button');
        labelBtn.type = 'button';
        labelBtn.className = 'kg-callout-label';
        Object.assign(labelBtn.style, {
          position: 'absolute',
          transform: 'translate(-50%, -50%)',
          pointerEvents: 'auto',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          padding: '4px 9px',
          borderRadius: '8px',
          background: 'rgba(10, 15, 29, 0.8)',
          backdropFilter: 'blur(8px)',
          border: `1px solid ${isBlocked ? 'rgba(244,63,94,0.4)' : 'rgba(148,163,184,0.32)'}`,
          color: '#F1F5F9',
          fontFamily: "'JetBrains Mono', monospace",
          fontSize: '10.5px',
          whiteSpace: 'nowrap',
          maxWidth: '180px',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          boxShadow: '0 4px 16px rgba(0, 0, 0, 0.45)',
        });

        const dot = document.createElement('span');
        Object.assign(dot.style, {
          width: '7px',
          height: '7px',
          borderRadius: node.type === 'checkpoint' ? '2px' : '9999px',
          flexShrink: '0',
          background: isBlocked ? '#f43f5e' : node.color,
        });
        const snippet =
          (node.content || node.node_id).split(/\r?\n/)[0].trim().slice(0, 22) ||
          node.node_id;
        labelBtn.appendChild(dot);
        labelBtn.appendChild(document.createTextNode(snippet));

        labelBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          setSelectedNodeId(node.node_id);
          refs.focusNode(node.node_id);
        });
        calloutsLayer.appendChild(labelBtn);

        const lineEl = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        lineEl.setAttribute('stroke', isBlocked ? '#f43f5e' : node.color);
        lineEl.setAttribute('stroke-width', '1.1');
        lineEl.setAttribute('stroke-opacity', '0.5');
        calloutSvg.appendChild(lineEl);

        refs.calloutItems.push({
          nodeId: node.node_id,
          orb,
          el: labelBtn,
          lineEl,
          offset: idx,
        });
      }
    });

    // Real edges: prev_id (solid) and references (dashed)
    for (const edge of model.edges) {
      const p1 = posMap.get(edge.source);
      const p2 = posMap.get(edge.target);
      if (!p1 || !p2) continue;

      const endpointsVisible =
        (!hasFilter ||
          (matchingNodeIds.has(edge.source) && matchingNodeIds.has(edge.target))) &&
        (mode !== 'room' ||
          !activeClusterId ||
          (nodeById.get(edge.source)?.clusterId === activeClusterId &&
            nodeById.get(edge.target)?.clusterId === activeClusterId));

      const pts = [new THREE.Vector3(...p1), new THREE.Vector3(...p2)];
      const eGeo = new THREE.BufferGeometry().setFromPoints(pts);

      if (edge.style === 'dashed') {
        const mat = new THREE.LineDashedMaterial({
          color: new THREE.Color(edge.color).getHex(),
          dashSize: 0.9,
          gapSize: 0.55,
          transparent: true,
          opacity: endpointsVisible ? (mode === 'connect' ? 0.9 : 0.48) : 0.08,
        });
        const line = new THREE.Line(eGeo, mat);
        line.computeLineDistances();
        refs.dynamicGroup.add(line);
      } else {
        const mat = new THREE.LineBasicMaterial({
          color: new THREE.Color(edge.color).getHex(),
          transparent: true,
          opacity: endpointsVisible ? (mode === 'connect' ? 0.88 : 0.45) : 0.08,
        });
        refs.dynamicGroup.add(new THREE.Line(eGeo, mat));
      }
    }
  }, [
    model,
    mode,
    activeClusterId,
    activeAgentFilter,
    checkpointOnly,
    searchQuery,
    matchingNodeIds,
    nodeById,
  ]);

  const handleModeChange = (nextMode: GlobeMode) => {
    setMode(nextMode);
    sceneRefs.current?.setCameraMode(nextMode);
  };

  const selectAndFocusNode = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    sceneRefs.current?.focusNode(nodeId);
  };

  const activeSessionSummary = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  );

  const selectedParent = useMemo(() => {
    if (!selectedNode?.prev_id) return null;
    return nodeById.get(selectedNode.prev_id) ?? null;
  }, [selectedNode, nodeById]);

  const selectedChildren = useMemo(() => {
    if (!selectedNode) return [];
    return model.nodes.filter((n) => n.prev_id === selectedNode.node_id);
  }, [model.nodes, selectedNode]);

  const selectedReferences = useMemo(() => {
    if (!selectedNode?.references) return [];
    return selectedNode.references
      .map((id) => nodeById.get(id))
      .filter((n): n is GraphNode => Boolean(n));
  }, [selectedNode, nodeById]);

  const activeCluster = useMemo(() => {
    if (!selectedNode) return null;
    return clusterById.get(selectedNode.clusterId) ?? null;
  }, [clusterById, selectedNode]);

  const clusterMembers = useMemo(() => {
    if (!activeCluster) return [];
    return activeCluster.nodeIds
      .map((id) => nodeById.get(id))
      .filter((n): n is GraphNode => Boolean(n));
  }, [activeCluster, nodeById]);

  const handleCopy = (kind: 'prompt' | 'reply', text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedField(kind);
    setTimeout(() => setCopiedField(null), 1400);
  };

  const isBlockedSelected = selectedNode?.status_at_this_point === 'blocked';
  const showFailoverBanner = Boolean(
    selectedNode &&
      selectedNode.provider !== null &&
      selectedNode.failed_providers.length > 0,
  );

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none"
      style={{
        background: 'radial-gradient(circle at 50% 50%, #10172b 0%, #080A12 72%)',
      }}
    >
      {/* Top Spatial HUD Bar */}
      <div className="absolute top-3.5 left-4 right-4 min-h-[48px] flex flex-wrap items-center justify-between gap-3 z-20 pointer-events-none">
        {/* Session Selector (replaces Second brain chip) */}
        <div ref={sessionWrapRef} className="relative pointer-events-auto flex items-center gap-2">
          {isDemo ? (
            <div className="flex items-center gap-2 bg-[rgba(13,18,34,0.8)] backdrop-blur-md border border-amber-400/35 rounded-xl px-3 py-1.5 shadow-[0_8px_32px_rgba(0,0,0,0.45)]">
              <span className="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-200 text-[10px] font-mono-code font-semibold uppercase">
                Demo data
              </span>
              <span className="text-xs font-semibold text-[#F1F5F9]">
                {activeSessionSummary?.title ?? 'Demo session'} • {model.nodes.length} nodes
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSessionMenuOpen((o) => !o)}
              disabled={loading || sessions.length === 0}
              className="flex items-center gap-2.5 bg-[rgba(13,18,34,0.78)] backdrop-blur-md border border-[rgba(148,163,184,0.2)] hover:border-[rgba(0,229,255,0.45)] rounded-xl px-3 py-1.5 shadow-[0_8px_32px_rgba(0,0,0,0.45)] text-left cursor-pointer disabled:opacity-60 disabled:cursor-default transition-colors"
            >
              <span
                className="w-2 h-2 rounded-full bg-[#00E5FF] shrink-0"
                style={{ boxShadow: '0 0 8px #00E5FF' }}
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#F1F5F9] truncate max-w-[200px]">
                  {loading
                    ? 'Loading sessions…'
                    : activeSessionSummary
                      ? activeSessionSummary.title || activeSessionSummary.id
                      : 'No sessions yet'}
                </div>
                {activeSessionSummary && (
                  <div className="text-[10px] text-[#94A3B8] font-mono-code">
                    {nodesLoading ? '…' : model.nodes.length} nodes ·{' '}
                    {formatActivity(activeSessionSummary.latest_activity)}
                  </div>
                )}
              </div>
              {sessions.length > 0 && (
                <span className="text-[10px] text-[#94A3B8] ml-1">▾</span>
              )}
            </button>
          )}

          {sessionMenuOpen && !isDemo && sessions.length > 0 && (
            <div className="absolute top-[calc(100%+8px)] left-0 w-72 max-h-72 overflow-y-auto bg-[rgba(11,14,24,0.96)] backdrop-blur-xl border border-[rgba(148,163,184,0.2)] rounded-xl p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.75)] z-30 flex flex-col gap-1">
              {sessions.map((s) => {
                const isCurrent = s.id === selectedSessionId;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      onSelectSession(s.id);
                      setSessionMenuOpen(false);
                    }}
                    className={`w-full text-left px-2.5 py-2 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                      isCurrent
                        ? 'bg-[#7C5CFF]/25 border border-[#7C5CFF]/50 text-white'
                        : 'bg-transparent border border-transparent text-[#CBD5E1] hover:bg-white/5'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{s.title || s.id}</div>
                      <div className="text-[10px] text-[#94A3B8] font-mono-code truncate">
                        {formatActivity(s.latest_activity)}
                      </div>
                    </div>
                    <span className="text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-white/5 text-[#BFD4FF] shrink-0">
                      {s.node_count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Search Bar + Filter Popover */}
        <div
          ref={searchWrapRef}
          className="flex-1 min-w-[200px] max-w-[380px] relative pointer-events-auto"
        >
          <div className="w-full flex items-center gap-2 bg-[rgba(13,18,34,0.78)] backdrop-blur-md border border-[rgba(148,163,184,0.18)] rounded-xl px-3.5 py-[7px] transition-all focus-within:border-[rgba(0,229,255,0.55)] focus-within:shadow-[0_0_0_3px_rgba(0,229,255,0.12)]">
            <svg
              className="w-3.5 h-3.5 text-[#64748B] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              type="text"
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchOpen(true);
              }}
              placeholder={`Search memory nodes (${model.nodes.length})...`}
              autoComplete="off"
              className="w-full bg-transparent border-none outline-none text-[#F8FAFC] placeholder-[#64748B] text-[12.5px]"
            />
          </div>

          {searchOpen && (
            <div className="absolute top-[calc(100%+8px)] left-0 right-0 bg-[rgba(11,14,24,0.96)] backdrop-blur-xl border border-[rgba(148,163,184,0.18)] rounded-[14px] p-3.5 flex flex-col gap-3 shadow-[0_24px_56px_rgba(0,0,0,0.78)] z-30">
              <label className="flex items-center justify-between px-1 py-0.5 cursor-pointer text-xs font-medium text-[#E2E8F0]">
                <span>Show checkpoints only</span>
                <input
                  type="checkbox"
                  checked={checkpointOnly}
                  onChange={(e) => setCheckpointOnly(e.target.checked)}
                  className="w-[15px] h-[15px] accent-[#60A5FA] cursor-pointer rounded"
                />
              </label>

              <div className="h-px bg-[rgba(148,163,184,0.14)]" />

              <div className="flex justify-between items-center text-[11px] font-semibold text-[#94A3B8] px-0.5">
                <span>
                  Matching Nodes • <strong className="text-[#00E5FF]">{searchResults.length}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setSearchOpen(false)}
                  className="text-[#64748B] hover:text-[#CBD5E1] cursor-pointer bg-transparent border-none text-[11px]"
                >
                  Esc to close
                </button>
              </div>

              <div className="max-h-[210px] overflow-y-auto flex flex-col gap-1.5 pr-0.5">
                {searchResults.length === 0 ? (
                  <div className="p-3 text-center text-[#64748B] text-[11.5px]">
                    No matching nodes
                  </div>
                ) : (
                  searchResults.map((m) => (
                    <button
                      key={m.node_id}
                      type="button"
                      onClick={() => {
                        selectAndFocusNode(m.node_id);
                        setSearchOpen(false);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          selectAndFocusNode(m.node_id);
                          setSearchOpen(false);
                        }
                      }}
                      className="flex items-center justify-between gap-2.5 px-2.5 py-[7px] rounded-[9px] bg-[rgba(15,23,42,0.72)] border border-[rgba(148,163,184,0.12)] hover:bg-[rgba(0,229,255,0.12)] hover:border-[rgba(0,229,255,0.45)] cursor-pointer transition-all text-left"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ background: m.color }}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#F8FAFC] truncate">
                            {m.content || m.node_id}
                          </div>
                          <div className="text-[10.5px] text-[#94A3B8] truncate font-mono-code">
                            {m.node_id} · {m.agentLabel} · {m.type}
                          </div>
                        </div>
                      </div>
                      <span className="text-[10px] font-mono-code text-[#00E5FF] bg-[rgba(0,229,255,0.12)] px-[7px] py-[3px] rounded-md whitespace-nowrap shrink-0">
                        Focus →
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Mode Toggles + Cluster switcher in Room mode */}
        <div className="pointer-events-auto flex items-center gap-2 flex-wrap">
          {mode === 'room' && model.clusters.length > 1 && (
            <select
              aria-label="Checkpoint cluster"
              value={activeClusterId ?? ''}
              onChange={(e) => setActiveClusterId(e.target.value)}
              className="bg-[rgba(13,18,34,0.82)] backdrop-blur-md border border-[rgba(148,163,184,0.2)] rounded-xl px-2.5 py-1.5 text-xs text-[#E2E8F0] outline-none"
            >
              {model.clusters.map((c) => (
                <option key={c.id} value={c.id} className="bg-[#0B0F1E]">
                  {c.label} ({c.nodeIds.length})
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-1 bg-[rgba(13,18,34,0.72)] backdrop-blur-md border border-[rgba(148,163,184,0.16)] rounded-xl p-1 shadow-[0_8px_32px_rgba(0,0,0,0.45)]">
            {(
              [
                { id: 'room', label: 'Room' },
                { id: 'island', label: 'Island' },
                { id: 'mindmap', label: 'Mind Map' },
                { id: 'connect', label: 'Connect' },
              ] as const
            ).map((btn) => {
              const active = mode === btn.id;
              return (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => handleModeChange(btn.id)}
                  className={`text-xs font-semibold px-3 py-1.5 rounded-lg cursor-pointer transition-all ${
                    active
                      ? 'text-white border border-[rgba(0,229,255,0.45)] shadow-[0_0_14px_rgba(0,229,255,0.18)]'
                      : 'bg-transparent border border-transparent text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-white/5'
                  }`}
                  style={
                    active
                      ? {
                          background:
                            'linear-gradient(135deg, rgba(0, 229, 255, 0.22), rgba(139, 92, 246, 0.25))',
                        }
                      : undefined
                  }
                >
                  {btn.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Center Status Banner for Loading / Error only (does not swallow canvas clicks) */}
      {(loading || nodesLoading || error) && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-15 px-4">
          <div className="pointer-events-auto max-w-sm rounded-2xl bg-[rgba(11,16,30,0.85)] backdrop-blur-xl border border-[rgba(148,163,184,0.2)] p-5 text-center space-y-2.5 shadow-2xl">
            {error ? (
              <>
                <p className="text-xs font-medium text-rose-300">{error}</p>
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#7C5CFF]/25 border border-[#7C5CFF]/50 text-white hover:bg-[#7C5CFF]/40 cursor-pointer"
                  >
                    Retry
                  </button>
                )}
              </>
            ) : (
              <p className="text-xs font-mono-code text-[#CBD5E1]">
                {loading ? 'Loading sessions…' : 'Loading memory nodes…'}
              </p>
            )}
          </div>
        </div>
      )}

      {/* 2D Projected Callout Labels */}
      <div
        ref={calloutsLayerRef}
        className="absolute inset-0 pointer-events-none z-10 overflow-hidden transition-opacity duration-300"
      >
        <svg ref={calloutSvgRef} className="absolute inset-0 w-full h-full pointer-events-none" />
      </div>

      {/* Right-Hand Real Node Panel */}
      <aside
        className={`absolute top-[72px] right-4 bottom-[54px] w-[352px] max-w-[calc(100%-2rem)] bg-[rgba(11,16,30,0.92)] backdrop-blur-xl border border-[rgba(148,163,184,0.2)] rounded-2xl p-[15px] z-25 flex flex-col gap-3 overflow-y-auto shadow-[0_20px_50px_rgba(0,0,0,0.65)] transition-all duration-300 ${
          selectedNode
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : 'translate-x-[380px] opacity-0 pointer-events-none'
        }`}
      >
        {selectedNode && (
          <>
            {/* Header */}
            <div className="flex justify-between items-center gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[11px] font-mono-code px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[#CBD5E1] capitalize">
                  {selectedNode.type}
                </span>
                <span className="text-[11px] font-mono-code text-[#94A3B8] truncate">
                  {selectedNode.node_id}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => sceneRefs.current?.focusNode(selectedNode.node_id)}
                  className="px-2 py-1 rounded-md text-[11px] font-semibold bg-[#00E5FF]/15 border border-[#00E5FF]/40 text-[#00E5FF] hover:bg-[#00E5FF]/25 cursor-pointer"
                >
                  Focus
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedNodeId(null)}
                  title="Close"
                  className="bg-white/5 border border-white/10 text-[#94A3B8] hover:text-white hover:bg-white/15 w-[26px] h-[26px] rounded-[7px] cursor-pointer grid place-items-center text-[13px]"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Agent badge, model_used, status, timestamp */}
            <div className="space-y-1.5">
              <div className="flex items-center flex-wrap gap-1.5 text-[11px]">
                <span
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md font-semibold border"
                  style={{
                    backgroundColor: `${selectedNode.color}20`,
                    borderColor: `${selectedNode.color}50`,
                    color: selectedNode.color,
                  }}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: selectedNode.color }}
                  />
                  {providerLabel(selectedNode.agent)}
                </span>

                <span className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 font-mono-code text-[#E2E8F0]">
                  {selectedNode.model_used}
                </span>

                <span
                  className={`px-2 py-0.5 rounded-md font-semibold border ${
                    isBlockedSelected
                      ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                      : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  }`}
                >
                  {selectedNode.status_at_this_point}
                </span>
              </div>

              <div className="text-[11px] font-mono-code text-[#94A3B8]">
                {selectedNode.timestamp
                  ? new Date(selectedNode.timestamp).toLocaleString()
                  : 'No timestamp'}
              </div>
            </div>

            {/* Context Role Chip + Estimate Note */}
            <div className="rounded-lg bg-[rgba(15,23,42,0.75)] border border-[rgba(148,163,184,0.16)] p-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[#F1F5F9]">
                  {selectedNode.contextRole === 'included'
                    ? 'Included in context'
                    : selectedNode.contextRole === 'summarized'
                      ? `Summarized by checkpoint ${selectedNode.summarizedByCheckpointId ?? ''}`
                      : 'Excluded (blocked)'}
                </span>
              </div>
              <p className="text-[10.5px] text-[#94A3B8]">
                Estimated from checkpoint &amp; status rules (approximation of backend context).
              </p>
            </div>

            {/* Blocked vs Failover Banner */}
            {isBlockedSelected ? (
              <div className="rounded-lg bg-rose-500/12 border border-rose-500/40 p-2.5 space-y-1">
                <div className="text-xs font-semibold text-rose-200">
                  No Provider Answered
                </div>
                <div className="text-[11px] text-rose-200/85">
                  Failed providers:{' '}
                  {selectedNode.failed_providers.length > 0
                    ? selectedNode.failed_providers.map((p) => providerLabel(p)).join(', ')
                    : 'None recorded'}
                </div>
              </div>
            ) : showFailoverBanner ? (
              <div className="rounded-lg bg-amber-500/12 border border-amber-500/40 p-2.5 text-xs text-amber-200">
                <span className="font-semibold">Failover: </span>
                {selectedNode.failed_providers.map((p) => providerLabel(p)).join(', ')} failed,{' '}
                {providerLabel(selectedNode.agent)} answered
              </div>
            ) : null}

            {/* Prompt */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-mono-code uppercase tracking-wider text-[#94A3B8]">
                  Prompt
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy('prompt', selectedNode.content)}
                  className="text-[10.5px] font-semibold px-2 py-0.5 rounded bg-white/10 hover:bg-white/15 text-[#F1F5F9] cursor-pointer"
                >
                  {copiedField === 'prompt' ? 'Copied!' : 'Copy prompt'}
                </button>
              </div>
              <div className="rounded-lg bg-[rgba(7,10,20,0.85)] border border-[rgba(148,163,184,0.16)] p-2.5 text-xs text-[#E2E8F0] whitespace-pre-wrap leading-relaxed max-h-36 overflow-y-auto select-text">
                {selectedNode.content}
              </div>
            </div>

            {/* Reply */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-mono-code uppercase tracking-wider text-[#94A3B8]">
                  Reply
                </span>
                {selectedNode.reply !== null && (
                  <button
                    type="button"
                    onClick={() => handleCopy('reply', selectedNode.reply ?? '')}
                    className="text-[10.5px] font-semibold px-2 py-0.5 rounded bg-white/10 hover:bg-white/15 text-[#F1F5F9] cursor-pointer"
                  >
                    {copiedField === 'reply' ? 'Copied!' : 'Copy reply'}
                  </button>
                )}
              </div>
              <div className="rounded-lg bg-[rgba(7,10,20,0.85)] border border-[rgba(148,163,184,0.16)] p-2.5 text-xs text-[#CBD5E1] whitespace-pre-wrap leading-relaxed max-h-40 overflow-y-auto select-text">
                {isBlockedSelected
                  ? 'No provider answered'
                  : selectedNode.reply ?? 'No reply recorded'}
              </div>
            </div>

            {/* Lineage: Parent & Children */}
            <div className="space-y-2 pt-1 border-t border-[rgba(148,163,184,0.14)]">
              <div className="text-[10.5px] font-semibold text-[#94A3B8] uppercase tracking-wider font-mono-code">
                Lineage
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-[#94A3B8] text-[11px]">Parent:</span>
                {selectedParent ? (
                  <button
                    type="button"
                    onClick={() => selectAndFocusNode(selectedParent.node_id)}
                    className="px-2 py-0.5 rounded bg-white/10 hover:bg-[#00E5FF]/20 text-[#00E5FF] font-mono-code text-[11px] cursor-pointer"
                  >
                    {selectedParent.node_id}
                  </button>
                ) : (
                  <span className="text-[11px] text-[#64748B] font-mono-code">
                    {selectedNode.prev_id ? `${selectedNode.prev_id} (missing)` : 'Root'}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-[#94A3B8] text-[11px]">Children:</span>
                {selectedChildren.length > 0 ? (
                  selectedChildren.map((ch) => (
                    <button
                      key={ch.node_id}
                      type="button"
                      onClick={() => selectAndFocusNode(ch.node_id)}
                      className="px-2 py-0.5 rounded bg-white/10 hover:bg-[#00E5FF]/20 text-[#00E5FF] font-mono-code text-[11px] cursor-pointer"
                    >
                      {ch.node_id}
                    </button>
                  ))
                ) : (
                  <span className="text-[11px] text-[#64748B]">None</span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-[#94A3B8] text-[11px]">References:</span>
                {selectedReferences.length > 0 ? (
                  selectedReferences.map((refNode) => (
                    <button
                      key={refNode.node_id}
                      type="button"
                      onClick={() => selectAndFocusNode(refNode.node_id)}
                      className="px-2 py-0.5 rounded bg-violet-500/20 border border-violet-400/35 hover:bg-violet-500/35 text-violet-200 font-mono-code text-[11px] cursor-pointer"
                    >
                      {refNode.node_id}
                    </button>
                  ))
                ) : (
                  <span className="text-[11px] text-[#64748B]">None</span>
                )}
              </div>
            </div>

            {/* Real Cluster Members */}
            {activeCluster && (
              <div className="space-y-1.5 pt-1 border-t border-[rgba(148,163,184,0.14)]">
                <div className="text-[10.5px] font-semibold text-[#94A3B8]">
                  Nodes in {activeCluster.label} ({clusterMembers.length})
                </div>
                <div className="flex flex-col gap-1">
                  {clusterMembers.map((peer) => {
                    const isActive = peer.node_id === selectedNode.node_id;
                    return (
                      <button
                        key={peer.node_id}
                        type="button"
                        onClick={() => selectAndFocusNode(peer.node_id)}
                        className={`text-left text-[11.5px] px-2.5 py-1.5 rounded-lg border cursor-pointer transition-all truncate ${
                          isActive
                            ? 'bg-[#F8FAFC] text-[#0F172A] border-[#F8FAFC] font-semibold'
                            : 'bg-[rgba(15,23,42,0.72)] border-[rgba(148,163,184,0.14)] text-[#CBD5E1] hover:border-[rgba(0,229,255,0.45)] hover:text-white'
                        }`}
                      >
                        {peer.content || peer.node_id}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </aside>

      {/* Bottom Agent Legend & Filter Chips */}
      <div className="absolute bottom-3.5 left-4 right-4 flex flex-wrap justify-between items-center gap-2 pointer-events-none z-15">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 bg-[rgba(13,18,34,0.76)] backdrop-blur-md border border-[rgba(148,163,184,0.16)] rounded-xl px-2.5 py-1.5 text-[11px] text-[#94A3B8] shadow-[0_8px_32px_rgba(0,0,0,0.45)]">
          {model.agents.length === 0 ? (
            <span className="px-1">No agents in session</span>
          ) : (
            model.agents.map((a) => {
              const active = activeAgentFilter === a.agent;
              const dimmed = activeAgentFilter !== null && !active;
              return (
                <button
                  key={a.agent}
                  type="button"
                  onClick={() =>
                    setActiveAgentFilter((prev) => (prev === a.agent ? null : a.agent))
                  }
                  className={`flex items-center gap-1.5 px-2 py-0.5 rounded-lg border cursor-pointer transition-all ${
                    active
                      ? 'bg-white/15 border-[#00E5FF]/55 text-white font-semibold'
                      : dimmed
                        ? 'bg-transparent border-transparent text-[#64748B] opacity-55 hover:opacity-90'
                        : 'bg-transparent border-transparent text-[#CBD5E1] hover:bg-white/5'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: a.color }}
                  />
                  <span>{a.label}</span>
                  <span className="font-mono-code text-[10px] text-[#94A3B8]">
                    {a.count}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {mode === 'room' && (
          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 bg-[rgba(13,18,34,0.8)] backdrop-blur-md border border-amber-400/25 rounded-xl px-2.5 py-1.5 text-[11px] text-[#E2E8F0] shadow-[0_8px_32px_rgba(0,0,0,0.45)]">
            <span className="font-mono-code text-amber-300 px-1">{roomStatus}</span>
            <span className="text-[#475569]">|</span>
            {(
              [
                { action: 'armchair', label: 'Armchair' },
                { action: 'stool', label: 'Bench' },
                { action: 'coding_desk', label: 'Desk' },
                { action: 'workbench_lamp', label: 'Lamp' },
                { action: 'doors', label: 'Doors' },
              ] as const
            ).map((btn) => (
              <button
                key={btn.action}
                type="button"
                onClick={() => sceneRefs.current?.triggerRoomAction(btn.action)}
                className="px-2 py-0.5 rounded-md bg-white/5 hover:bg-amber-400/20 border border-white/10 hover:border-amber-400/40 text-[10.5px] text-[#CBD5E1] hover:text-white cursor-pointer transition-colors"
              >
                {btn.label}
              </button>
            ))}
          </div>
        )}

        <div className="pointer-events-auto hidden md:flex items-center bg-[rgba(13,18,34,0.72)] backdrop-blur-md border border-[rgba(148,163,184,0.16)] rounded-xl px-3 py-1.5 text-[11px] text-[#94A3B8] shadow-[0_8px_32px_rgba(0,0,0,0.45)]">
          <span>
            {mode === 'room'
              ? 'Click floor or furniture · WASD/Arrows + E to interact'
              : 'Drag to orbit · Scroll to zoom · Click any node to inspect'}
          </span>
        </div>
      </div>
    </div>
  );
};
