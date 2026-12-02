import type { MediaAsset } from '@shared/documentModel';

export interface MipLevel {
  maxDim: number;
  canvas: HTMLCanvasElement;
}

interface CachedImageEntry {
  assetId: string;
  image: HTMLImageElement;
  naturalWidth: number;
  naturalHeight: number;
  loaded: boolean;
  mips: MipLevel[];
  lastUsedAt: number;
}

const MIP_SIZES = [256, 512, 1024];
const MAX_CACHED_IMAGES = 160;

/**
 * Progressive Image Pyramid & Mipmap Cache.
 * Downsamples large raster assets into power-of-2 mip levels for fast, crisp rendering
 * at low zoom (10%-100%) and thumbnails, while enabling viewport-cropped native-resolution
 * sampling at extreme magnification (up to 3600%).
 */
export class ImagePyramidCache {
  private entries = new Map<string, CachedImageEntry>();
  private loadingPromises = new Map<string, Promise<CachedImageEntry | null>>();
  private onAssetReadyCallbacks = new Set<() => void>();

  public subscribeReady(cb: () => void): () => void {
    this.onAssetReadyCallbacks.add(cb);
    return () => this.onAssetReadyCallbacks.delete(cb);
  }

  public getSync(asset: MediaAsset): CachedImageEntry | null {
    const key = `${asset.id}:${asset.dataBase64.length}`;
    const existing = this.entries.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing.loaded ? existing : null;
    }
    void this.ensureLoaded(asset);
    return null;
  }

  public selectSourceForTargetSize(
    entry: CachedImageEntry,
    targetPixelWidth: number,
    targetPixelHeight: number
  ): HTMLImageElement | HTMLCanvasElement {
    const neededDim = Math.max(targetPixelWidth, targetPixelHeight);
    if (neededDim <= 0) return entry.image;

    for (const mip of entry.mips) {
      if (mip.maxDim >= neededDim * 1.15) {
        return mip.canvas;
      }
    }
    return entry.image;
  }

  public async ensureLoaded(asset: MediaAsset): Promise<CachedImageEntry | null> {
    if (typeof Image === 'undefined') return null;
    const key = `${asset.id}:${asset.dataBase64.length}`;
    const existing = this.entries.get(key);
    if (existing?.loaded) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    const inflight = this.loadingPromises.get(key);
    if (inflight) return inflight;

    const promise = new Promise<CachedImageEntry | null>((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        const entry: CachedImageEntry = {
          assetId: asset.id,
          image: img,
          naturalWidth: img.naturalWidth || asset.width || 1,
          naturalHeight: img.naturalHeight || asset.height || 1,
          loaded: true,
          mips: [],
          lastUsedAt: Date.now(),
        };
        this.evictIfNeeded();
        this.entries.set(key, entry);
        this.loadingPromises.delete(key);
        for (const cb of this.onAssetReadyCallbacks) cb();
        resolve(entry);

        // Defer mipmap pyramid downsampling so decoding multiple CT/MRI frames never stalls the main thread
        const schedule =
          typeof requestIdleCallback !== 'undefined'
            ? (fn: () => void) => requestIdleCallback(fn, { timeout: 250 })
            : (fn: () => void) => setTimeout(fn, 16);
        schedule(() => {
          if (this.entries.get(key) !== entry) return;
          entry.mips = this.buildMipmaps(img);
        });
      };
      img.onerror = () => {
        this.loadingPromises.delete(key);
        resolve(null);
      };
      img.src = `data:${asset.mimeType};base64,${asset.dataBase64}`;
    });

    this.loadingPromises.set(key, promise);
    return promise;
  }

  public clear(): void {
    for (const e of this.entries.values()) {
      for (const m of e.mips) {
        m.canvas.width = 0;
        m.canvas.height = 0;
      }
    }
    this.entries.clear();
    this.loadingPromises.clear();
  }

  public getStats(): { cachedImages: number; mipLevelsTotal: number } {
    let mips = 0;
    for (const e of this.entries.values()) mips += e.mips.length;
    return { cachedImages: this.entries.size, mipLevelsTotal: mips };
  }

  private buildMipmaps(img: HTMLImageElement): MipLevel[] {
    if (typeof document === 'undefined') return [];
    const maxNatural = Math.max(img.naturalWidth, img.naturalHeight);
    if (maxNatural <= 512) return [];

    const mips: MipLevel[] = [];
    for (const targetMax of MIP_SIZES) {
      if (targetMax >= maxNatural * 0.85) continue;
      const ratio = targetMax / maxNatural;
      const w = Math.max(1, Math.round(img.naturalWidth * ratio));
      const h = Math.max(1, Math.round(img.naturalHeight * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        mips.push({ maxDim: targetMax, canvas });
      }
    }
    return mips;
  }

  private evictIfNeeded(): void {
    if (this.entries.size < MAX_CACHED_IMAGES) return;
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, v] of this.entries.entries()) {
      if (v.lastUsedAt < oldestTs) {
        oldestTs = v.lastUsedAt;
        oldestKey = k;
      }
    }
    if (oldestKey) {
      const evicted = this.entries.get(oldestKey);
      if (evicted) {
        for (const m of evicted.mips) {
          m.canvas.width = 0;
          m.canvas.height = 0;
        }
      }
      this.entries.delete(oldestKey);
    }
  }
}
