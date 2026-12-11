import { api, toQuery } from './client'
import type { Page } from './types'

export type { Page }

/** マスタ共通の項目 */
export interface MasterRecord {
  id: number
  code: string
  active: boolean
  version: number
  updatedAt: string
}

export interface Item extends MasterRecord {
  name: string
  janCode: string | null
  unit: string
  safetyStock: number
}

export interface Location extends MasterRecord {
  zone: string
  description: string | null
}

export type PartnerType = 'SUPPLIER' | 'CUSTOMER'

export const PARTNER_TYPE_LABEL: Record<PartnerType, string> = {
  SUPPLIER: '仕入先',
  CUSTOMER: '出荷先',
}

export interface Partner extends MasterRecord {
  name: string
  partnerType: PartnerType
  phone: string | null
  address: string | null
}

/** /api/{resource} に対する一覧・登録・更新。 */
export function masterApi<T extends MasterRecord>(resource: string) {
  return {
    list: (params: Record<string, string | number | boolean | undefined>) =>
      api<Page<T>>(`/${resource}${toQuery(params)}`),
    create: (body: object) => api<T>(`/${resource}`, { method: 'POST', body: JSON.stringify(body) }),
    update: (id: number, body: object) => api<T>(`/${resource}/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  }
}

export const fetchZones = () => api<string[]>('/locations/zones')
