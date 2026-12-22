// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { screenRegionToWorldAabb, type RegionCoordinateTransform, type ScreenRegion, type WorldRegion } from './model-region.js';
import { locale } from './i18n.js';
import { glbViewerText as text } from './glb-viewer.text.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createMeshoptWorker } from './meshopt-client.js';
import { button, element } from './dom.js';
import { orbitDistanceRange, validModelCamera, type ModelBounds, type ModelCameraState } from './model-camera.js';

export interface ModelViewAccess {
  capture(): ModelCameraState;
  regionBounds?(region: ScreenRegion): WorldRegion | undefined;
  restore(state: ModelCameraState): void;
  bounds?(): ModelBounds;
  /** Orbit distance limits from these bounds (shared cameras pass union bounds); undefined restores the model's own. */
  distanceRange?(bounds?: ModelBounds): void;
}
export interface ModelViewOptions {
  initialCamera?: ModelCameraState;
  coordinateTransform?: RegionCoordinateTransform;
  ready?(access: ModelViewAccess): void;
  changed?(): void;
  /** The load or parse failed; the viewer also shows the message in its own status line. */
  failed?(message: string): void;
}

export const MAX_GLB_BYTES = 32 * 1024 * 1024;
export function inspectGlb(bytes: ArrayBuffer): void {
  if (bytes.byteLength < 20 || bytes.byteLength > MAX_GLB_BYTES) throw new Error(text.invalidSize);
  const view = new DataView(bytes);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.byteLength || view.getUint32(16, true) !== 0x4e4f534a) throw new Error(text.invalidFormat);
  const length = view.getUint32(12, true); if (length > bytes.byteLength - 20) throw new Error(text.invalidLength);
  let json: any; try { json = JSON.parse(new TextDecoder().decode(bytes.slice(20, 20 + length))); } catch { throw new Error(text.unreadableDescription); }
  for (const resource of [...(json.buffers ?? []), ...(json.images ?? [])]) if (resource.uri && !/^data:/i.test(resource.uri)) throw new Error(text.externalResources);
  if ((json.accessors ?? []).some((a: any) => typeof a.count !== 'number' || a.count < 0 || a.count > 10_000_000)) throw new Error(text.geometryLimit);
  const decoded = (json.accessors ?? []).reduce((sum: number, a: any) => sum + a.count * ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 } as Record<string, number>)[a.type]! * 4, 0);
  if (!Number.isFinite(decoded) || decoded > 128 * 1024 * 1024 || (json.buffers ?? []).some((b: any) => b.byteLength > 128 * 1024 * 1024)) throw new Error(text.decodedLimit);
}

function releaseObject(object: THREE.Object3D): void {
  const disposed = new Set<{ dispose(): void }>();
  const release = (value: { dispose(): void }) => { if (!disposed.has(value)) { disposed.add(value); value.dispose(); } };
  object.traverse(node => { const mesh = node as THREE.Mesh; if (mesh.geometry) release(mesh.geometry); for (const material of mesh.material ? Array.isArray(mesh.material) ? mesh.material : [mesh.material] : []) { for (const value of Object.values(material)) if (value instanceof THREE.Texture) release(value); release(material); } });
}

