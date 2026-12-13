import type { TourId } from './tourDefinitions';

export const ONBOARDING_VIDEO_DB_NAME = 'slideflow-onboarding-videos-v1';
export const ONBOARDING_VIDEO_STORE_NAME = 'clips';
export const MAX_SINGLE_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_TOTAL_CACHE_BYTES = 150 * 1024 * 1024;

export interface DemoVideoSpec {
  id: string;
  tourId: TourId;
  titleEn: string;
  titleAr: string;
  summaryEn: string;
  summaryAr: string;
  durationLabel: string;
  /** Optional official HTTPS release asset URL (never bundled in installer). */
  remoteUrl: string;
  suggestedFileName: string;
}

export interface CachedVideoMeta {
  id: string;
  fileName: string;
  mimeType: string;
  byteLength: number;
  cachedAt: number;
}

interface StoredVideoRecord extends CachedVideoMeta {
  blob: Blob;
}

const RELEASE_BASE = 'https://github.com/sasagaber0-afk/MyRebo/releases/download/onboarding-videos-v1';

export const DEMO_VIDEO_CATALOG: DemoVideoSpec[] = [
  {
    id: 'demo-quickstart',
    tourId: 'quickstart',
    titleEn: '01. Quick Start & Workspace Modes',
    titleAr: '01. البداية السريعة وأوضاع العمل',
    summaryEn: 'Opening lectures, switching Reading / Presenter / Smart Board / Edit modes, and linking displays.',
    summaryAr: 'فتح المحاضرات، التنقل بين الأوضاع الأربعة، وإدارة الشاشات.',
    durationLabel: '0:45',
    remoteUrl: `${RELEASE_BASE}/01-quickstart-workspaces.webm`,
    suggestedFileName: '01-quickstart-workspaces.webm',
  },
  {
    id: 'demo-documents',
    tourId: 'documents',
    titleEn: '02. PPTX, PDF, Teaching Sessions & Search',
    titleAr: '02. المستندات وجلسات التدريس والبحث',
    summaryEn: 'Drag-and-drop import, .sfsession save/restore, bilingual Arabic/English search, and filtered export.',
    summaryAr: 'استيراد PPTX وPDF، حفظ الجلسات، البحث العربي/الإنجليزي، والتصدير.',
    durationLabel: '1:00',
    remoteUrl: `${RELEASE_BASE}/02-documents-search-export.webm`,
    suggestedFileName: '02-documents-search-export.webm',
  },
  {
    id: 'demo-navigation',
    tourId: 'navigation',
    titleEn: '03. Smooth Focal Zoom, Pan & Slide Browser',
    titleAr: '03. التكبير السلس ومتصفح الشرائح',
    summaryEn: '10%–3600% cursor zoom, Camera Bookmarks for rapid Q&A jumps, and Full-Screen Slide Grid.',
    summaryAr: 'التكبير حتى 3600%، العلامات المرجعية، وشبكة الشرائح الكاملة.',
    durationLabel: '0:50',
    remoteUrl: `${RELEASE_BASE}/03-zoom-pan-navigation.webm`,
    suggestedFileName: '03-zoom-pan-navigation.webm',
  },
  {
    id: 'demo-multipane',
    tourId: 'multipane',
    titleEn: '04. Multi-Pane Comparison (1×2 / 2×2 & Z-Lock)',
    titleAr: '04. المقارنة المتعددة وقفل Z-Lock',
    summaryEn: 'Independent pane documents, deliberate Sync Options toggles, and anatomical Z-Lock comparison.',
    summaryAr: 'استقلال كل لوحة، خيارات الربط الاختيارية، ومقارنة السلاسل عبر Z-Lock.',
    durationLabel: '1:05',
    remoteUrl: `${RELEASE_BASE}/04-multipane-zlock.webm`,
    suggestedFileName: '04-multipane-zlock.webm',
  },
  {
    id: 'demo-annotations',
    tourId: 'annotations',
    titleEn: '05. Annotations, 5 Medical Layers & Partial Eraser',
    titleAr: '05. الرسم والطبقات الخمس والممحاة الجزئية',
    summaryEn: 'Managing Anatomy, Pathology, Teaching Notes, Quiz Pins, Live Ink, and isolated pane undo.',
    summaryAr: 'التبديل بين الطبقات الخمس، قفل الطبقات، الممحاة الجزئية، ودبابيس الاختبار.',
    durationLabel: '1:00',
    remoteUrl: `${RELEASE_BASE}/05-annotations-layers.webm`,
    suggestedFileName: '05-annotations-layers.webm',
  },
  {
    id: 'demo-video',
    tourId: 'video',
    titleEn: '06. Medical Video Cine — Movable Bar & Gestures',
    titleAr: '06. الفيديو الطبي — تحريك/إخفاء الشريط والإيماءات',
    summaryEn: 'Smooth video zoom, dragging/hiding the control bar, Gesture Scrub (↔), and 2-finger trackpad swipe.',
    summaryAr: 'التكبير السلس للفيديو، تحريك وإخفاء الشريط، والسحب بالماوس/اللمس.',
    durationLabel: '0:55',
    remoteUrl: `${RELEASE_BASE}/06-video-cine-gestures.webm`,
    suggestedFileName: '06-video-cine-gestures.webm',
  },
  {
    id: 'demo-dicom',
    tourId: 'dicom',
    titleEn: '07. DICOM Series, W/L, Measurements & 3D MPR',
    titleAr: '07. صور DICOM والقياسات والـ 3D MPR',
    summaryEn: '16-bit CT/MR pipeline, PHI privacy mask, Cobb angle & ROI stats, and orthogonal Axial/Coronal/Sagittal MPR.',
    summaryAr: 'سلاسل CT/MR، قناع الخصوصية، زاوية Cobb وإحصائيات ROI، والـ MPR.',
    durationLabel: '1:15',
    remoteUrl: `${RELEASE_BASE}/07-dicom-mpr.webm`,
    suggestedFileName: '07-dicom-mpr.webm',
  },
  {
    id: 'demo-smartboard',
    tourId: 'smartboard',
    titleEn: '08. Smart Board Lecture, Reach Dock & Audience',
    titleAr: '08. السبورة الذكية وشاشة المحاضر والجمهور',
    summaryEn: 'Touch modes, Touch Lock, palm rejection, Interactive Smart Board vs. Passive Projector.',
    summaryAr: 'أوضاع اللمس، قفل اللمس، وفصل شاشة السبورة التفاعلية عن بروجكتور الجمهور.',
    durationLabel: '1:00',
    remoteUrl: `${RELEASE_BASE}/08-smartboard-audience.webm`,
    suggestedFileName: '08-smartboard-audience.webm',
  },
];

