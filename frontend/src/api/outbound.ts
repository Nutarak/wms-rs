import { api, toQuery } from './client'
import type { Page } from './types'

export type OutboundStatus = 'ORDERED' | 'ALLOCATED' | 'SHIPPED' | 'CANCELLED'

export const OUTBOUND_STATUS: Record<OutboundStatus, { label: string; color: string }> = {
  ORDERED: { label: '出荷指示', color: 'blue' },
  ALLOCATED: { label: '引当済', color: 'orange' },
  SHIPPED: { label: '出荷済', color: 'green' },
  CANCELLED: { label: '取消', color: 'default' },
}

export interface OutboundSummary {
  id: number
  orderNo: string
  scheduledDate: string
  status: OutboundStatus
  customerCode: string
  customerName: string
  lineCount: number
  totalOrderedQty: number
  shippedAt: string | null
}

export interface OutboundLine {
  id: number
  lineNo: number
  itemId: number
  itemCode: string
  itemName: string
  unit: string
  orderedQty: number
}

/** ピッキングリストの 1 行 */
export interface Pick {
  lineId: number
  itemId: number
  itemCode: string
  itemName: string
  unit: string
  locationId: number
  locationCode: string
  zone: string
  qty: number
}

export interface OutboundDetail {
  id: number
  orderNo: string
  scheduledDate: string
  status: OutboundStatus
  customerId: number
  customerCode: string
  customerName: string
  note: string | null
  createdBy: string
  createdAt: string
  allocatedBy: string | null
  allocatedAt: string | null
  shippedBy: string | null
  shippedAt: string | null
  lines: OutboundLine[]
  picks: Pick[]
}

export interface OutboundFilters {
  keyword?: string
  status?: OutboundStatus
  dateFrom?: string
  dateTo?: string
}

export interface OutboundCreateRequest {
  customerId: number
  scheduledDate: string
  note?: string
  lines: { itemId: number; orderedQty: number }[]
}

const post = (path: string) => api<OutboundDetail>(path, { method: 'POST' })

export const outboundApi = {
  list: (filters: OutboundFilters, page: number, size: number) =>
    api<Page<OutboundSummary>>(`/outbound-orders${toQuery({ ...filters, page, size })}`),
  get: (id: number) => api<OutboundDetail>(`/outbound-orders/${id}`),
  create: (body: OutboundCreateRequest) =>
    api<OutboundDetail>('/outbound-orders', { method: 'POST', body: JSON.stringify(body) }),
  allocate: (id: number) => post(`/outbound-orders/${id}/allocate`),
  ship: (id: number) => post(`/outbound-orders/${id}/ship`),
  cancel: (id: number) => post(`/outbound-orders/${id}/cancel`),
}
