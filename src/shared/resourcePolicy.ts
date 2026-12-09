export type ResourceProfileTier = 'low' | 'mid' | 'high';

export interface ResourcePolicyInput {
  cpuCores: number;
  totalMemoryBytes: number;
  freeMemoryBytes?: number;
  activeDocCount?: number;
  profileOverride?: ResourceProfileTier | null;
}

export interface AdaptiveResourcePolicy {
  tier: ResourceProfileTier;
  source: 'override' | 'hardware';
  maxWorkers: number;
  maxDecodedBytes: number;
  maxRawBytes: number;
  maxRawBytesPerDoc: number;
  prefetchOffsets: number[];
  maxEnsureConcurrency: number;
  cpuCores: number;
  totalMemoryGb: number;
  freeMemoryGb: number;
}

const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;

export function parseResourceProfileOverride(raw?: string | null): ResourceProfileTier | null {
  const norm = String(raw ?? '').trim().toLowerCase();
  if (norm === 'low' || norm === 'mid' || norm === 'high') {
    return norm;
  }
  return null;
}

/**
 * Computes conservative, hardware-aware DICOM worker and memory cache limits
 * without degrading image fidelity, geometry validation, or fail-closed parser checks.
 */
export function resolveAdaptiveResourcePolicy(input: ResourcePolicyInput): AdaptiveResourcePolicy {
  const cpuCores = Math.max(1, Math.floor(Number.isFinite(input.cpuCores) && input.cpuCores > 0 ? input.cpuCores : 2));
  const totalMemoryBytes = Math.max(
    1 * GIB,
    Number.isFinite(input.totalMemoryBytes) && input.totalMemoryBytes > 0 ? input.totalMemoryBytes : 8 * GIB
  );
  const freeMemoryBytes = Math.max(
    0,
    Number.isFinite(input.freeMemoryBytes) ? Number(input.freeMemoryBytes) : totalMemoryBytes
  );
  const activeDocCount = Math.max(1, Math.floor(input.activeDocCount ?? 1));

  let tier: ResourceProfileTier;
  let source: 'override' | 'hardware' = 'hardware';

  if (input.profileOverride === 'low' || input.profileOverride === 'mid' || input.profileOverride === 'high') {
    tier = input.profileOverride;
    source = 'override';
  } else if (cpuCores <= 2 || totalMemoryBytes <= 8.5 * GIB || (freeMemoryBytes > 0 && freeMemoryBytes <= 1.25 * GIB)) {
    tier = 'low';
  } else if (cpuCores <= 4 || totalMemoryBytes <= 16.5 * GIB) {
    tier = 'mid';
  } else {
    tier = 'high';
  }

  let maxWorkers: number;
  let maxDecodedBytes: number;
  let maxRawBytes: number;
  let maxRawBytesPerDoc: number;
  let prefetchOffsets: number[];
  let maxEnsureConcurrency: number;

  if (tier === 'low') {
    maxWorkers = 1;
    maxDecodedBytes = 128 * MIB;
    maxRawBytes = 64 * MIB;
    maxRawBytesPerDoc = 32 * MIB;
    prefetchOffsets = [1];
    maxEnsureConcurrency = 2;
  } else if (tier === 'mid') {
    maxWorkers = 2;
    maxDecodedBytes = 256 * MIB;
    maxRawBytes = 128 * MIB;
    maxRawBytesPerDoc = activeDocCount >= 4 ? 32 * MIB : 64 * MIB;
    prefetchOffsets = [1, -1];
    maxEnsureConcurrency = 3;
  } else {
    maxWorkers = Math.min(4, Math.max(2, Math.floor(cpuCores / 2)));
    maxDecodedBytes = 256 * MIB;
    maxRawBytes = 128 * MIB;
    maxRawBytesPerDoc = activeDocCount >= 4 ? 48 * MIB : 64 * MIB;
    prefetchOffsets = [1, -1];
    maxEnsureConcurrency = 4;
  }

  return {
    tier,
    source,
    maxWorkers,
    maxDecodedBytes,
    maxRawBytes,
    maxRawBytesPerDoc,
    prefetchOffsets,
    maxEnsureConcurrency,
    cpuCores,
    totalMemoryGb: Math.round((totalMemoryBytes / GIB) * 100) / 100,
    freeMemoryGb: Math.round((freeMemoryBytes / GIB) * 100) / 100,
  };
}

/**
 * Applies memory pressure hysteresis so worker and LRU budgets do not oscillate
 * repeatedly when available RAM hovers around a tier boundary.
 */
export function evaluateResourcePolicyWithHysteresis(
  prevPolicy: AdaptiveResourcePolicy | null,
  input: ResourcePolicyInput
): AdaptiveResourcePolicy {
  const candidate = resolveAdaptiveResourcePolicy(input);
  if (!prevPolicy || candidate.source === 'override') {
    return candidate;
  }
  const freeMemoryBytes = Number.isFinite(input.freeMemoryBytes)
    ? Number(input.freeMemoryBytes)
    : input.totalMemoryBytes;

  // Step down immediately on critical memory pressure; require clear headroom (+1 GiB band) to step back up
  if (prevPolicy.tier === 'low' && candidate.tier !== 'low') {
    const recoverHeadroomBytes = 2.25 * GIB;
    if (freeMemoryBytes < recoverHeadroomBytes && candidate.cpuCores > 2 && candidate.totalMemoryGb > 8.5) {
      return resolveAdaptiveResourcePolicy({ ...input, profileOverride: 'low', freeMemoryBytes });
    }
  }
  return candidate;
}
