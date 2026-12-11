/**
 * ロケーションマスタから 3D の配置を計算する（three.js に依存しない純粋な計算）。
 *
 * - 棚番「A-01-02」は「A 列・01 番（間口）・02 段目」とみなし、棚の位置と高さを決める
 * - エリア名やコードから、入荷場（RCV）・出荷場（SHP）・冷蔵エリアを判定する
 * - 保管エリアは奥に横並び、入荷場は手前左、出荷場は手前右に置く
 */
import type { SceneLocation } from '../api/warehouse'

export type ZoneKind = 'storage' | 'cold' | 'receiving' | 'shipping'

export interface Vec2 {
  x: number
  z: number
}

export interface CellLayout {
  locationId: number
  code: string
  zone: string
  kind: ZoneKind
  /** セル（棚の 1 マス、または床置きの 1 区画）の底面中心 */
  x: number
  y: number
  z: number
  /** 保管エリアの何列目か（0 が手前） */
  row: number
}

export interface ZoneLayout {
  zone: string
  kind: ZoneKind
  /** 床の範囲 */
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  /** 棚の段数（床置きは 0） */
  levels: number
  bays: number[]
  /** 棚の奥行き中心 z（保管エリアのみ） */
  rackZ: number
}

export interface DockLayout {
  /** 扉の x（フォークリフトの通路） */
  doorX: number
  /** フォークリフトが荷物を受け渡す位置（扉の内側） */
  handoff: Vec2
}

export interface WarehouseLayout {
  cells: Map<number, CellLayout>
  zones: ZoneLayout[]
  receiving: DockLayout
  shipping: DockLayout
  /** 保管エリアと入出荷場の間のメイン通路の z */
  mainAisleZ: number
  /** 保管エリアの左右の通路の x */
  leftCorridorX: number
  rightCorridorX: number
  /** 手前の壁（扉がある壁）の z */
  frontWallZ: number
  /** 建物の範囲 */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number }
}

export const CELL_W = 1.6
export const CELL_D = 1.1
export const LEVEL_H = 0.9
/** 棚の前の通路幅 */
const AISLE = 3.2
const ZONE_GAP = 1.2
const MAX_ROW_WIDTH = 26
const SPOT = 1.8

export function zoneKind(zone: string, codes: string[]): ZoneKind {
  const all = (re: RegExp) => codes.length > 0 && codes.every((c) => re.test(c))
  if (/入荷|receiv/i.test(zone) || all(/^RCV/i)) return 'receiving'
  if (/出荷|ship/i.test(zone) || all(/^SHP/i)) return 'shipping'
  if (/冷|cold|frozen|chill/i.test(zone)) return 'cold'
  return 'storage'
}

/** 「A-01-02」→ 間口 1・2 段目。形式が違うコードは null */
export function parseCode(code: string): { bay: number; level: number } | null {
  const m = /^(?:.*?)-(\d+)-(\d+)$/.exec(code)
  if (m) return { bay: Number(m[1]), level: Math.max(1, Number(m[2])) }
  const n = /-(\d+)$/.exec(code)
  if (n) return { bay: Number(n[1]), level: 1 }
  return null
}