/**
 * Only permit official HTTPS GitHub Release origins for on-demand demo downloads.
 * Rejects http:, file:, javascript:, data:, and arbitrary hosts.
 */
export function isTrustedOnboardingVideoUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com') {
      return parsed.pathname.startsWith('/sasagaber0-afk/MyRebo/releases/download/');
    }
    if (host === 'objects.githubusercontent.com' || host === 'release-assets.githubusercontent.com') {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isSupportedOnboardingVideoBlob(fileName: string, mimeType: string): boolean {
  const lowerName = fileName.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  const validExt = /\.(webm|mp4|mov|m4v)$/.test(lowerName);
  const validMime =
    lowerMime.startsWith('video/webm') ||
    lowerMime.startsWith('video/mp4') ||
    lowerMime.startsWith('video/quicktime') ||
    lowerMime === '';
  return validExt || (lowerMime.startsWith('video/') && validMime);
}

function openVideoDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(ONBOARDING_VIDEO_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(ONBOARDING_VIDEO_STORE_NAME)) {
          db.createObjectStore(ONBOARDING_VIDEO_STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function listCachedVideoMeta(): Promise<Record<string, CachedVideoMeta>> {
  const db = await openVideoDb();
  if (!db) return {};
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ONBOARDING_VIDEO_STORE_NAME, 'readonly');
      const store = tx.objectStore(ONBOARDING_VIDEO_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const out: Record<string, CachedVideoMeta> = {};
        const items = Array.isArray(req.result) ? (req.result as StoredVideoRecord[]) : [];
        for (const item of items) {
          if (!item || typeof item.id !== 'string') continue;
          out[item.id] = {
            id: item.id,
            fileName: item.fileName,
            mimeType: item.mimeType,
            byteLength: item.byteLength,
            cachedAt: item.cachedAt,
          };
        }
        resolve(out);
      };
      req.onerror = () => resolve({});
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve({});
    }
  });
}

