/**
 * 入職前トレーニングの型。
 * レッスン（シナリオ）は、この型のデータとして書く。画面や 3D の部品には依存しない。
 */
import type { DockOrder, SceneStocktake } from '../api/warehouse'

export type Lang = 'ja' | 'zh'

/** 日本語・中国語の対 */
export interface L10n {
  ja: string
  zh: string
}

export interface Term {
  ja: string
  zh: string
  en: string
  note: L10n
  /** 語源メモ（任意） */
  etymology?: L10n
}

/** 画面の一部を真似た小さな表（入力フォームや一覧を、数字つきで見せる） */
export interface MiniTable {
  caption: L10n
  columns: L10n[]
  /** 文字列、または日中で表記が変わるもの */
  rows: (string | L10n)[][]
  /** 目立たせるセル（[行, 列]） */
  highlight?: [number, number][]
}

export type Focus =
  | { kind: 'overview' }
  | { kind: 'dock'; dock: 'receiving' | 'shipping' }
  | { kind: 'location'; code: string }
  /** 扉の外のトラックから、棚までの経路が見える視点 */
  | { kind: 'route'; dock: 'receiving' | 'shipping'; code: string }

/** シミュレーション中の在庫（ロケーションは棚番で持つ） */
export interface SimStock {
  code: string
  itemCode: string
  itemName: string
  unit: string
  quantity: number
  allocatedQty: number
}

export interface SimState {
  stock: SimStock[]
  inboundWaiting: DockOrder[]
  /** 引当済みで出荷を待つ注文（3D では出荷場の扉の外にトラックが待つ） */
  outboundWaiting: DockOrder[]
  /** 棚卸中のエリア（3D では紫の囲いで、入出庫停止中を示す） */
  stocktakes?: SceneStocktake[]
}

/** 3D で再生する在庫の動き 1 つ */
export interface PlannedEvent {
  txType: 'INBOUND' | 'OUTBOUND' | 'ADJUST'
  code: string
  itemCode: string
  itemName: string
  /** 増減（出庫は負） */
  change: number
  after: number
  refNo: string
}

export interface TrainingStep {
  id: string
  title: L10n
  /** 画面下に出す 1 行の字幕 */
  caption: L10n
  /** 説明の段落 */
  body: L10n[]
  /** 押さえるポイント */
  points?: L10n[]
  terms?: Term[]
  tables?: MiniTable[]
  /** 実際のアプリで対応する画面 */
  screen?: { route: string; label: L10n }
  focus: Focus
  /** 棚番。選択枠で示す */
  highlight?: string
  /** この手順で起きる状態の変化 */
  effect?: (s: SimState) => SimState
  /** この手順で 3D に再生する動き */
  events?: (s: SimState) => PlannedEvent[]
  /** 自動再生のとき、動きが終わってから次へ進むまでの待ち時間（ミリ秒） */
  readMs?: number
}

export interface DemoLocation {
  id: number
  code: string
  zone: string
}

export interface Scenario {
  id: string
  title: L10n
  summary: L10n
  locations: DemoLocation[]
  initial: SimState
  steps: TrainingStep[]
}