export function computeLayout(locations: SceneLocation[]): WarehouseLayout {
  const byZone = new Map<string, SceneLocation[]>()
  for (const l of locations) {
    const list = byZone.get(l.zone) ?? []
    list.push(l)
    byZone.set(l.zone, list)
  }

  const storage: { zone: string; kind: ZoneKind; locs: SceneLocation[] }[] = []
  const receivingLocs: SceneLocation[] = []
  const shippingLocs: SceneLocation[] = []
  for (const [zone, locs] of byZone) {
    const kind = zoneKind(zone, locs.map((l) => l.code))
    if (kind === 'receiving') receivingLocs.push(...locs)
    else if (kind === 'shipping') shippingLocs.push(...locs)
    else storage.push({ zone, kind, locs })
  }
  // 常温エリアを名前順に並べ、冷蔵エリアは右端にまとめる
  storage.sort((a, b) => (a.kind === b.kind ? a.zone.localeCompare(b.zone, 'ja') : a.kind === 'cold' ? 1 : -1))

  const cells = new Map<number, CellLayout>()
  const zones: ZoneLayout[] = []

  // ---- 保管エリア：棚を横に並べ、幅が MAX_ROW_WIDTH を超えたら奥の列へ ----
  let cursorX = 0
  let row = 0
  for (const { zone, kind, locs } of storage) {
    // 間口と段を決める。重複や形式違いは空いている場所へ
    const used = new Set<string>()
    const placed: { loc: SceneLocation; bay: number; level: number }[] = []
    let nextBay = 1
    const sorted = [...locs].sort((a, b) => a.code.localeCompare(b.code))
    for (const loc of sorted) {
      const p = parseCode(loc.code)
      let bay = p?.bay ?? nextBay
      let level = p?.level ?? 1
      while (used.has(`${bay}-${level}`)) level++
      used.add(`${bay}-${level}`)
      placed.push({ loc, bay, level })
      nextBay = Math.max(nextBay, bay + 1)
    }
    const bays = [...new Set(placed.map((p) => p.bay))].sort((a, b) => a - b)
    const levels = Math.max(...placed.map((p) => p.level))
    const width = bays.length * CELL_W

    if (cursorX > 0 && cursorX + width > MAX_ROW_WIDTH) {
      cursorX = 0
      row++
    }
    const rackZ = -row * (CELL_D + AISLE)
    const minX = cursorX
    for (const p of placed) {
      const bayIndex = bays.indexOf(p.bay)
      cells.set(p.loc.id, {
        locationId: p.loc.id,
        code: p.loc.code,
        zone,
        kind,
        x: minX + bayIndex * CELL_W + CELL_W / 2,
        y: (p.level - 1) * LEVEL_H + 0.05,
        z: rackZ,
        row,
      })
    }
    zones.push({
      zone,
      kind,
      minX: minX - 0.3,
      maxX: minX + width + 0.3,
      minZ: rackZ - CELL_D / 2 - 0.3,
      maxZ: rackZ + CELL_D / 2 + 1.4,
      levels,
      bays,
      rackZ,
    })
    cursorX += width + ZONE_GAP
  }

  const storageMaxX = Math.max(cursorX - ZONE_GAP, 8)
  const storageMinX = 0
  const mainAisleZ = CELL_D / 2 + AISLE / 2

  // ---- 入荷場（手前左）・出荷場（手前右）：床置きの区画 ----
  const dockZ = mainAisleZ + AISLE / 2 + 1.2
  const dockArea = (locs: SceneLocation[], kind: ZoneKind, startX: number, doorOnLeft: boolean) => {
    const spots = Math.max(locs.length, 1)
    const width = spots * SPOT + 1.8
    const minX = startX
    // 扉の前は通路として空けておく
    const doorX = doorOnLeft ? minX + 0.9 : minX + width - 0.9
    const spotStart = doorOnLeft ? minX + 1.8 : minX
    ;[...locs]
      .sort((a, b) => a.code.localeCompare(b.code))
      .forEach((loc, i) => {
        cells.set(loc.id, {
          locationId: loc.id,
          code: loc.code,
          zone: loc.zone,
          kind,
          x: spotStart + i * SPOT + SPOT / 2,
          y: 0,
          z: dockZ,
          row: -1,
        })
      })
    zones.push({
      zone: locs[0]?.zone ?? (kind === 'receiving' ? '入荷' : '出荷'),
      kind,
      minX,
      maxX: minX + width,
      minZ: dockZ - 1.1,
      maxZ: dockZ + 2.2,
      levels: 0,
      bays: [],
      rackZ: dockZ,
    })
    return { doorX, width }
  }
  const rcv = dockArea(receivingLocs, 'receiving', storageMinX, true)
  const shpWidth = Math.max(shippingLocs.length, 1) * SPOT + 1.8
  const shpStart = Math.max(storageMaxX - shpWidth, rcv.width + 2)
  const shp = dockArea(shippingLocs, 'shipping', shpStart, false)

  const frontWallZ = dockZ + 3.0
  const handoffZ = frontWallZ - 1.0
  const maxX = Math.max(storageMaxX, shpStart + shp.width)
  const backZ = -row * (CELL_D + AISLE) - CELL_D / 2 - 1.5

  return {
    cells,
    zones,
    receiving: { doorX: rcv.doorX, handoff: { x: rcv.doorX, z: handoffZ } },
    shipping: { doorX: shp.doorX, handoff: { x: shp.doorX, z: handoffZ } },
    mainAisleZ,
    leftCorridorX: storageMinX - 1.4,
    rightCorridorX: maxX + 1.4,
    frontWallZ,
    bounds: { minX: storageMinX - 3, maxX: maxX + 3, minZ: backZ, maxZ: frontWallZ },
  }
}

/** フォークリフトがセルの前で止まる位置（車体の中心） */
export function stopPoint(cell: CellLayout): Vec2 {
  return cell.kind === 'receiving' || cell.kind === 'shipping'
    ? { x: cell.x, z: cell.z + 1.5 }
    : { x: cell.x, z: cell.z + CELL_D / 2 + 1.25 }
}

/**
 * 扉の内側からセルの前までの経路。棚を突き抜けないよう、
 * 奥の列へはメイン通路 → 左右の通路 → その列の通路の順に進む。
 */
export function pathFromDock(layout: WarehouseLayout, dock: DockLayout, cell: CellLayout): Vec2[] {
  const start = dock.handoff
  const stop = stopPoint(cell)
  const pts: Vec2[] = [start]
  if (cell.row < 0) {
    pts.push({ x: stop.x, z: start.z })
  } else {
    const aisleZ = cell.z + CELL_D / 2 + AISLE / 2
    pts.push({ x: start.x, z: layout.mainAisleZ })
    if (cell.row > 0) {
      const corridorX =
        Math.abs(start.x - layout.leftCorridorX) < Math.abs(start.x - layout.rightCorridorX)
          ? layout.leftCorridorX
          : layout.rightCorridorX
      pts.push({ x: corridorX, z: layout.mainAisleZ }, { x: corridorX, z: aisleZ })
    } else {
      pts.push({ x: start.x, z: aisleZ })
    }
    pts.push({ x: stop.x, z: aisleZ })
  }
  pts.push(stop)
  // 同じ点が続く場合は 1 つにまとめる
  return pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) > 0.01)
}

/** 数量 → 表示する箱の数（1 マス最大 12 箱）。箱の数は目安で、正確な数はツールチップで見る */
export const BOXES_PER_CELL = 12
export function boxCount(qty: number): number {
  if (qty <= 0) return 0
  return Math.min(BOXES_PER_CELL, Math.ceil(qty / 20))
}
