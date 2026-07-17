/**
 * Shared operation result model.
 *
 * Every modifying operation in the toolkit returns an OperationResult so that
 * agents receive structured output, warnings, and a machine-readable manifest
 * rather than an opaque file.
 */

export interface OperationManifestEntry {
  type: string;
  [key: string]: unknown;
}

export interface OperationResult<T = Record<string, unknown>> {
  ok: boolean;
  operation: string;
  input: string[];
  output?: string;
  summary: string;
  warnings: string[];
  data?: T;
  manifest: {
    operations: OperationManifestEntry[];
    engine: string[];
    startedAt: string;
    durationMs: number;
  };
  error?: string;
}

export class OpError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'OP_ERROR',
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'OpError';
  }
}

export class ResultBuilder {
  private warnings: string[] = [];
  private engines = new Set<string>();
  private ops: OperationManifestEntry[] = [];
  private started = Date.now();

  constructor(
    private operation: string,
    private input: string[],
  ) {}

  warn(message: string): this {
    if (!this.warnings.includes(message)) this.warnings.push(message);
    return this;
  }

  engine(name: string): this {
    this.engines.add(name);
    return this;
  }

  step(entry: OperationManifestEntry): this {
    this.ops.push(entry);
    return this;
  }

  get warningList(): string[] {
    return this.warnings;
  }

  done<T = Record<string, unknown>>(output: string | undefined, summary: string, data?: T): OperationResult<T> {
    return {
      ok: true,
      operation: this.operation,
      input: this.input,
      output,
      summary,
      warnings: this.warnings,
      data,
      manifest: {
        operations: this.ops,
        engine: [...this.engines],
        startedAt: new Date(this.started).toISOString(),
        durationMs: Date.now() - this.started,
      },
    };
  }

  fail(error: unknown): OperationResult {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      operation: this.operation,
      input: this.input,
      summary: `Operation failed: ${message}`,
      warnings: this.warnings,
      manifest: {
        operations: this.ops,
        engine: [...this.engines],
        startedAt: new Date(this.started).toISOString(),
        durationMs: Date.now() - this.started,
      },
      error: message,
    };
  }
}