export async function saveCachedVideo(
  videoId: string,
  blob: Blob,
  fileName: string
): Promise<{ ok: true; meta: CachedVideoMeta } | { ok: false; error: string }> {
  if (blob.size <= 0) {
    return { ok: false, error: 'Selected video clip is empty.' };
  }
  if (blob.size > MAX_SINGLE_VIDEO_BYTES) {
    return {
      ok: false,
      error: `Clip exceeds ${(MAX_SINGLE_VIDEO_BYTES / (1024 * 1024)).toFixed(0)} MB per-clip cache limit.`,
    };
  }
  if (!isSupportedOnboardingVideoBlob(fileName, blob.type)) {
    return { ok: false, error: 'Unsupported video format. Please select an MP4, WebM, MOV, or M4V clip.' };
  }

  const db = await openVideoDb();
  if (!db) {
    return { ok: false, error: 'Offline video cache (IndexedDB) is unavailable in this environment.' };
  }

  const existing = await listCachedVideoMeta();
  const otherBytes = Object.values(existing)
    .filter((m) => m.id !== videoId)
    .reduce((acc, m) => acc + m.byteLength, 0);
  if (otherBytes + blob.size > MAX_TOTAL_CACHE_BYTES) {
    db.close();
    return {
      ok: false,
      error: `Total onboarding video cache limit (${(MAX_TOTAL_CACHE_BYTES / (1024 * 1024)).toFixed(0)} MB) reached. Remove an old clip first.`,
    };
  }

  const record: StoredVideoRecord = {
    id: videoId,
    fileName,
    mimeType: blob.type || 'video/webm',
    byteLength: blob.size,
    cachedAt: Date.now(),
    blob,
  };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ONBOARDING_VIDEO_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ONBOARDING_VIDEO_STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => {
        const { blob: _ignored, ...meta } = record;
        resolve({ ok: true, meta });
      };
      req.onerror = () => resolve({ ok: false, error: 'Failed to store demo clip in local cache.' });
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve({ ok: false, error: 'Failed to store demo clip in local cache.' });
    }
  });
}

export async function loadCachedVideoBlob(videoId: string): Promise<Blob | null> {
  const db = await openVideoDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ONBOARDING_VIDEO_STORE_NAME, 'readonly');
      const store = tx.objectStore(ONBOARDING_VIDEO_STORE_NAME);
      const req = store.get(videoId);
      req.onsuccess = () => {
        const rec = req.result as StoredVideoRecord | undefined;
        resolve(rec?.blob instanceof Blob ? rec.blob : null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function deleteCachedVideo(videoId: string): Promise<boolean> {
  const db = await openVideoDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ONBOARDING_VIDEO_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ONBOARDING_VIDEO_STORE_NAME);
      const req = store.delete(videoId);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function clearAllCachedVideos(): Promise<boolean> {
  const db = await openVideoDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ONBOARDING_VIDEO_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ONBOARDING_VIDEO_STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve(false);
    }
  });
}
