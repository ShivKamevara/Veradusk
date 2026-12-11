import { useEffect, useRef, useState } from 'react';
import {
  ACESFilmicToneMapping,
  AmbientLight,
  Color,
  DirectionalLight,
  GridHelper,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { cryptoVault } from '../../core/cryptoVault';
import { Brush, Download, FolderOpen, Redo2, RotateCcw, Save, Undo2 } from 'lucide-react';
import {
  createPrimitiveGeometry,
  SculptaEngine,
  type SculptBrush,
  type SculptPrimitive,
} from './sculptaEngine';

type MaterialPreset = 'clay' | 'ceramic' | 'metallic' | 'wireframe';
type InteractionMode = 'sculpt' | 'navigate';

interface SculptDraft {
  id: string;
  name: string;
  primitive: SculptPrimitive;
  resolution: number;
  positions: number[];
  color: string;
  material: MaterialPreset;
  updatedAt: string;
}

interface GestureState {
  pointerId: number;
  before: Float32Array;
}

interface SculptSettingsRef {
  brush: SculptBrush;
  radius: number;
  strength: number;
  mirrorX: boolean;
  interactionMode: InteractionMode;
}

const DRAFTS_KEY = 'sculpta:drafts:v1';
const RESOLUTIONS = [
  { value: 12, label: 'Low · 12' },
  { value: 24, label: 'Medium · 24' },
  { value: 40, label: 'High · 40' },
];

const materialLooks: Record<MaterialPreset, { roughness: number; metalness: number }> = {
  clay: { roughness: 0.94, metalness: 0.02 },
  ceramic: { roughness: 0.2, metalness: 0.12 },
  metallic: { roughness: 0.24, metalness: 0.86 },
  wireframe: { roughness: 0.58, metalness: 0.2 },
};

function downloadObj(name: string, contents: string): void {
  const blob = new Blob([contents], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${name.trim().replace(/[^a-z0-9-_]+/gi, '-') || 'sculpt'}.obj`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function isSculptDrafts(value: unknown): value is SculptDraft[] {
  return Array.isArray(value) && value.every((item) =>
    typeof item === 'object' &&
    item !== null &&
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    Array.isArray(item.positions) &&
    (item.primitive === 'sphere' || item.primitive === 'cube' || item.primitive === 'cylinder' || item.primitive === 'torus' || item.primitive === 'cone') &&
    typeof item.resolution === 'number' &&
    typeof item.color === 'string' &&
    (item.material === 'clay' || item.material === 'ceramic' || item.material === 'metallic' || item.material === 'wireframe') &&
    typeof item.updatedAt === 'string',
  );
}

export function SculptaStudio() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<SculptaEngine | null>(null);
  const meshRef = useRef<Mesh | null>(null);
  const wireframeRef = useRef<Mesh | null>(null);
  const materialRef = useRef<MeshStandardMaterial | null>(null);
  const wireMaterialRef = useRef<MeshStandardMaterial | null>(null);
  const cameraRef = useRef<PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const rendererRef = useRef<WebGLRenderer | null>(null);
  const geometryConfigRef = useRef({ primitive: 'sphere' as SculptPrimitive, resolution: 24 });
  const gestureRef = useRef<GestureState | null>(null);
  const settingsRef = useRef<SculptSettingsRef>({
    brush: 'push-pull',
    radius: 0.36,
    strength: 0.35,
    mirrorX: false,
    interactionMode: 'sculpt',
  });
  const [primitive, setPrimitive] = useState<SculptPrimitive>('sphere');
  const [resolution, setResolution] = useState(24);
  const [brush, setBrush] = useState<SculptBrush>('push-pull');
  const [radius, setRadius] = useState(0.36);
  const [strength, setStrength] = useState(0.35);
  const [mirrorX, setMirrorX] = useState(false);
  const [interactionMode, setInteractionMode] = useState<InteractionMode>('sculpt');
  const [materialPreset, setMaterialPreset] = useState<MaterialPreset>('clay');
  const [baseColor, setBaseColor] = useState('#b6a5e8');
  const [draftName, setDraftName] = useState('Untitled Sculpt');
  const [drafts, setDrafts] = useState<SculptDraft[]>([]);
  const [selectedDraftId, setSelectedDraftId] = useState('');
  const [engineReady, setEngineReady] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    settingsRef.current = { brush, radius, strength, mirrorX, interactionMode };
  }, [brush, radius, strength, mirrorX, interactionMode]);

  function replaceGeometry(nextPrimitive: SculptPrimitive, nextResolution: number, savedPositions?: number[]) {
    const mesh = meshRef.current;
    const wireframe = wireframeRef.current;
    const engine = engineRef.current;
    if (!mesh || !wireframe || !engine) return;

    const geometry = createPrimitiveGeometry(nextPrimitive, nextResolution);
    if (savedPositions) {
      if (savedPositions.length !== geometry.getAttribute('position').array.length || savedPositions.some((position) => !Number.isFinite(position))) {
        geometry.dispose();
        throw new Error('This sculpt draft contains invalid or incompatible vertex data.');
      }
    }
    const oldGeometry = mesh.geometry;
    engine.setGeometry(geometry);
    if (savedPositions) engine.restore(savedPositions);
    mesh.geometry = geometry;
    wireframe.geometry = geometry;
    oldGeometry.dispose();
    geometryConfigRef.current = { primitive: nextPrimitive, resolution: nextResolution };
    setHistoryVersion((version) => version + 1);
  }

  useEffect(() => {
    let renderer: WebGLRenderer;
    let controls: OrbitControls;
    let animationFrame = 0;
    let observer: ResizeObserver | undefined;
    let canvas: HTMLCanvasElement | undefined;
    let engine: SculptaEngine | null = null;
    let material: MeshStandardMaterial | null = null;
    let wireMaterial: MeshStandardMaterial | null = null;
    let grid: GridHelper | null = null;

    try {
      const host = viewportRef.current;
      if (!host) return;
      const scene = new Scene();
      scene.background = new Color('#0c1018');
      const camera = new PerspectiveCamera(42, 1, 0.1, 100);
      camera.position.set(3.2, 2.4, 4.2);
      cameraRef.current = camera;

      renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = SRGBColorSpace;
      renderer.toneMapping = ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      renderer.shadowMap.enabled = true;
      canvas = renderer.domElement;
      canvas.className = 'block h-full w-full';
      canvas.style.touchAction = 'none';
      canvas.setAttribute('aria-label', 'Interactive 3D sculpting viewport');
      host.appendChild(canvas);
      rendererRef.current = renderer;

      scene.add(new HemisphereLight('#d9e3ff', '#25202c', 2.2));
      scene.add(new AmbientLight('#ffffff', 0.32));
      const keyLight = new DirectionalLight('#fff1d8', 3.2);
      keyLight.position.set(4, 6, 5);
      keyLight.castShadow = true;
      scene.add(keyLight);
      const fillLight = new DirectionalLight('#9e8cff', 1.3);
      fillLight.position.set(-5, 2, -3);
      scene.add(fillLight);
      grid = new GridHelper(10, 20, '#675d88', '#252b39');
      grid.position.y = -1.32;
      scene.add(grid);

      const geometry = createPrimitiveGeometry('sphere', 24);
      engine = new SculptaEngine(geometry);
      engineRef.current = engine;
      material = new MeshStandardMaterial({
        color: baseColor,
        roughness: materialLooks.clay.roughness,
        metalness: materialLooks.clay.metalness,
      });
      wireMaterial = new MeshStandardMaterial({
        color: '#e8dfff',
        wireframe: true,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      materialRef.current = material;
      wireMaterialRef.current = wireMaterial;
      const mesh = new Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      meshRef.current = mesh;
      scene.add(mesh);
      const wireframe = new Mesh(geometry, wireMaterial);
      wireframe.renderOrder = 1;
      wireframeRef.current = wireframe;
      scene.add(wireframe);

      controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.enablePan = true;
      controls.minDistance = 2.1;
      controls.maxDistance = 12;
      controls.target.set(0, 0, 0);
      controlsRef.current = controls;

      const resize = () => {
        const bounds = host.getBoundingClientRect();
        const width = Math.max(1, bounds.width);
        const height = Math.max(1, bounds.height);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        renderer.setSize(width, height, false);
      };
      observer = new ResizeObserver(resize);
      observer.observe(host);
      resize();

      const raycaster = new Raycaster();
      const pointer = new Vector2();
      const sculptAtPointer = (event: PointerEvent) => {
        const activeEngine = engineRef.current;
        const activeMesh = meshRef.current;
        const activeRenderer = rendererRef.current;
        if (!activeEngine || !activeMesh || !activeRenderer) return;
        const bounds = activeRenderer.domElement.getBoundingClientRect();
        pointer.set(
          ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
          -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
        );
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObject(activeMesh, false)[0];
        if (!hit?.face) return;
        const localPoint = activeMesh.worldToLocal(hit.point.clone());
        activeEngine.applyBrush(localPoint, hit.face.normal.clone(), {
          brush: settingsRef.current.brush,
          radius: settingsRef.current.radius,
          strength: settingsRef.current.strength,
          mirrorX: settingsRef.current.mirrorX,
          reverse: event.shiftKey,
        });
      };
      const pointerDown = (event: PointerEvent) => {
        if (settingsRef.current.interactionMode !== 'sculpt' || event.button !== 0) return;
        const activeEngine = engineRef.current;
        if (!activeEngine) return;
        gestureRef.current = { pointerId: event.pointerId, before: activeEngine.snapshot() };
        canvas?.setPointerCapture(event.pointerId);
        event.preventDefault();
        sculptAtPointer(event);
      };
      const pointerMove = (event: PointerEvent) => {
        if (gestureRef.current?.pointerId !== event.pointerId) return;
        event.preventDefault();
        sculptAtPointer(event);
      };
      const finishStroke = (event: PointerEvent) => {
        const gesture = gestureRef.current;
        if (!gesture || gesture.pointerId !== event.pointerId) return;
        gestureRef.current = null;
        engineRef.current?.commitStroke(gesture.before);
        setHistoryVersion((version) => version + 1);
        if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      };
      const keyDown = (event: KeyboardEvent) => {
        if (event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName))) return;
        if (!(event.ctrlKey || event.metaKey)) {
          if (event.key === '[') setRadius((value) => Math.max(0.1, Number((value - 0.05).toFixed(2))));
          if (event.key === ']') setRadius((value) => Math.min(1, Number((value + 0.05).toFixed(2))));
          if (event.key.toLowerCase() === 'r') {
            camera.position.set(3.2, 2.4, 4.2);
            controls.target.set(0, 0, 0);
            controls.update();
          }
          return;
        }
        if (event.key.toLowerCase() === 'z' && !event.shiftKey) {
          event.preventDefault();
          engineRef.current?.undo();
          setHistoryVersion((version) => version + 1);
        } else if (event.key.toLowerCase() === 'y' || (event.key.toLowerCase() === 'z' && event.shiftKey)) {
          event.preventDefault();
          engineRef.current?.redo();
          setHistoryVersion((version) => version + 1);
        }
      };

      canvas.addEventListener('pointerdown', pointerDown);
      canvas.addEventListener('pointermove', pointerMove);
      canvas.addEventListener('pointerup', finishStroke);
      canvas.addEventListener('pointercancel', finishStroke);
      window.addEventListener('keydown', keyDown);
      setEngineReady(true);

      const render = () => {
        controls.update();
        renderer.render(scene, camera);
        animationFrame = window.requestAnimationFrame(render);
      };
      render();

      return () => {
        window.cancelAnimationFrame(animationFrame);
        window.removeEventListener('keydown', keyDown);
        canvas?.removeEventListener('pointerdown', pointerDown);
        canvas?.removeEventListener('pointermove', pointerMove);
        canvas?.removeEventListener('pointerup', finishStroke);
        canvas?.removeEventListener('pointercancel', finishStroke);
        observer?.disconnect();
        controls.dispose();
        grid?.geometry.dispose();
        if (grid) {
          if (Array.isArray(grid.material)) grid.material.forEach((item) => item.dispose());
          else grid.material.dispose();
        }
        material?.dispose();
        wireMaterial?.dispose();
        engine?.dispose();
        renderer.dispose();
        if (canvas?.parentElement === host) host.removeChild(canvas);
        engineRef.current = null;
        meshRef.current = null;
        wireframeRef.current = null;
        materialRef.current = null;
        wireMaterialRef.current = null;
        controlsRef.current = null;
        cameraRef.current = null;
        rendererRef.current = null;
      };
    } catch (viewportError) {
      setError(viewportError instanceof Error ? `3D viewport could not start: ${viewportError.message}` : '3D viewport could not start.');
      return;
    }
  }, []);

  useEffect(() => {
    if (geometryConfigRef.current.primitive !== primitive || geometryConfigRef.current.resolution !== resolution) {
      replaceGeometry(primitive, resolution);
    }
  }, [primitive, resolution]);

  useEffect(() => {
    const material = materialRef.current;
    const wireMaterial = wireMaterialRef.current;
    if (!material || !wireMaterial) return;
    const look = materialLooks[materialPreset];
    material.color.set(baseColor);
    material.roughness = look.roughness;
    material.metalness = look.metalness;
    material.needsUpdate = true;
    wireMaterial.color.set(new Color(baseColor).lerp(new Color('#ffffff'), 0.55));
    if (wireframeRef.current) wireframeRef.current.visible = materialPreset === 'wireframe';
  }, [baseColor, materialPreset]);

  useEffect(() => {
    if (controlsRef.current) controlsRef.current.enabled = interactionMode === 'navigate';
  }, [interactionMode]);

  useEffect(() => {
    let active = true;
    void cryptoVault.get<unknown>(DRAFTS_KEY)
      .then((stored) => {
        if (stored === undefined || !active) return;
        if (!isSculptDrafts(stored)) throw new Error('Saved sculpt drafts have an invalid format.');
        setDrafts(stored);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load encrypted sculpt drafts.');
      });
    return () => { active = false; };
  }, []);

  function setCameraPreset(preset: 'front' | 'side' | 'top' | 'reset') {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    const positions: Record<typeof preset, Vector3> = {
      front: new Vector3(0, 0, 5),
      side: new Vector3(5, 0, 0),
      top: new Vector3(0, 5, 0.001),
      reset: new Vector3(3.2, 2.4, 4.2),
    };
    camera.position.copy(positions[preset]);
    controls.target.set(0, 0, 0);
    controls.update();
  }

  function undo() {
    if (engineRef.current?.undo()) setHistoryVersion((version) => version + 1);
  }

  function redo() {
    if (engineRef.current?.redo()) setHistoryVersion((version) => version + 1);
  }

  function resetMesh() {
    if (engineRef.current?.resetMesh()) {
      setHistoryVersion((version) => version + 1);
      setNotice('Mesh reset to its base primitive. Undo is available.');
      setError('');
    }
  }

  function exportMesh() {
    const engine = engineRef.current;
    if (!engine) {
      setError('The 3D viewport is not ready yet.');
      return;
    }
    downloadObj(draftName, engine.exportObj(draftName));
    setNotice('OBJ mesh exported locally.');
    setError('');
  }

  async function saveDraft() {
    const name = draftName.trim();
    const engine = engineRef.current;
    if (!name || !engine) {
      setError(name ? 'The 3D viewport is not ready yet.' : 'Enter a name for this sculpt draft.');
      return;
    }
    const existing = drafts.find((draft) => draft.name.toLowerCase() === name.toLowerCase());
    const now = new Date().toISOString();
    const draft: SculptDraft = {
      id: existing?.id ?? crypto.randomUUID(),
      name,
      primitive,
      resolution,
      positions: Array.from(engine.snapshot()),
      color: baseColor,
      material: materialPreset,
      updatedAt: now,
    };
    const next = [draft, ...drafts.filter((item) => item.id !== draft.id)];
    try {
      await cryptoVault.set(DRAFTS_KEY, next);
      setDrafts(next);
      setSelectedDraftId(draft.id);
      setNotice(`“${name}” saved in encrypted IndexedDB.`);
      setError('');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save the sculpt draft.');
    }
  }

  function loadDraft() {
    const draft = drafts.find((item) => item.id === selectedDraftId);
    if (!draft) {
      setError('Choose a saved sculpt draft to load.');
      return;
    }
    try {
      replaceGeometry(draft.primitive, draft.resolution, draft.positions);
      setPrimitive(draft.primitive);
      setResolution(draft.resolution);
      setBaseColor(draft.color);
      setMaterialPreset(draft.material);
      setDraftName(draft.name);
      setNotice(`Loaded “${draft.name}”.`);
      setError('');
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load the sculpt draft.');
    }
  }

  async function removeDraft() {
    const next = drafts.filter((draft) => draft.id !== selectedDraftId);
    try {
      await cryptoVault.set(DRAFTS_KEY, next);
      setDrafts(next);
      setSelectedDraftId('');
      setNotice('Sculpt draft removed.');
      setError('');
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : 'Unable to remove the sculpt draft.');
    }
  }

  return (
    <section data-history-revision={historyVersion} className="flex min-h-0 flex-1 flex-col bg-[#0b0e15]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-6">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-accent">Browser-native modeling</p>
          <h1 className="mt-0.5 text-lg font-semibold text-white">Sculpta Studio</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input value={draftName} onChange={(event) => setDraftName(event.target.value)} aria-label="Sculpt draft name" className="w-36 rounded-lg border border-line bg-ink px-3 py-2 text-xs text-white sm:w-48" placeholder="Sculpt name" />
          <button type="button" onClick={() => void saveDraft()} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-xs text-slate-200 hover:border-accent/40"><Save size={14} />Save Draft</button>
          <button type="button" onClick={exportMesh} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-ink hover:bg-violet-300"><Download size={14} />Export OBJ</button>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(320px,55vh)_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-1">
        <div className="relative min-h-[320px] overflow-hidden border-b border-line bg-[#0c1018] lg:min-h-0 lg:border-b-0 lg:border-r">
          <div ref={viewportRef} className="absolute inset-0" />
          {!engineReady && !error && <div className="absolute inset-0 grid place-items-center text-xs text-slate-500">Starting local 3D viewport…</div>}
          <div className="absolute left-3 right-3 top-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex rounded-lg border border-white/10 bg-[#0a0c12]/85 p-1 backdrop-blur">
              {([
                ['front', 'Front'],
                ['side', 'Side'],
                ['top', 'Top'],
                ['reset', 'Reset View'],
              ] as const).map(([preset, label]) => (
                <button key={preset} type="button" onClick={() => setCameraPreset(preset)} className="min-h-9 rounded-md px-2.5 text-[10px] text-slate-300 hover:bg-white/10 hover:text-white">{label}</button>
              ))}
            </div>
            <div className="rounded-lg border border-white/10 bg-[#0a0c12]/85 px-2.5 py-2 text-[10px] text-slate-400 backdrop-blur">
              {interactionMode === 'sculpt' ? 'Drag to sculpt · Shift reverses Push/Pull' : 'Drag to orbit · Scroll to zoom · Right-drag to pan'}
            </div>
          </div>
          <div className="absolute bottom-3 left-3 flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0a0c12]/85 px-2.5 py-2 text-[10px] text-slate-400 backdrop-blur">
            <span className={`h-1.5 w-1.5 rounded-full ${engineReady ? 'bg-mint' : 'bg-amber-300'}`} />
            {engineReady ? `${primitive[0].toUpperCase()}${primitive.slice(1)} · ${resolution} resolution` : 'Viewport loading'}
          </div>
        </div>

        <aside className="scrollbar-thin min-h-0 space-y-4 overflow-y-auto p-4 sm:p-5">
          <section>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Workspace</h2>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setInteractionMode('sculpt')} className={`min-h-11 rounded-lg border px-3 text-xs ${interactionMode === 'sculpt' ? 'border-accent/40 bg-accent/10 text-violet-200' : 'border-line text-slate-400 hover:text-white'}`}><Brush size={14} className="mr-1.5 inline" />Sculpt</button>
              <button type="button" onClick={() => setInteractionMode('navigate')} className={`min-h-11 rounded-lg border px-3 text-xs ${interactionMode === 'navigate' ? 'border-accent/40 bg-accent/10 text-violet-200' : 'border-line text-slate-400 hover:text-white'}`}><span className="mr-1.5 inline">◉</span>Navigate</button>
            </div>
          </section>

          <section>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Base mesh</h2>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="text-[10px] text-slate-500">Primitive
                <select value={primitive} onChange={(event) => setPrimitive(event.target.value as SculptPrimitive)} className="mt-1 min-h-10 w-full rounded-lg border border-line bg-ink px-2.5 text-xs text-white">
                  <option value="sphere">Sphere</option>
                  <option value="cube">Cube</option>
                  <option value="cylinder">Cylinder</option>
                  <option value="torus">Torus</option>
                  <option value="cone">Cone</option>
                </select>
              </label>
              <label className="text-[10px] text-slate-500">Resolution
                <select value={resolution} onChange={(event) => setResolution(Number(event.target.value))} className="mt-1 min-h-10 w-full rounded-lg border border-line bg-ink px-2.5 text-xs text-white">
                  {RESOLUTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </label>
            </div>
          </section>

          <section>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Sculpt brushes</h2>
              <label className="flex min-h-9 items-center gap-2 text-[10px] text-slate-400">
                <input type="checkbox" checked={mirrorX} onChange={(event) => setMirrorX(event.target.checked)} className="accent-violet-400" />
                Mirror X
              </label>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {([
                ['push-pull', 'Push / Pull'],
                ['smooth', 'Smooth'],
                ['inflate', 'Inflate'],
                ['pinch', 'Pinch'],
                ['flatten', 'Flatten'],
              ] as const).map(([brushId, label]) => (
                <button key={brushId} type="button" onClick={() => setBrush(brushId)} className={`min-h-10 rounded-lg border px-2.5 text-xs ${brush === brushId ? 'border-accent/40 bg-accent/10 text-violet-200' : 'border-line text-slate-400 hover:text-white'}`}>{label}</button>
              ))}
            </div>
            <label className="mt-3 block text-[10px] text-slate-400">Brush radius · {radius.toFixed(2)}
              <input type="range" min="0.1" max="1" step="0.01" value={radius} onChange={(event) => setRadius(Number(event.target.value))} className="mt-2 w-full accent-violet-400" />
            </label>
            <label className="mt-3 block text-[10px] text-slate-400">Brush strength · {strength.toFixed(2)}
              <input type="range" min="0.05" max="1" step="0.01" value={strength} onChange={(event) => setStrength(Number(event.target.value))} className="mt-2 w-full accent-violet-400" />
            </label>
          </section>

          <section>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Material & look</h2>
            <div className="mt-2 grid grid-cols-[1fr_auto] gap-2">
              <select value={materialPreset} onChange={(event) => setMaterialPreset(event.target.value as MaterialPreset)} className="min-h-10 rounded-lg border border-line bg-ink px-2.5 text-xs text-white">
                <option value="clay">Clay Matte</option>
                <option value="ceramic">Ceramic</option>
                <option value="metallic">Metallic</option>
                <option value="wireframe">Wireframe Overlay</option>
              </select>
              <label className="grid min-h-10 w-12 cursor-pointer place-items-center rounded-lg border border-line bg-ink p-1" title="Base color">
                <input type="color" value={baseColor} onChange={(event) => setBaseColor(event.target.value)} aria-label="Base color" className="h-7 w-8 cursor-pointer border-0 bg-transparent p-0" />
              </label>
            </div>
          </section>

          <section>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">History & mesh</h2>
            <div className="mt-2 grid grid-cols-3 gap-2">
              <button type="button" onClick={undo} disabled={!engineRef.current?.canUndo} className="min-h-10 rounded-lg border border-line text-xs text-slate-300 hover:bg-white/5 disabled:opacity-40"><Undo2 size={13} className="mr-1 inline" />Undo</button>
              <button type="button" onClick={redo} disabled={!engineRef.current?.canRedo} className="min-h-10 rounded-lg border border-line text-xs text-slate-300 hover:bg-white/5 disabled:opacity-40"><Redo2 size={13} className="mr-1 inline" />Redo</button>
              <button type="button" onClick={resetMesh} className="min-h-10 rounded-lg border border-rose-400/20 text-xs text-rose-200 hover:bg-rose-400/5"><RotateCcw size={12} className="mr-1 inline" />Reset</button>
            </div>
          </section>

          <section className="border-t border-line pt-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Local drafts</h2>
            <div className="mt-2 flex gap-2">
              <select value={selectedDraftId} onChange={(event) => setSelectedDraftId(event.target.value)} className="min-h-10 min-w-0 flex-1 rounded-lg border border-line bg-ink px-2.5 text-xs text-white">
                <option value="">Choose a saved sculpt…</option>
                {drafts.map((draft) => <option key={draft.id} value={draft.id}>{draft.name}</option>)}
              </select>
              <button type="button" onClick={loadDraft} disabled={!selectedDraftId} title="Load draft" className="min-h-10 rounded-lg border border-line px-3 text-xs text-slate-200 disabled:opacity-40"><FolderOpen size={15} /></button>
              <button type="button" onClick={() => void removeDraft()} disabled={!selectedDraftId} title="Remove draft" className="min-h-10 rounded-lg border border-line px-3 text-xs text-slate-400 hover:text-rose-200 disabled:opacity-40">×</button>
            </div>
            <p className="mt-2 text-[10px] leading-4 text-slate-600">Drafts are encrypted in your local IndexedDB vault. Shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Y redo, [ / ] brush size, R reset view.</p>
          </section>

          {notice && <p aria-live="polite" className="rounded-lg border border-mint/15 bg-mint/[0.04] p-2.5 text-xs text-mint">{notice}</p>}
          {error && <p aria-live="polite" className="rounded-lg border border-rose-400/15 bg-rose-400/[0.04] p-2.5 text-xs leading-5 text-rose-200">{error}</p>}
        </aside>
      </div>
    </section>
  );
}
