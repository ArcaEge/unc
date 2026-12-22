// The pieces unc's own formats are built from, for plugins.

import type { Body } from './index.js';
export { newestOnly, ready } from './index.js';

/** A design with one component and no history. */
export function design(bodies: Body[]): any;
/** A design named after its file. */
export function named<T>(design: T, fileName?: string): T;
/** A body from a bare triangle soup (cm), with an optional RGB a triangle. */
export function meshBody(triangles: Float32Array, name: string, colours?: Float32Array | null): Body;
export function meshDesign(meshes: { name: string; positions: Float32Array; colours?: Float32Array }[], upAxis?: 'y' | 'z'): any;
/** A body from meshes that come face by face, placed by a 3x4 matrix. */
export function bodyFrom(meshes: any[], matrix?: number[] | null, options?: { edges?: boolean }): Body;
/** Meshes a part from its exact shape; see docs/plugins.md. */
export function meshExactPart(part: { faces: any[]; edges: any[] }, finished?: any): { triangles: Float32Array; normals: Float32Array; faceStarts: Uint32Array; faceIds: unknown[]; approximate: number };
export function download(url: string, progress?: (event: any) => void, options?: { signal?: AbortSignal }): Promise<ArrayBuffer>;
export function listZip(bytes: Uint8Array): Map<string, { size: number; encrypted?: boolean }>;
export function unzipEntry(entry: any): Promise<Uint8Array>;
export function workerClient(start: () => Worker): { available: boolean; key(): string; ask(message: object, transfer?: Transferable[]): Promise<any>; tell(message: object): void };
