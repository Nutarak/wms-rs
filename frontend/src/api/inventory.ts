import { api, toQuery } from './client'
import type { Page } from './types'

export interface InventoryRow {
  itemId: number
  itemCode: string
  itemName: string
  unit: string
  locationId: number
  locationCode: string
  zone: string
  quantity: number
  /** 出荷のために引当済みの数量 */
  allocatedQty: number
  /** 引当可能数 */
  availableQty: number
  updatedAt: string
}

export type TxType = 'INBOUND' | 'OUTBOUND' | 'ADJUST'

export const TX_TYPE: Record<TxType, { label: string; color: string }> = {
  INBOUND: { label: '入庫', color: 'green' },
  OUTBOUND: { label: '出庫', color: 'orange' },
  ADJUST: { label: '棚卸調整', color: 'purple' },
}

export interface InventoryTransaction {
  id: number
  itemCode: string
  itemName: string
  locationCode: string
  txType: TxType
  quantityChange: number
  quantityAfter: number
  refNo: string | null
  createdBy: string
  createdAt: string
}

export const inventoryApi = {
  list: (filters: { keyword?: string; zone?: string }, page: number, size: number) =>
    api<Page<InventoryRow>>(`/inventory${toQuery({ ...filters, page, size })}`),
  /** 商品ごとの引当可能数 { 商品ID: 数量 } */
  available: (itemIds: number[]) =>
    api<Record<string, number>>(`/inventory/available${toQuery({ itemIds: itemIds.join(',') })}`),
  transactions: (filters: { keyword?: string; txType?: TxType }, page: number, size: number) =>
    api<Page<InventoryTransaction>>(`/inventory/transactions${toQuery({ ...filters, page, size })}`),
}
