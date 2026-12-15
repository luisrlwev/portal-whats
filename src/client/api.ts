export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function request<T>(path: string, method = 'GET', input?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, signal, cache: 'no-store',
    ...(method !== 'GET' && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(input ?? {}) }),
  });
  const value = await response.json();
  if (!response.ok) throw new ApiError(response.status, value.error ?? 'El portal no pudo completar la solicitud.');
  return value as T;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'El portal no pudo completar la solicitud.';
}

export function wasAborted(error: unknown) {
  return error instanceof Error && error.name === 'AbortError';
}
