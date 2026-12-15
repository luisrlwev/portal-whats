// Use only messages written by the application, never raw driver errors or environment values.
export class PortalSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortalSetupError';
  }
}

export function startupDiagnostic(error: unknown, stage: string): string {
  if (error instanceof PortalSetupError) return `${stage}. ${error.message}`;
  if (error instanceof AggregateError) {
    return error.errors.length ? startupDiagnostic(error.errors[0], stage) : stage;
  }
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  if (typeof code === 'string' && /^[A-Z0-9_]{3,48}$/.test(code)) return `${stage} [${code}]`;
  if (error instanceof Error && error.cause instanceof Error && error.cause !== error) {
    const causeCode = 'code' in error.cause ? error.cause.code : undefined;
    if (typeof causeCode === 'string' && /^[A-Z0-9_]{3,48}$/.test(causeCode)) return `${stage} [${causeCode}]`;
  }
  if (error instanceof Error && /timeout|timed out/i.test(error.message)) return `${stage} [TIMEOUT]`;
  return `${stage}. Error sin código.`;
}
