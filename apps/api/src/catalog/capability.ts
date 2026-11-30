import type { CapabilityStatus } from '@hma/shared';

export interface CapabilityCheckInput {
  canonicalModelId: string;
  apiModelId: string;
  inputModalities: string[];
  outputModalities: string[];
}

export interface CapabilityCheckResult {
  status: CapabilityStatus;
  error?: string;
}

export interface CapabilityChecker {
  check(input: CapabilityCheckInput): Promise<CapabilityCheckResult>;
}

export function isTextCodeCapableModalities(inputModalities: string[], outputModalities: string[]): boolean {
  const hasTextIn = inputModalities.some((m) => m.toLowerCase() === 'text');
  const hasTextOut = outputModalities.some((m) => m.toLowerCase() === 'text');
  const isEmbeddingOnly = outputModalities.some((m) => m.toLowerCase().includes('embedding'));
  return hasTextIn && hasTextOut && !isEmbeddingOnly;
}

/**
 * Lightweight capability checker that validates modality compatibility and optionally
 * runs a low-cost code-generation probe via an injected LLM probe function.
 */
export class DefaultCapabilityChecker implements CapabilityChecker {
  constructor(
    private readonly probeFn?: (apiModelId: string) => Promise<{ ok: boolean; transient?: boolean; error?: string }>,
  ) {}

  async check(input: CapabilityCheckInput): Promise<CapabilityCheckResult> {
    if (!isTextCodeCapableModalities(input.inputModalities, input.outputModalities)) {
      return {
        status: 'failed',
        error: `Incompatible modalities (in=${input.inputModalities.join(',')}, out=${input.outputModalities.join(',')})`,
      };
    }

    if (!this.probeFn) {
      // When no live probe is configured, keep unchecked or rely on explicit probe runs
      return { status: 'unchecked' };
    }

    try {
      const res = await this.probeFn(input.apiModelId);
      if (res.ok) return { status: 'passed' };
      if (res.transient) {
        return { status: 'temporarily_unavailable', error: res.error ?? 'Transient provider error' };
      }
      return { status: 'failed', error: res.error ?? 'Capability probe failed' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = /429|5\d\d|timeout|ECONNRESET|ETIMEDOUT/i.test(msg);
      return {
        status: isTransient ? 'temporarily_unavailable' : 'failed',
        error: msg,
      };
    }
  }
}
