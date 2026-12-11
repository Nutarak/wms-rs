import { api, toQuery } from './client'
import type { Page } from './types'

export type InboundStatus = 'PLANNED' | 'COMPLETED' | 'CANCELLED'

export const INBOUND_STATUS: Record<InboundStatus, { label: string; color: string }> = {
  PLANNED: { label: '入荷予定', color: 'blue' },
  COMPLETED: { label: '入荷済', color: 'green' },
  CANCELLED: { label: '取消', color: 'default' },
}

export interface InboundSummary {
  id: number
  orderNo: string
  scheduledDate: string
  status: InboundStatus
  supplierCode: string
  supplierName: string
  lineCount: number
  totalPlannedQty: number
  totalReceivedQty: number | null
  receivedAt: string | null
}

export interface InboundLine {
  id: number
  lineNo: number
  itemId: number
  itemCode: string
  itemName: string
  unit: string
  plannedQty: number
  receivedQty: number | null
  locationId: number | null
  locationCode: string | null
}

export interface InboundDetail {
  id: number
  orderNo: string
  scheduledDate: string
  status: InboundStatus
  supplierId: number
  supplierCode: string
  supplierName: string
  note: string | null
  createdBy: string
  createdAt: string
  receivedBy: string | null
  receivedAt: string | null
  lines: InboundLine[]
}

export interface InboundFilters {
  keyword?: string
  status?: InboundStatus
  dateFrom?: string
  dateTo?: string
}

export interface InboundCreateRequest {
  supplierId: number
  scheduledDate: string
  note?: string
  lines: { itemId: number; plannedQty: number }[]
}

export interface ReceiveLine {
  lineId: number
  receivedQty: number
  locationId?: number
}

export const inboundApi = {
  list: (filters: InboundFilters, page: number, size: number) =>
    api<Page<InboundSummary>>(`/inbound-orders${toQuery({ ...filters, page, size })}`),
  get: (id: number) => api<InboundDetail>(`/inbound-orders/${id}`),
  create: (body: InboundCreateRequest) =>
    api<InboundDetail>('/inbound-orders', { method: 'POST', body: JSON.stringify(body) }),
  receive: (id: number, lines: ReceiveLine[]) =>
    api<InboundDetail>(`/inbound-orders/${id}/receive`, { method: 'POST', body: JSON.stringify({ lines }) }),
  cancel: (id: number) => api<InboundDetail>(`/inbound-orders/${id}/cancel`, { method: 'POST' }),
}
