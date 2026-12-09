export type DiagnosticIncidentKind =
  | 'renderer-stall'
  | 'renderer-unresponsive'
  | 'main-event-loop-stall'
  | 'render-process-gone'
  | 'child-process-gone'
  | 'worker-saturation'
  | 'manual-mark';

export type DiagnosticSeverity = 'warn' | 'severe' | 'p1';

export interface DiagnosticHeartbeatPayload {
  windowRole: 'studio' | 'audience';
  sentAtMs: number;
  rafP95Ms: number;
  rafMaxMs: number;
  longTaskCount50Ms: number;
  longTaskCount250Ms: number;
  longTaskCount1000Ms: number;
  pointerEventCount: number;
  lastAutosaveMs: number;
  lastSlideNavLatencyMs?: number;
  activeFormat?: string | null;
  slideCount?: number;
  activeSlideIndex?: number;
  dicomStoreBytes?: number;
  dicomRawBytes?: number;
  workerQueued?: number;
  workerActive?: number;
  thumbnailQueueDepth?: number;
}

export interface DiagnosticSlowIpcRecord {
  channel: string;
  durationMs: number;
  atMs: number;
}

export interface DiagnosticRingSample {
  timestampMs: number;
  mainLoopP95Ms: number;
  mainLoopMaxMs: number;
  eluUtilization: number;
  mainRssMb: number;
  mainHeapUsedMb: number;
  browserWindowCount: number;
  slowIpcCount: number;
  lastHeartbeatAgeMs: number | null;
  heartbeatAgesMs?: Partial<Record<'studio' | 'audience', number>>;
  renderer?: {
    windowRole: 'studio' | 'audience';
    rafP95Ms: number;
    rafMaxMs: number;
    longTaskCount50Ms: number;
    longTaskCount250Ms: number;
    longTaskCount1000Ms: number;
    pointerEventCount: number;
    lastAutosaveMs: number;
    lastSlideNavLatencyMs?: number;
    activeFormat?: string | null;
    slideCount?: number;
    activeSlideIndex?: number;
    dicomStoreBytes?: number;
    dicomRawBytes?: number;
    workerQueued?: number;
    workerActive?: number;
    thumbnailQueueDepth?: number;
  };
  renderers?: Partial<Record<'studio' | 'audience', NonNullable<DiagnosticRingSample['renderer']>>>;
}

export interface DiagnosticIncident {
  incidentId: string;
  kind: DiagnosticIncidentKind;
  severity: DiagnosticSeverity;
  windowRole?: 'studio' | 'audience';
  startedAtMs: number;
  detectedAtMs: number;
  recoveredAtMs: number | null;
  durationMs: number | null;
  summary: string;
  gpuStatus: string;
  preIncidentSamples: DiagnosticRingSample[];
  postRecoverySamples: DiagnosticRingSample[];
  slowIpcOps: DiagnosticSlowIpcRecord[];
}

export interface DiagnosticStatusSnapshot {
  enabled: boolean;
  sessionId: string;
  startedAtMs: number;
  diagnosticsDir: string;
  sampleCount: number;
  incidentCount: number;
  lastHeartbeatAgeMs: number | null;
  lastHeartbeatAgesByRole?: Partial<Record<'studio' | 'audience', number>>;
  gpuStatus: string;
}

export interface DiagnosticBundle {
  schemaVersion: 1;
  sessionId: string;
  appVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  startedAtMs: number;
  exportedAtMs: number;
  gpuStatus: string;
  recentSamples: DiagnosticRingSample[];
  incidents: DiagnosticIncident[];
  slowIpcOps: DiagnosticSlowIpcRecord[];
}

export interface DiagnosticExportResult {
  ok: boolean;
  filePath?: string;
  incidentCount: number;
  sampleCount: number;
  redacted: true;
  message?: string;
}

export class DiagnosticRingBuffer<T> {
  private readonly items: T[] = [];
  private readonly maxItems: number;

  constructor(maxItems = 240) {
    this.maxItems = Math.max(1, Math.floor(maxItems));
  }

  public push(item: T): void {
    if (this.items.length >= this.maxItems) {
      this.items.shift();
    }
    this.items.push(item);
  }

  public getAll(): T[] {
    return [...this.items];
  }

  public sliceLast(count: number): T[] {
    if (count <= 0) return [];
    return this.items.slice(-Math.min(this.items.length, Math.floor(count)));
  }

  public clear(): void {
    this.items.length = 0;
  }

  public get length(): number {
    return this.items.length;
  }
}

export function classifyStallSeverity(durationMs: number): DiagnosticSeverity {
  if (durationMs >= 20000) return 'p1';
  if (durationMs >= 5000) return 'severe';
  return 'warn';
}

export function redactSensitiveText(input: string): string {
  return String(input ?? '')
    .replace(/\\\\[^\\/\s"']+\\[^\\/\s"']+(?:\\[^\s"'),;\]]*)?/g, '\\\\<redacted-unc>')
    .replace(/(?<![A-Za-z]:)\/\/[^/\\\s"']+\/[^/\\\s"']+(?:\/[^\s"'),;\]]*)?/g, '\\\\<redacted-unc>')
    .replace(/\/Users\/[^/\\\s"'),;]+/g, '/Users/<user>')
    .replace(/\/home\/[^/\\\s"'),;]+/g, '/home/<user>')
    .replace(/\/Volumes\/[^/\\\s"'),;]+/g, '/Volumes/<redacted-vol>')
    .replace(/([A-Za-z]:)?\\Users\\[^\\/\s"'),;]+/g, '$1\\Users\\<user>')
    .replace(/([A-Za-z]:)?\/Users\/[^/\\\s"'),;]+/g, '$1/Users/<user>')
    .replace(/\b([A-Za-z]):\\(?!Users\\)[^\s"'),;\]]+/g, '$1:\\<redacted-path>')
    .replace(/\b([A-Za-z]):\/(?!Users\/)[^\s"'),;\]]+/g, '$1:/<redacted-path>')
    .replace(
      /[^\s"'/\\]+\.(?:pptx|ppsx|pptm|ppt|pdf|dcm|dicom|ima|sfsession|mp4|mov|webm|m4v|wav|mp3)(?=$|[\s"'`,;):\]])/gi,
      '<redacted-file>'
    );
}

const FORBIDDEN_TELEMETRY_KEYS_LOWER = new Set([
  'base64',
  'documentjson',
  'sessionjson',
  'patientname',
  'patientid',
  'patientbirthdate',
  'patientsex',
  'patientage',
  'mrn',
  'accessionnumber',
  'studydescription',
  'seriesdescription',
  'institutionname',
  'referringphysician',
  'dicomtags',
  'bytes',
  'filepath',
  'canonicalpath',
  'filename',
  'rawtext',
  'slidetext',
  'title',
  'doctitle',
  'slidetitle',
]);

export function sanitizeDiagnosticValue<T>(val: T): T {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    return redactSensitiveText(val).slice(0, 1024) as unknown as T;
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeDiagnosticValue(item)) as unknown as T;
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const lowerKey = k.toLowerCase();
      if (FORBIDDEN_TELEMETRY_KEYS_LOWER.has(lowerKey)) {
        if (lowerKey === 'filepath' && typeof v === 'string') {
          out[k] = '<redacted-path>';
        }
        continue;
      }
      out[k] = sanitizeDiagnosticValue(v);
    }
    return out as T;
  }
  return val;
}
