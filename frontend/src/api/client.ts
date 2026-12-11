const TOKEN_KEY = 'wms.token'

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
}

/** API エラー。サーバーの Problem Details（detail と項目ごとの errors）を持つ。 */
export class ApiError extends Error {
  readonly status: number
  readonly fieldErrors: Record<string, string>

  constructor(status: number, message: string, fieldErrors: Record<string, string> = {}) {
    super(message)
    this.status = status
    this.fieldErrors = fieldErrors
  }
}

/** 認証切れ（401）時に呼ばれる。AuthProvider が登録する。 */
let onUnauthorized: () => void = () => {}
export const setUnauthorizedHandler = (handler: () => void) => {
  onUnauthorized = handler
}

type Query = Record<string, string | number | boolean | undefined | null>

/** クエリ文字列を作る。undefined / null / 空文字の項目は付けない。 */
export function toQuery(params: Query): string {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v))
  }
  const s = qs.toString()
  return s ? `?${s}` : ''
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const token = tokenStore.get()
  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  const res = await fetch(`/api${path}`, { ...init, headers })

  if (!res.ok) {
    const problem = await res.json().catch(() => null)
    if (res.status === 401 && token) {
      onUnauthorized()
    }
    throw new ApiError(
      res.status,
      problem?.detail ?? problem?.title ?? `エラーが発生しました (${res.status})`,
      problem?.errors ?? {},
    )
  }
  if (res.status === 204) {
    return undefined as T
  }
  return res.json() as Promise<T>
}
