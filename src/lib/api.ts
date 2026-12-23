// Small helper for the forms: POST JSON and get back either the data or the standard error shape.
export type ApiError = { code: string; message: string; fields: Record<string, string> };
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export async function postJson<T = unknown>(url: string, body?: unknown): Promise<ApiResult<T>> {
  return sendJson<T>("POST", url, body ?? {});
}

/** Same as postJson for any method (PATCH, DELETE ...). */
export async function sendJson<T = unknown>(method: string, url: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.ok) {
      const data = res.status === 204 ? undefined : await res.json();
      return { ok: true, data: data as T };
    }
    const json = (await res.json().catch(() => null)) as { error?: ApiError } | null;
    return {
      ok: false,
      error: json?.error ?? { code: "internal", message: "Something went wrong. Try again.", fields: {} },
    };
  } catch {
    return {
      ok: false,
      error: { code: "network", message: "Could not reach the server. Check your connection.", fields: {} },
    };
  }
}
