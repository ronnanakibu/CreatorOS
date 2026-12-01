export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.name = 'ApiError';
  }
}

// Optional in-memory fallback token alongside durable HttpOnly cookie session.
// Never stored in localStorage or sessionStorage.
let memoryAccessToken: string | null = null;
let memoryCsrfToken: string | null = null;

function readViteApiBaseUrl(): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return env?.VITE_API_BASE_URL || '';
  } catch {
    return '';
  }
}

export function getApiBaseUrl(baseOverride?: string): string {
  const raw = (baseOverride !== undefined ? baseOverride : readViteApiBaseUrl()).trim();
  if (!raw) return '';
  return raw.replace(/\/+$/, '');
}

export function getApiOrigin(baseOverride?: string): string {
  const base = getApiBaseUrl(baseOverride);
  if (base) {
    return new URL(base).origin;
  }
  return typeof window !== 'undefined' ? window.location.origin : '';
}

export function buildApiUrl(path: string, baseOverride?: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const base = getApiBaseUrl(baseOverride);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const apiPath =
    normalizedPath === '/api/v1' || normalizedPath.startsWith('/api/v1/')
      ? normalizedPath
      : `/api/v1${normalizedPath}`;
  return base ? `${base}${apiPath}` : apiPath;
}

export function resolveApiUrl(urlOrPath: string, baseOverride?: string): string {
  if (/^https?:\/\//i.test(urlOrPath)) {
    return urlOrPath;
  }
  const base = getApiBaseUrl(baseOverride);
  const normalized = urlOrPath.startsWith('/') ? urlOrPath : `/${urlOrPath}`;
  return base ? `${base}${normalized}` : normalized;
}

export function setAccessToken(token: string | null): void {
  memoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return memoryAccessToken;
}

export function setCsrfToken(token: string | null): void {
  memoryCsrfToken = token;
}

export function getCsrfToken(): string | null {
  if (memoryCsrfToken) return memoryCsrfToken;
  if (typeof document !== 'undefined' && document.cookie) {
    const match = document.cookie
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith('creator_os_csrf='));
    if (match) {
      try {
        return decodeURIComponent(match.slice('creator_os_csrf='.length));
      } catch {
        return match.slice('creator_os_csrf='.length);
      }
    }
  }
  return null;
}

export async function ensureCsrfToken(): Promise<string | null> {
  const existing = getCsrfToken();
  if (existing) return existing;
  try {
    const res = await fetch(buildApiUrl('/auth/session'), {
      method: 'GET',
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { csrfToken?: string | null } | null;
    if (data?.csrfToken) {
      setCsrfToken(data.csrfToken);
      return data.csrfToken;
    }
  } catch {
    // ignore network errors while probing session CSRF
  }
  return null;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    headers?: Record<string, string>;
  } = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const isMutation = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
  const isPreAuthEndpoint =
    path === '/auth/login' || path === '/auth/register' || path === '/auth/demo';

  if (isMutation && !isPreAuthEndpoint && !getCsrfToken()) {
    await ensureCsrfToken();
  }

  const performFetch = async () => {
    const token = options.token !== undefined ? options.token : memoryAccessToken;
    const headers: Record<string, string> = {
      ...options.headers,
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (isMutation) {
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    return fetch(buildApiUrl(path), {
      method,
      credentials: 'include',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  };

  let res = await performFetch();
  let data = await res.json().catch(() => null);

  // Recover automatically once if server rotated/reissued CSRF cookie
  if (
    res.status === 403 &&
    isMutation &&
    !isPreAuthEndpoint &&
    data?.error?.code === 'CSRF_VERIFICATION_FAILED'
  ) {
    setCsrfToken(null);
    const refreshed = await ensureCsrfToken();
    if (refreshed) {
      res = await performFetch();
      data = await res.json().catch(() => null);
    }
  }

  if (!res.ok) {
    const errObj = data?.error;
    throw new ApiError(
      res.status,
      errObj?.code || 'REQUEST_FAILED',
      errObj?.message || `Request failed with status ${res.status}`,
      errObj?.details
    );
  }
  return data as T;
}

export async function uploadAssetWithProgress<T>(
  workspaceId: string,
  formData: FormData,
  onProgress: (percent: number) => void,
  signal?: AbortSignal
): Promise<T> {
  if (!getCsrfToken()) {
    await ensureCsrfToken();
  }

  const sendOnce = () =>
    new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', buildApiUrl(`/workspaces/${encodeURIComponent(workspaceId)}/assets/upload`));
      xhr.withCredentials = true;
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        xhr.setRequestHeader('X-CSRF-Token', csrfToken);
      }
      if (memoryAccessToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${memoryAccessToken}`);
      }
      if (signal) {
        signal.addEventListener('abort', () => {
          xhr.abort();
        });
      }
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        }
      };
      xhr.onload = () => {
        let parsed: { error?: { code?: string; message?: string } } | null = null;
        try {
          parsed = JSON.parse(xhr.responseText) as { error?: { code?: string; message?: string } };
        } catch {
          parsed = null;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(100);
          resolve(parsed as T);
        } else {
          const fallbackMsg =
            xhr.status === 413
              ? 'Ukuran video melewati batas upload server/proxy (maks 100-250 MB).'
              : `Upload gagal (${xhr.status}).`;
          reject(
            new ApiError(
              xhr.status,
              parsed?.error?.code || 'UPLOAD_FAILED',
              parsed?.error?.message || fallbackMsg
            )
          );
        }
      };
      xhr.onabort = () => {
        reject(new ApiError(0, 'UPLOAD_CANCELLED', 'Upload dibatalkan.'));
      };
      xhr.onerror = () => {
        reject(new ApiError(0, 'NETWORK_ERROR', 'Koneksi terputus saat mengunggah video.'));
      };
      xhr.send(formData);
    });

  try {
    return await sendOnce();
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.status === 403 &&
      err.code === 'CSRF_VERIFICATION_FAILED' &&
      !signal?.aborted
    ) {
      setCsrfToken(null);
      const refreshed = await ensureCsrfToken();
      if (refreshed) {
        return sendOnce();
      }
    }
    throw err;
  }
}

export async function downloadAuthenticatedBlob(
  path: string,
  fallbackFilename: string
): Promise<void> {
  const headers: Record<string, string> = {};
  if (memoryAccessToken) {
    headers.Authorization = `Bearer ${memoryAccessToken}`;
  }
  const res = await fetch(buildApiUrl(path), {
    credentials: 'include',
    headers,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(
      res.status,
      data?.error?.code || 'DOWNLOAD_FAILED',
      data?.error?.message || 'Could not download export file.'
    );
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match?.[1] || fallbackFilename;

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
