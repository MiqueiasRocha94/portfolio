export type ApiFetchOptions = RequestInit & { baseUrl?: string };

/** Chamada que falhou (método e URL), para o diagnóstico de erro. */
export type HttpRequestInfo = { method: string; url: string };

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: unknown,
    message: string,
    /** Headers da resposta de erro (ex.: `DPoP-Nonce`, `WWW-Authenticate`). */
    public readonly headers?: Headers,
    /** Chamada que recebeu a resposta de erro. */
    public readonly request?: HttpRequestInfo,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * Chamada sem resposta do servidor (`fetch` rejeitou: sem conexão, CORS, DNS, TLS, servidor fora). Guarda a chamada
 * para o diagnóstico de erro; a mensagem é a do navegador (ex.: "Failed to fetch").
 */
export class NetworkError extends Error {
  constructor(
    message: string,
    public readonly request: HttpRequestInfo,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "NetworkError";
  }
}

export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error("Nao foi possivel concluir a operacao.");
}

export function isServerError(error: unknown): error is HttpError {
  return error instanceof HttpError && error.status >= 500;
}

export async function apiFetch(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { baseUrl = "", ...init } = options;
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && typeof init.body === "string") {
    headers.set("Content-Type", "application/json");
  }
  const url = `${baseUrl}${path}`;
  const method = init.method ?? "GET";
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers });
  } catch (error) {
    // Cancelamento é do chamador, não falha de rede.
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new NetworkError(error instanceof Error ? error.message : String(error), { method, url }, error);
  }
  if (!response.ok) {
    const text = await response.text();
    let payload: unknown = text;
    try { payload = JSON.parse(text); } catch { /* A resposta pode nao ser JSON. */ }
    const detail = payload && typeof payload === "object" ? payload as Record<string, unknown> : null;
    const message = typeof detail?.message === "string" ? detail.message
      : typeof detail?.detail === "string" ? detail.detail
      : `Falha na requisicao (HTTP ${response.status}).`;
    throw new HttpError(response.status, payload, message, response.headers, { method, url });
  }
  return response;
}