export function mountGlbViewer(container: HTMLElement, read: (signal: AbortSignal) => Promise<ArrayBuffer>, embeddedMetrics?: (value: unknown) => void, geometryHost?: HTMLElement, viewOptions?: ModelViewOptions): () => void {
  const root = element('section', 'model-viewer'); const status = element('p', 'model-status', text.loading); status.setAttribute('role', 'status');
  const surface = element('div', 'model-surface'); surface.setAttribute('aria-label', text.surfaceLabel); surface.tabIndex = 0;
  const stats = element('dl', 'model-geometry'); const controlsBar = element('div', 'model-controls');
  root.append(surface, controlsBar, status); (geometryHost ?? root).append(stats); container.append(root);
  const abort = new AbortController(); let disposed = false; let renderer: THREE.WebGLRenderer | undefined; let controls: OrbitControls | undefined; let observer: ResizeObserver | undefined; let scene: THREE.Scene | undefined;
  const draco = new DRACOLoader(); draco.setDecoderPath('/model-decoders/'); draco.setDecoderConfig({ type: 'js' }); draco.setWorkerLimit(1);
  const meshopt = createMeshoptWorker(); const loader = new GLTFLoader(); loader.setDRACOLoader(draco); loader.setMeshoptDecoder(meshopt.decoder);
  void (async () => {
    const bytes = await read(abort.signal); inspectGlb(bytes);
    const model = await loader.parseAsync(bytes, '');
    if (disposed || !root.isConnected) { releaseObject(model.scene); return; }
    const metrics = model.parser.json.asset?.extras?.aimoMetrics; if (metrics !== undefined) embeddedMetrics?.(metrics);
    const box = new THREE.Box3().setFromObject(model.scene); const size = box.getSize(new THREE.Vector3()); const center = box.getCenter(new THREE.Vector3());
    if (box.isEmpty() || ![...size.toArray(), ...center.toArray()].every(Number.isFinite) || size.length() > 1e12) { releaseObject(model.scene); throw new Error(text.noGeometry); }
    scene = new THREE.Scene(); const backdrop = getComputedStyle(document.documentElement).getPropertyValue('--md-sys-color-surface-container-low').trim(); scene.background = backdrop ? new THREE.Color(backdrop) : new THREE.Color(); scene.add(model.scene, new THREE.HemisphereLight(0xffffff, 0x7a7770, 2.6));
    const light = new THREE.DirectionalLight(0xffffff, 3); light.position.set(1, 3, 2); scene.add(light);
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true }); renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); surface.append(renderer.domElement);
    renderer.domElement.setAttribute('aria-label', text.renderLabel);
    const radius = Math.max(size.length() / 2, 0.001); const camera = new THREE.PerspectiveCamera(40, 1, Math.max(radius / 10000, 0.00001), radius * 1000);
    controls = new OrbitControls(camera, renderer.domElement); controls.target.copy(center); controls.minDistance = radius / 100; controls.maxDistance = radius * 100;
    let draws = 0; const render = () => { if (disposed || !renderer || !scene) return; renderer.render(scene, camera); root.dataset.renderCount = String(++draws); viewOptions?.changed?.(); };
    const fit = () => { const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.max(1, 1 / camera.aspect) * 1.12; camera.position.copy(center).add(new THREE.Vector3(1, .7, 1).normalize().multiplyScalar(distance)); controls!.target.copy(center); controls!.update(); render(); };
    let restoredAspect: number | undefined;
    const resize = () => {
      if (!renderer || disposed) return;
      const availableWidth = Math.max(1, surface.clientWidth), availableHeight = Math.max(1, surface.clientHeight);
      const aspect = restoredAspect ?? availableWidth / availableHeight;
      const width = Math.min(availableWidth, availableHeight * aspect), height = width / aspect;
      renderer.setSize(width, height, false);
      Object.assign(renderer.domElement.style, { width: `${width}px`, height: `${height}px`, position: 'absolute', left: `${(availableWidth - width) / 2}px`, top: `${(availableHeight - height) / 2}px` });
      surface.style.position = 'relative';
      camera.aspect = aspect; camera.updateProjectionMatrix(); render();
    };
    controls.addEventListener('change', render); observer = new ResizeObserver(resize); observer.observe(surface);
    controlsBar.append(button(text.fit, fit, 'button compact'), button(text.reset, fit, 'button compact'), button(text.zoomIn, () => { camera.position.sub(center).multiplyScalar(.8).add(center); controls!.update(); render(); }, 'button compact'), button(text.zoomOut, () => { camera.position.sub(center).multiplyScalar(1.25).add(center); controls!.update(); render(); }, 'button compact'));
    surface.addEventListener('keydown', event => { if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return; event.preventDefault(); if (event.key === 'Home') fit(); else { const delta = camera.position.clone().sub(center); delta.applyAxisAngle(event.key === 'ArrowUp' || event.key === 'ArrowDown' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0), event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? .15 : -.15); camera.position.copy(center).add(delta); controls!.update(); render(); } });
    let meshes = 0, triangles = 0; model.scene.traverse(node => { const mesh = node as THREE.Mesh; if (mesh.isMesh) { meshes++; triangles += Math.floor((mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position')?.count ?? 0) / 3) * ((mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1); } });
    for (const [label, value] of [[text.meshes, String(meshes)], [text.triangles, triangles.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en')], [text.bounds, size.toArray().map(n => n.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en', { maximumFractionDigits: 3 })).join(' × ') + text.gltfUnits]]) stats.append(element('dt', '', label), element('dd', '', value));
    const access: ModelViewAccess = {
      regionBounds: region => !disposed && viewOptions?.coordinateTransform ? screenRegionToWorldAabb(region, access.capture(), { min: box.min.toArray(), max: box.max.toArray() }, viewOptions.coordinateTransform) : undefined,
      bounds: () => ({ min: box.min.toArray(), max: box.max.toArray() }),
      distanceRange: shared => {
        if (disposed) return;
        const range = orbitDistanceRange(shared ?? { min: box.min.toArray(), max: box.max.toArray() });
        controls!.minDistance = range.min; controls!.maxDistance = range.max;
      },
      capture: () => {
        if (disposed) throw new Error(text.closed);
        return { position: camera.position.toArray(), target: controls!.target.toArray(), up: camera.up.toArray(), fov: camera.fov, aspect: camera.aspect, near: camera.near, far: camera.far };
      },
      restore: state => {
        if (disposed || !validModelCamera(state)) throw new Error(text.invalidView);
        camera.position.fromArray(state.position); camera.up.fromArray(state.up); controls!.target.fromArray(state.target);
        camera.fov = state.fov; camera.near = state.near; camera.far = state.far;
        restoredAspect = state.aspect; resize(); controls!.update(); render();
      },
    };
    resize(); fit();
    if (viewOptions?.initialCamera) access.restore(viewOptions.initialCamera);
    status.textContent = text.instructions; root.dataset.state = 'ready';
    viewOptions?.ready?.(access);
  })().catch(error => { if (!disposed) { root.dataset.state = 'error'; status.classList.add('form-error'); status.textContent = error instanceof Error ? error.message : text.unavailable; viewOptions?.failed?.(status.textContent ?? ''); } });
  return () => { disposed = true; abort.abort(); observer?.disconnect(); controls?.dispose(); draco.dispose(); meshopt.dispose(); if (scene) releaseObject(scene); renderer?.dispose(); renderer?.forceContextLoss(); root.remove(); };
}
