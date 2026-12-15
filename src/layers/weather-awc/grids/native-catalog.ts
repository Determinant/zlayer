import { isRecord } from '@zlayer/contracts';
import { isNativeManifest, surfaceWindFrame, type NativeFrame, type NativeManifest } from './native-source';

/** Keep the original pressure-only frame list readable by installed PWAs. */
export type NativeCatalog = NativeManifest & { surfaceFrames?: NativeFrame[] };
// Older servers must rediscover after rollback, rather than advertise regional
// files their restore/delivery code cannot retain or serve. Installed PWAs do
// not interpret this server publication marker.
export const NATIVE_CATALOG_PUBLICATION = 'complete-native-v2';
export const isPublishedNativeCatalog = (marker: string | null | undefined) =>
  marker === NATIVE_CATALOG_PUBLICATION || marker === 'complete-native-v1';

export function encodeNativeCatalog(manifest: NativeManifest): NativeCatalog {
  const surfaceFrames = manifest.frames.filter(surfaceWindFrame);
  return surfaceFrames.length ? { ...manifest, frames: manifest.frames.filter(frame => !surfaceWindFrame(frame)), surfaceFrames } : manifest;
}

/** Normalize once at the network/storage boundary; algorithms use one frame list. */
export function decodeNativeCatalog(catalog: NativeCatalog): NativeManifest {
  const { surfaceFrames, ...manifest } = catalog;
  return surfaceFrames ? { ...manifest, frames: [...manifest.frames, ...surfaceFrames] } : catalog;
}

export function isNativeCatalog(value: unknown): value is NativeCatalog {
  if (!isRecord(value)) return false;
  if (value.surfaceFrames === undefined) return isNativeManifest(value);
  if (value.product !== 'winds' || !Array.isArray(value.frames) || !Array.isArray(value.surfaceFrames) || value.surfaceFrames.length !== 19 ||
    !value.surfaceFrames.every(frame => isRecord(frame) && frame.heightAglM === 10)) return false;
  return isNativeManifest({ ...value, frames: [...value.frames, ...value.surfaceFrames] });
}
