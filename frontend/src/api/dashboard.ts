import { api } from './client'

export interface DailyMovement {
  date: string
  inboundQty: number
  outboundQty: number
}

export interface LowStock {
  itemId: number
  itemCode: string
  itemName: string
  unit: string
  safetyStock: number
  quantity: number
  availableQty: number
}

export interface DashboardSummary {
  today: string
  inboundDueToday: number
  inboundOverdue: number
  inboundReceivedToday: number
  outboundDueToday: number
  outboundOverdue: number
  outboundUnallocated: number
  outboundAllocated: number
  outboundShippedToday: number
  activeStocktakes: { id: number; stocktakeNo: string; zone: string | null }[]
  lowStockCount: number
  lowStock: LowStock[]
  movements: DailyMovement[]
}

export const fetchDashboard = () => api<DashboardSummary>('/dashboard')
