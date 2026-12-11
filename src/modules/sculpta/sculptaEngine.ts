import {
  BoxGeometry,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';

export type SculptPrimitive = 'sphere' | 'cube' | 'cylinder' | 'torus' | 'cone';
export type SculptBrush = 'push-pull' | 'smooth' | 'inflate' | 'pinch' | 'flatten';

export interface SculptBrushOptions {
  brush: SculptBrush;
  radius: number;
  strength: number;
  mirrorX: boolean;
  reverse?: boolean;
}

const MAX_HISTORY = 60;

export function createPrimitiveGeometry(primitive: SculptPrimitive, resolution: number): BufferGeometry {
  const segments = Math.max(8, Math.floor(resolution));
  let geometry: BufferGeometry;
  switch (primitive) {
    case 'cube':
      geometry = new BoxGeometry(1.8, 1.8, 1.8, segments, segments, segments);
      break;
    case 'cylinder':
      geometry = new CylinderGeometry(0.9, 0.9, 1.8, segments * 2, segments);
      break;
    case 'torus':
      geometry = new TorusGeometry(0.7, 0.28, segments, segments * 2);
      break;
    case 'cone':
      geometry = new ConeGeometry(0.95, 1.8, segments * 2, segments);
      break;
    case 'sphere':
    default:
      geometry = new SphereGeometry(1, segments * 2, segments);
      break;
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function createAdjacency(geometry: BufferGeometry): number[][] {
  const vertexCount = geometry.getAttribute('position').count;
  const neighbors = Array.from({ length: vertexCount }, () => new Set<number>());
  const indices = geometry.index?.array;
  const indexAt = (offset: number) => indices ? indices[offset] : offset;
  const indexCount = indices?.length ?? vertexCount;
  for (let offset = 0; offset + 2 < indexCount; offset += 3) {
    const a = indexAt(offset);
    const b = indexAt(offset + 1);
    const c = indexAt(offset + 2);
    neighbors[a].add(b);
    neighbors[a].add(c);
    neighbors[b].add(a);
    neighbors[b].add(c);
    neighbors[c].add(a);
    neighbors[c].add(b);
  }
  return neighbors.map((set) => [...set]);
}

export class SculptaEngine {
  private geometry: BufferGeometry;
  private initialPositions: Float32Array;
  private neighbors: number[][];
  private readonly undoStack: Float32Array[] = [];
  private readonly redoStack: Float32Array[] = [];

  constructor(geometry: BufferGeometry) {
    this.geometry = geometry;
    this.initialPositions = this.readPositions();
    this.neighbors = createAdjacency(geometry);
  }

  setGeometry(geometry: BufferGeometry): void {
    this.geometry = geometry;
    this.initialPositions = this.readPositions();
    this.neighbors = createAdjacency(geometry);
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  snapshot(): Float32Array {
    return this.readPositions();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  restore(positions: ArrayLike<number>): void {
    const attribute = this.geometry.getAttribute('position');
    if (positions.length !== attribute.array.length) throw new Error('The saved sculpt has an incompatible vertex count.');
    const values = attribute.array as Float32Array;
    for (let index = 0; index < values.length; index += 1) {
      const value = Number(positions[index]);
      if (!Number.isFinite(value)) throw new Error('The saved sculpt contains invalid vertex data.');
      values[index] = value;
    }
    this.updateGeometry();
  }

  applyBrush(center: Vector3, surfaceNormal: Vector3, options: SculptBrushOptions): void {
    const attribute = this.geometry.getAttribute('position');
    const normalAttribute = this.geometry.getAttribute('normal');
    const positions = attribute.array as Float32Array;
    const original = new Float32Array(positions);
    const mirrorCenter = new Vector3(-center.x, center.y, center.z);
    const radius = Math.max(0.02, options.radius);
    const strength = Math.min(1, Math.max(0.01, options.strength));
    const radiusSquared = radius * radius;
    const planeNormal = surfaceNormal.clone().normalize();

    for (let vertexIndex = 0; vertexIndex < attribute.count; vertexIndex += 1) {
      const offset = vertexIndex * 3;
      const vertex = new Vector3(original[offset], original[offset + 1], original[offset + 2]);
      const directDistanceSquared = vertex.distanceToSquared(center);
      const mirroredDistanceSquared = options.mirrorX ? vertex.distanceToSquared(mirrorCenter) : Infinity;
      const mirrored = mirroredDistanceSquared < directDistanceSquared;
      const distanceSquared = Math.min(directDistanceSquared, mirroredDistanceSquared);
      if (distanceSquared >= radiusSquared) continue;

      const distance = Math.sqrt(distanceSquared);
      const falloff = (1 - distance / radius) ** 2;
      const amount = radius * strength * falloff * 0.16;
      const vertexNormal = new Vector3(
        normalAttribute.getX(vertexIndex),
        normalAttribute.getY(vertexIndex),
        normalAttribute.getZ(vertexIndex),
      ).normalize();
      const brushCenter = mirrored ? mirrorCenter : center;

      if (options.brush === 'smooth') {
        const adjacent = this.neighbors[vertexIndex];
        if (adjacent.length === 0) continue;
        const average = new Vector3();
        for (const neighbor of adjacent) {
          const neighborOffset = neighbor * 3;
          average.x += original[neighborOffset];
          average.y += original[neighborOffset + 1];
          average.z += original[neighborOffset + 2];
        }
        average.multiplyScalar(1 / adjacent.length);
        const smoothing = Math.min(1, strength * 0.65 * falloff);
        positions[offset] += (average.x - vertex.x) * smoothing;
        positions[offset + 1] += (average.y - vertex.y) * smoothing;
        positions[offset + 2] += (average.z - vertex.z) * smoothing;
        continue;
      }

      if (options.brush === 'push-pull') {
        const direction = options.reverse ? -1 : 1;
        positions[offset] += vertexNormal.x * amount * direction;
        positions[offset + 1] += vertexNormal.y * amount * direction;
        positions[offset + 2] += vertexNormal.z * amount * direction;
      } else if (options.brush === 'inflate') {
        positions[offset] += vertexNormal.x * amount;
        positions[offset + 1] += vertexNormal.y * amount;
        positions[offset + 2] += vertexNormal.z * amount;
      } else if (options.brush === 'pinch') {
        const towardBrush = brushCenter.clone().sub(vertex);
        if (towardBrush.lengthSq() > 0) {
          towardBrush.normalize().multiplyScalar(amount);
          positions[offset] += towardBrush.x;
          positions[offset + 1] += towardBrush.y;
          positions[offset + 2] += towardBrush.z;
        }
      } else {
        if (mirrored) planeNormal.x = -surfaceNormal.x;
        const planeDistance = vertex.clone().sub(brushCenter).dot(planeNormal);
        const flattenAmount = planeDistance * strength * falloff;
        positions[offset] -= planeNormal.x * flattenAmount;
        positions[offset + 1] -= planeNormal.y * flattenAmount;
        positions[offset + 2] -= planeNormal.z * flattenAmount;
        planeNormal.copy(surfaceNormal).normalize();
      }
    }

    this.updateGeometry();
  }

  commitStroke(before: Float32Array): boolean {
    const current = this.readPositions();
    if (current.length !== before.length || current.every((value, index) => value === before[index])) return false;
    this.pushHistory(this.undoStack, before);
    this.redoStack.length = 0;
    return true;
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) return false;
    this.pushHistory(this.redoStack, this.readPositions());
    this.restore(previous);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.pushHistory(this.undoStack, this.readPositions());
    this.restore(next);
    return true;
  }

  resetMesh(): boolean {
    const before = this.readPositions();
    if (before.every((value, index) => value === this.initialPositions[index])) return false;
    this.pushHistory(this.undoStack, before);
    this.redoStack.length = 0;
    this.restore(this.initialPositions);
    return true;
  }

  exportObj(name: string): string {
    const attribute = this.geometry.getAttribute('position');
    const values = attribute.array as Float32Array;
    const lines = [`o ${name.replace(/[^a-z0-9_-]+/gi, '_') || 'SculptaMesh'}`];
    for (let index = 0; index < attribute.count; index += 1) {
      const offset = index * 3;
      lines.push(`v ${values[offset].toFixed(6)} ${values[offset + 1].toFixed(6)} ${values[offset + 2].toFixed(6)}`);
    }
    const indices = this.geometry.index?.array;
    const indexAt = (offset: number) => (indices ? indices[offset] : offset) + 1;
    const indexCount = indices?.length ?? attribute.count;
    for (let offset = 0; offset + 2 < indexCount; offset += 3) {
      lines.push(`f ${indexAt(offset)} ${indexAt(offset + 1)} ${indexAt(offset + 2)}`);
    }
    return `${lines.join('\n')}\n`;
  }

  dispose(): void {
    this.geometry.dispose();
  }

  private readPositions(): Float32Array {
    return new Float32Array(this.geometry.getAttribute('position').array as Float32Array);
  }

  private updateGeometry(): void {
    this.geometry.getAttribute('position').needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingBox();
    this.geometry.computeBoundingSphere();
  }

  private pushHistory(stack: Float32Array[], snapshot: Float32Array): void {
    stack.push(new Float32Array(snapshot));
    if (stack.length > MAX_HISTORY) stack.shift();
  }
}
