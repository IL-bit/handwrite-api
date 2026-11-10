export class CompilationError extends Error {
  constructor(
    readonly code: string,
    readonly sourceReference?: string,
    readonly retryable = false,
  ) {
    super(code);
    this.name = 'CompilationError';
  }
}
