import { api, toQuery } from './client'
import type { TxType } from './inventory'

export interface SceneLocation {
  id: number
  code: string
  zone: string
}

export interface SceneStock {
  locationId: number
  itemId: number
  itemCode: string
  itemName: string
  unit: string
  quantity: number
  allocatedQty: number
}

export interface SceneStocktake {
  id: number
  stocktakeNo: string
  /** null は全エリア */
  zone: string | null
  lineCount: number
  countedCount: number
}

export interface DockOrder {
  id: number
  orderNo: string
  partnerName: string
  scheduledDate: string
  totalQty: number
}

/** 在庫履歴 1 件 = 3D ビューで再生するアニメーション 1 つ */
export interface SceneEvent {
  id: number
  txType: TxType
  locationId: number
  locationCode: string
  itemCode: string
  itemName: string
  quantityChange: number
  quantityAfter: number
  refNo: string | null
  createdBy: string
  createdAt: string
}

export interface WarehouseSceneData {
  latestTxId: number
  locations: SceneLocation[]
  stock: SceneStock[]
  stocktakes: SceneStocktake[]
  inboundWaiting: DockOrder[]
  inboundWaitingCount: number
  outboundWaiting: DockOrder[]
  outboundWaitingCount: number
  events: SceneEvent[]
}

export const fetchWarehouseScene = (params: { sinceId?: number; recent?: number } = {}) =>
  api<WarehouseSceneData>(`/warehouse/scene${toQuery(params)}`)
