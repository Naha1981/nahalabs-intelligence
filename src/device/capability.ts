import { IntelligenceError } from '../types.js';

export interface DeviceInfo {
  platform: 'android' | 'ios' | 'web' | 'node';
  totalRamBytes: number;
  freeStorageBytes: number;
  cpuCores: number;
  abis?: string[];
}

export type DeviceTier = 'unsupported' | 'entry' | 'mid' | 'high';

export interface DeviceCapability {
  tier: DeviceTier;
  /** Largest model file the device should load, leaving room for the app and the OS. */
  maxModelBytes: number;
  notes: string[];
}

const GB = 1024 ** 3;

/** Rule of thumb: a Q4 GGUF file should use at most about a third of RAM. Test on real hardware before promising speed. */
export function detectCapability(d: DeviceInfo): DeviceCapability {
  const notes: string[] = [];
  if (d.platform === 'android' && d.abis && !d.abis.includes('arm64-v8a') && !d.abis.includes('x86_64')) {
    return { tier: 'unsupported', maxModelBytes: 0, notes: ['No 64-bit CPU. On-device models need arm64-v8a or x86_64.'] };
  }
  if (d.totalRamBytes < 3 * GB) {
    return { tier: 'unsupported', maxModelBytes: 0, notes: ['Under 3 GB RAM. Use the cloud path or a smaller model.'] };
  }
  let tier: DeviceTier = d.totalRamBytes < 6 * GB ? 'entry' : d.totalRamBytes < 10 * GB ? 'mid' : 'high';
  if (d.cpuCores < 6 && tier !== 'entry') {
    tier = 'entry';
    notes.push('Fewer than 6 CPU cores: treated as entry tier.');
  }
  const maxModelBytes = Math.min(Math.floor(d.totalRamBytes / 3), Math.max(0, d.freeStorageBytes - 1 * GB));
  if (d.freeStorageBytes < 2 * GB) notes.push('Under 2 GB free storage: downloads will be limited.');
  if (tier === 'entry') notes.push('Entry tier: expect slow CPU replies. Prefer the smallest model.');
  return { tier, maxModelBytes, notes };
}

export interface CatalogueModel {
  id: string;
  name: string;
  file: string;
  sizeBytes: number;
  params: string;
  licence: string;
  /** true only when someone read the model's licence text and found commercial use allowed. */
  commercialOk: boolean;
  licenceVerified: boolean;
  licenceUrl: string;
  minTier: Exclude<DeviceTier, 'unsupported'>;
}

/**
 * Starter catalogue. A model is only offered for commercial products when its licence has been read and verified.
 * Add a model here only after reading its licence text.
 */
export const MODEL_CATALOGUE: CatalogueModel[] = [
  {
    id: 'qwen2.5-1.5b-instruct-q4_k_m',
    name: 'Qwen2.5 1.5B Instruct (Q4_K_M)',
    file: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
    sizeBytes: 1_120_000_000,
    params: '1.5B',
    licence: 'Apache-2.0',
    commercialOk: true,
    licenceVerified: true,
    licenceUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/blob/main/LICENSE',
    minTier: 'entry',
  },
  {
    id: 'qwen2.5-3b-instruct-q4_k_m',
    name: 'Qwen2.5 3B Instruct (Q4_K_M)',
    file: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    sizeBytes: 2_100_000_000,
    params: '3B',
    licence: 'Qwen Research (not read yet)',
    commercialOk: false,
    licenceVerified: false,
    licenceUrl: 'https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF',
    minTier: 'mid',
  },
];

const TIER_RANK: Record<DeviceTier, number> = { unsupported: 0, entry: 1, mid: 2, high: 3 };

/** Largest verified model the device can run. Throws when none fits, so callers fall back to cloud or a message. */
export function selectModel(
  cap: DeviceCapability,
  opts: { commercial: boolean; catalogue?: CatalogueModel[] } = { commercial: true },
): CatalogueModel {
  const catalogue = opts.catalogue ?? MODEL_CATALOGUE;
  const fits = catalogue
    .filter((m) => TIER_RANK[cap.tier] >= TIER_RANK[m.minTier] && m.sizeBytes <= cap.maxModelBytes)
    .filter((m) => !opts.commercial || (m.commercialOk && m.licenceVerified))
    .sort((a, b) => b.sizeBytes - a.sizeBytes);
  const pick = fits[0];
  if (!pick) {
    throw new IntelligenceError('LICENCE', 'No verified model fits this device. Use the cloud path or free up storage.');
  }
  return pick;
}
