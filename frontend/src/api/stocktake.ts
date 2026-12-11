import { api, toQuery } from './client'
import type { Page } from './types'

export type StocktakeStatus = 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'

export const STOCKTAKE_STATUS: Record<StocktakeStatus, { label: string; color: string }> = {
  IN_PROGRESS: { label: '棚卸中', color: 'processing' },
  COMPLETED: { label: '確定', color: 'green' },
  CANCELLED: { label: '取消', color: 'default' },
}

export interface StocktakeSummary {
  id: number
  stocktakeNo: string
  zone: string | null
  status: StocktakeStatus
  lineCount: number
  countedCount: number
  diffCount: number
  createdBy: string
  createdAt: string
  completedAt: string | null
}

export interface StocktakeLine {
  id: number
  itemId: number
  itemCode: string
  itemName: string
  unit: string
  locationId: number
  locationCode: string
  zone: string
  bookQty: number
  countedQty: number | null
  countedBy: string | null
  countedAt: string | null
}

export interface StocktakeDetail {
  id: number
  stocktakeNo: string
  zone: string | null
  status: StocktakeStatus
  note: string | null
  createdBy: string
  createdAt: string
  completedBy: string | null
  completedAt: string | null
  lines: StocktakeLine[]
}

const post = (path: string) => api<StocktakeDetail>(path, { method: 'POST' })

export const stocktakeApi = {
  list: (filters: { status?: StocktakeStatus }, page: number, size: number) =>
    api<Page<StocktakeSummary>>(`/stocktakes${toQuery({ ...filters, page, size })}`),
  get: (id: number) => api<StocktakeDetail>(`/stocktakes/${id}`),
  create: (body: { zone?: string; note?: string }) =>
    api<StocktakeDetail>('/stocktakes', { method: 'POST', body: JSON.stringify(body) }),
  saveCounts: (id: number, lines: { lineId: number; countedQty: number | null }[]) =>
    api<StocktakeDetail>(`/stocktakes/${id}/counts`, { method: 'PUT', body: JSON.stringify({ lines }) }),
  complete: (id: number) => post(`/stocktakes/${id}/complete`),
  cancel: (id: number) => post(`/stocktakes/${id}/cancel`),
}
