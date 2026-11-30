import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import {
  PipelineError,
  type HyperFramesRenderer,
  type LlmGenerationRequest,
  type LlmGenerationResult,
  type LlmProviderAdapter,
  type RenderResult,
} from './pipeline.js';

const execFileAsync = promisify(execFile);

/**
 * Extracts HyperFrames project files from an LLM response.
 * Supports JSON `{ files: { "index.html": "..." } }` or fenced ```html blocks.
 */
export function parseHyperFramesResponse(rawOutput: string): Record<string, string> {
  const trimmed = rawOutput.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { files?: Record<string, unknown> };
      if (parsed.files && typeof parsed.files === 'object') {
        const files: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed.files)) {
          if (typeof v === 'string') files[k] = v;
        }
        if (Object.keys(files).length > 0) return files;
      }
    } catch {
      // fall through to fenced block extraction
    }
  }

  const htmlMatch = trimmed.match(/```html\s*([\s\S]*?)```/i);
  if (htmlMatch?.[1]) {
    return { 'index.html': htmlMatch[1].trim() };
  }

  if (trimmed.includes('<html') || trimmed.includes('<!DOCTYPE html')) {
    return { 'index.html': trimmed };
  }

  throw new PipelineError('validation', 'permanent', 'Could not parse HyperFrames HTML/project files from LLM output');
}

export class OpenRouterLlmAdapter implements LlmProviderAdapter {
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl = 'https://openrouter.ai/api/v1',
  ) {}

  async generateHyperFramesSource(req: LlmGenerationRequest): Promise<LlmGenerationResult> {
    if (!this.apiKey) {
      throw new PipelineError('generating', 'permanent', 'OPENROUTER_API_KEY is not configured');
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: req.apiModelId,
        seed: req.seed,
        messages: [
          {
            role: 'system',
            content:
              'You are an expert mathematical animator using HyperFrames. Output a self-contained HyperFrames HTML project (either JSON {"files":{"index.html":"..."}} or a single ```html code block) with no external network dependencies.',
          },
          { role: 'user', content: req.promptText },
        ],
      }),
      signal: AbortSignal.timeout(90_000),
    });

    if (res.status === 429 || res.status >= 500) {
      throw new PipelineError('generating', 'transient', `LLM API transient error (${res.status})`);
    }
    if (!res.ok) {
      throw new PipelineError('generating', 'permanent', `LLM API error (${res.status})`);
    }

    const json = (await res.json()) as {
      id?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number };
    };
    const content = json.choices?.[0]?.message?.content ?? '';
    const files = parseHyperFramesResponse(content);

    return {
      rawOutput: content,
      files,
      providerRequestId: json.id,
      tokenUsage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens ?? 0,
            completionTokens: json.usage.completion_tokens ?? 0,
            totalTokens: json.usage.total_tokens ?? 0,
          }
        : undefined,
      costUsd: typeof json.usage?.cost === 'number' ? json.usage.cost : 0,
    };
  }
}

export class HyperFramesCliRenderer implements HyperFramesRenderer {
  constructor(
    private readonly hyperframesBin = 'hyperframes',
    private readonly ffprobeBin = 'ffprobe',
  ) {}

  async lintAndRender(workDir: string, outputMp4Path: string, _renderProfileVersion: string): Promise<RenderResult> {
    // Sanitized environment: never pass API keys or secrets into untrusted rendering subprocesses
    const safeEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      NODE_ENV: 'production',
    };

    try {
      await execFileAsync(this.hyperframesBin, ['lint', workDir], {
        cwd: workDir,
        env: safeEnv,
        timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
      });

      await execFileAsync(
        this.hyperframesBin,
        ['render', workDir, '--output', outputMp4Path, '--width', '1920', '--height', '1080', '--fps', '30'],
        {
          cwd: workDir,
          env: safeEnv,
          timeout: 180_000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new PipelineError('rendering', 'transient', `HyperFrames CLI failed: ${msg}`);
    }

    if (!fs.existsSync(outputMp4Path)) {
      throw new PipelineError('rendering', 'permanent', 'Rendered MP4 file was not produced');
    }

    let durationMs = 15000;
    let width = 1920;
    let height = 1080;
    let fps = 30;

    try {
      const { stdout } = await execFileAsync(
        this.ffprobeBin,
        ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', outputMp4Path],
        { env: safeEnv, timeout: 15_000 },
      );
      const probe = JSON.parse(stdout) as {
        format?: { duration?: string };
        streams?: Array<{ codec_type?: string; width?: number; height?: number; r_frame_rate?: string }>;
      };
      const vStream = probe.streams?.find((s) => s.codec_type === 'video');
      if (vStream?.width) width = vStream.width;
      if (vStream?.height) height = vStream.height;
      if (probe.format?.duration) {
        durationMs = Math.round(Number(probe.format.duration) * 1000);
      }
      if (vStream?.r_frame_rate && vStream.r_frame_rate.includes('/')) {
        const [num, den] = vStream.r_frame_rate.split('/').map(Number);
        if (num && den) fps = Math.round(num / den);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new PipelineError('rendering', 'permanent', `Media validation (ffprobe) failed: ${msg}`);
    }

    const fileBuf = fs.readFileSync(outputMp4Path);
    const sha256 = crypto.createHash('sha256').update(fileBuf).digest('hex');

    return { durationMs, width, height, fps, sha256 };
  }
}
