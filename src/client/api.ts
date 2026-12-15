export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function request<T>(path: string, method = 'GET', input?: unknown, signal?: AbortSignal): Promise<T> {
  const unavailable = 'El servicio del portal no está disponible por el momento.';
  let response: Response;
  try {
    const upload = input instanceof Blob;
    response = await fetch(`/api${path}`, {
      method, signal, cache: 'no-store',
      ...(method !== 'GET' && {
        headers: { 'content-type': upload ? 'application/octet-stream' : 'application/json' },
        body: upload ? input : JSON.stringify(input ?? {}),
      }),
    });
  } catch (error) {
    if (wasAborted(error)) throw error;
    throw new ApiError(503, unavailable);
  }
  const value = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, typeof value?.error === 'string' ? value.error : unavailable);
  if (value === null) throw new ApiError(503, unavailable);
  return value as T;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'El portal no pudo completar la solicitud.';
}

export function wasAborted(error: unknown) {
  return error instanceof Error && error.name === 'AbortError';
}
