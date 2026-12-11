/**
 * 3D 倉庫ビューの描画（three.js）。React からは命令的に呼ぶ：
 *   const scene = new WarehouseScene(div, callbacks)
 *   scene.update(data, { animateEvents: true })   // API の結果を渡すたびに差分を反映
 *   scene.dispose()
 *
 * 表現しているもの
 * - エリアごとに床の色を分ける（常温・冷蔵・入荷場・出荷場）
 * - 在庫の量を箱の数で、引当済みの分をオレンジ色の箱で表す
 * - 入荷待ち／出荷待ちがあるとき、扉の外にトラックが止まる
 * - 入庫：トラックから荷を降ろし、フォークリフトが棚まで運ぶ
 * - 出庫：フォークリフトが棚から荷を取り、出荷場のトラックに積む → トラックが出発
 * - 棚卸中のエリアは紫の半透明の囲いで覆い、スキャン面が上下する（入出庫停止を示す）
 * - 棚卸調整・引当は該当セルを光らせる
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import type { SceneEvent, SceneStock, WarehouseSceneData } from '../api/warehouse'
import {
  BOXES_PER_CELL,
  CELL_D,
  CELL_W,
  LEVEL_H,
  boxCount,
  computeLayout,
  pathFromDock,
  type CellLayout,
  type DockLayout,
  type Vec2,
  type WarehouseLayout,
  type ZoneKind,
  type ZoneLayout,
} from './layout'

export interface SceneCallbacks {
  onHover: (locationId: number | null, clientX: number, clientY: number) => void
  onSelect: (locationId: number | null) => void
}

const COLORS = {
  background: 0xf0f2f5,
  floor: 0xe4e7eb,
  wall: 0xcfd6de,
  aisleLine: 0xfadb14,
  rack: 0x2f54eb,
  shelf: 0x8c9bab,
  box: 0xc8a171,
  boxAllocated: 0xfa8c16,
  pallet: 0xa0773f,
  inbound: 0x52c41a,
  outbound: 0xfa8c16,
  adjust: 0x9254de,
  hover: 0xfadb14,
  select: 0x13c2c2,
  truckCab: 0x1d39c4,
  truckBody: 0xfafafa,
  forklift: 0xfaad14,
}

const ZONE_FLOOR: Record<ZoneKind, number> = {
  storage: 0xdbe7f5,
  cold: 0xc6ecfa,
  receiving: 0xd9f7be,
  shipping: 0xffe7ba,
}
const STORAGE_FLOORS = [0xdbe7f5, 0xe2efda, 0xf4ead0, 0xdcefee]

const BOX = { w: 0.44, h: 0.34, d: 0.4 }
const FORKLIFT_SPEED = 4.5 // m/s
const TRAILER_LEN = 4.6

// ---------------------------------------------------------------- アニメーション

/** 毎フレーム呼ばれ、終わったら true を返す */
type Anim = (dt: number) => boolean

interface Step {
  dur: number
  start?: () => void
  update?: (t: number) => void
  end?: () => void
}

/** 手順を順番に実行するアニメーション */
function sequence(steps: Step[]): Anim {
  let i = 0
  let elapsed = 0
  let started = false
  return (dt) => {
    while (i < steps.length) {
      const s = steps[i]
      if (!started) {
        s.start?.()
        started = true
      }
      elapsed += dt
      dt = 0
      const t = s.dur <= 0 ? 1 : Math.min(1, elapsed / s.dur)
      s.update?.(t)
      if (t < 1) return false
      s.end?.()
      elapsed -= s.dur
      if (elapsed < 0) elapsed = 0
      i++
      started = false
    }
    return true
  }
}

const wait = (dur: number): Step => ({ dur })
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

// ---------------------------------------------------------------- 部品

function label(text: string, className: string): CSS2DObject {
  const div = document.createElement('div')
  div.className = className
  div.textContent = text
  const obj = new CSS2DObject(div)
  obj.center.set(0.5, 1)
  return obj
}

function setLabel(obj: CSS2DObject, text: string) {
  if (obj.element.textContent !== text) obj.element.textContent = text
}

class Truck {
  readonly group = new THREE.Group()
  readonly tag: CSS2DObject
  private state: 'away' | 'parked' | 'moving' = 'away'
  private readonly parkedZ: number
  private readonly scene: WarehouseScene

  constructor(scene: WarehouseScene, dock: DockLayout, frontWallZ: number, mats: Materials) {
    this.scene = scene
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.1, 2.1, TRAILER_LEN), mats.truckBody)
    body.position.set(0, 1.35, 0)
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.7, 1.4), mats.truckCab)
    cab.position.set(0, 1.15, TRAILER_LEN / 2 + 0.8)
    const glass = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.6, 0.05), mats.glass)
    glass.position.set(0, 1.5, TRAILER_LEN / 2 + 1.51)
    this.group.add(body, cab, glass)
    for (const z of [-TRAILER_LEN / 2 + 0.8, -TRAILER_LEN / 2 + 1.7, TRAILER_LEN / 2 + 0.8]) {
      for (const x of [-0.95, 0.95]) {
        const wheel = new THREE.Mesh(mats.wheelGeo, mats.wheel)
        wheel.rotation.z = Math.PI / 2
        wheel.scale.set(0.8, 1, 0.8)
        wheel.position.set(x, 0.28, z)
        this.group.add(wheel)
      }
    }
    for (const m of this.group.children) m.castShadow = true
    this.tag = label('', 'wh3d-tag wh3d-tag-truck')
    this.tag.position.set(0, 2.9, 0)
    this.group.add(this.tag)
    this.parkedZ = frontWallZ + 0.4 + TRAILER_LEN / 2
    this.group.position.set(dock.doorX, 0, this.parkedZ + 16)
    this.group.visible = false
  }

  get parked() {
    return this.state === 'parked'
  }

  /** 荷台の後ろ（荷物の受け渡し位置） */
  get back(): THREE.Vector3 {
    return new THREE.Vector3(this.group.position.x, 1.2, this.parkedZ - TRAILER_LEN / 2 + 0.6)
  }

  /** アニメーションなしで、止まっている状態にする（トレーニングの手順ジャンプ用） */
  park() {
    this.state = 'parked'
    this.group.visible = true
    this.group.position.z = this.parkedZ
  }

  /** 止まっていなければ到着させる。到着までの秒数を返す */
  arrive(): number {
    if (this.state === 'parked') return 0
    if (this.state === 'moving') return 2.2
    this.state = 'moving'
    this.group.visible = true
    const from = this.parkedZ + 16
    this.scene.play(
      sequence([
        {
          dur: 2,
          update: (t) => (this.group.position.z = from + (this.parkedZ - from) * (1 - (1 - t) ** 3)),
          end: () => (this.state = 'parked'),
        },
      ]),
    )
    return 2.1
  }

  depart(then?: () => void) {
    if (this.state !== 'parked') return
    this.state = 'moving'
    this.scene.play(
      sequence([
        wait(0.4),
        {
          dur: 2.2,
          update: (t) => (this.group.position.z = this.parkedZ + 16 * t * t),
          end: () => {
            this.state = 'away'
            this.group.visible = false
            then?.()
          },
        },
      ]),
    )
  }

  /** 待ちがあれば止まり、なければ出発する */
  sync(want: boolean) {
    if (want && this.state === 'away') this.arrive()
    else if (!want && this.state === 'parked') this.depart()
  }
}

interface Materials {
  floor: THREE.Material
  wall: THREE.Material
  rack: THREE.Material
  shelf: THREE.Material
  box: THREE.Material
  boxAllocated: THREE.Material
  pallet: THREE.Material
  truckCab: THREE.Material
  truckBody: THREE.Material
  glass: THREE.Material
  wheel: THREE.Material
  forklift: THREE.Material
  dark: THREE.Material
  boxGeo: THREE.BoxGeometry
  wheelGeo: THREE.CylinderGeometry
  cellHitGeo: THREE.BoxGeometry
  dockHitGeo: THREE.BoxGeometry
}

function createMaterials(): Materials {
  const std = (color: number, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...extra })
  return {
    floor: std(COLORS.floor),
    wall: std(COLORS.wall, { transparent: true, opacity: 0.55 }),
    rack: std(COLORS.rack, { metalness: 0.3, roughness: 0.5 }),
    shelf: std(COLORS.shelf, { metalness: 0.2 }),
    box: std(COLORS.box),
    boxAllocated: std(COLORS.boxAllocated, { emissive: COLORS.boxAllocated, emissiveIntensity: 0.25 }),
    pallet: std(COLORS.pallet),
    truckCab: std(COLORS.truckCab, { metalness: 0.3, roughness: 0.4 }),
    truckBody: std(COLORS.truckBody),
    glass: std(0x1f1f1f, { roughness: 0.2 }),
    wheel: std(0x262626),
    forklift: std(COLORS.forklift, { roughness: 0.5 }),
    dark: std(0x434343),
    boxGeo: new THREE.BoxGeometry(BOX.w, BOX.h, BOX.d),
    wheelGeo: new THREE.CylinderGeometry(0.35, 0.35, 0.3, 16),
    cellHitGeo: new THREE.BoxGeometry(CELL_W - 0.05, LEVEL_H - 0.05, CELL_D),
    dockHitGeo: new THREE.BoxGeometry(1.5, 0.9, 1.4),
  }
}

/** 箱 n 個（うち allocated 個がオレンジ）を 3×2×2 に並べたグループ */
function boxStack(mats: Materials, n: number, allocated: number, onPallet: boolean): THREE.Group {
  const g = new THREE.Group()
  const baseY = onPallet ? 0.14 : 0
  if (onPallet) {
    const pallet = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.12, 1.0), mats.pallet)
    pallet.position.y = 0.06
    pallet.receiveShadow = true
    g.add(pallet)
  }
  for (let i = 0; i < Math.min(n, BOXES_PER_CELL); i++) {
    const layer = Math.floor(i / 6)
    const k = i % 6
    const m = new THREE.Mesh(mats.boxGeo, i >= n - allocated ? mats.boxAllocated : mats.box)
    m.position.set(((k % 3) - 1) * 0.47, baseY + layer * (BOX.h + 0.01) + BOX.h / 2, (Math.floor(k / 3) - 0.5) * 0.44)
    m.castShadow = true
    m.receiveShadow = true
    g.add(m)
  }
  return g
}

function createForklift(mats: Materials): { group: THREE.Group; forks: THREE.Group } {
  const group = new THREE.Group()
  // 前（フォーク側）がローカルの -z
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.7, 1.3), mats.forklift)
  body.position.set(0, 0.55, 0.2)
  const roof = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.06, 0.9), mats.dark)
  roof.position.set(0, 1.9, 0.1)
  group.add(body, roof)
  for (const [x, z] of [
    [-0.42, -0.35],
    [0.42, -0.35],
    [-0.42, 0.75],
    [0.42, 0.75],
  ]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.0, 0.05), mats.dark)
    post.position.set(x, 1.4, z * 0.6 + 0.1)
    group.add(post)
    const wheel = new THREE.Mesh(mats.wheelGeo, mats.wheel)
    wheel.scale.set(0.6, 0.9, 0.6)
    wheel.rotation.z = Math.PI / 2
    wheel.position.set(x * 1.05, 0.21, z)
    group.add(wheel)
  }
  const mast = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2.3, 0.08), mats.dark)
  mast.position.set(0, 1.15, -0.5)
  group.add(mast)
  const forks = new THREE.Group()
  for (const x of [-0.25, 0.25]) {
    const fork = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.04, 1.0), mats.dark)
    fork.position.set(x, 0, -0.5)
    forks.add(fork)
  }
  forks.position.set(0, 0.1, -0.55)
  group.add(forks)
  for (const m of group.children) m.castShadow = true
  return { group, forks }
}

// ---------------------------------------------------------------- 本体

interface CellState {
  layout: CellLayout
  hit: THREE.Mesh
  stack: THREE.Group | null
  /** 現在表示している箱の内容（変わったときだけ作り直す） */
  key: string
}

export class WarehouseScene {
  private readonly renderer: THREE.WebGLRenderer
  private readonly labelRenderer: CSS2DRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera: THREE.PerspectiveCamera
  private readonly controls: OrbitControls
  private readonly mats = createMaterials()
  private readonly clock = new THREE.Clock()
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private readonly resizeObserver: ResizeObserver
  private frame = 0
  private disposed = false

  /** レイアウトが変わると作り直す部分 */
  private world = new THREE.Group()
  private layout: WarehouseLayout | null = null
  private layoutKey = ''
  private cells = new Map<number, CellState>()
  private zoneLabels = new Map<string, CSS2DObject>()
  private receivingTruck: Truck | null = null
  private shippingTruck: Truck | null = null
  private stocktakeGroup = new THREE.Group()
  private stocktakeKey = ''
  private scanPlanes: { mesh: THREE.Mesh; minY: number; maxY: number }[] = []
  private hoverBox: THREE.LineSegments
  private selectBox: THREE.LineSegments
  private hoveredId: number | null = null
  private selectedId: number | null = null

  private anims: Anim[] = []
  /** true の間はアニメーションを止める（カメラの移動は続ける） */
  private paused = false
  /** カメラを滑らかに動かす途中の状態 */
  private camTween: {
    t: number
    dur: number
    fromT: THREE.Vector3
    toT: THREE.Vector3
    fromP: THREE.Vector3
    toP: THREE.Vector3
  } | null = null
  private stock = new Map<number, { qty: number; allocated: number }>()
  /** アニメーションが棚に着くまで表示に反映しない入庫数（ロケーションごと） */
  private pendingInbound = new Map<number, number>()
  private activeInbound = 0
  private activeOutbound = 0
  private data: WarehouseSceneData | null = null
  private pointerDown: { x: number; y: number } | null = null
  private readonly container: HTMLElement
  private readonly callbacks: SceneCallbacks

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container
    this.callbacks = callbacks
    const width = container.clientWidth || 800
    const height = container.clientHeight || 500

    this.renderer = new THREE.WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setSize(width, height)
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    container.appendChild(this.renderer.domElement)

    this.labelRenderer = new CSS2DRenderer()
    this.labelRenderer.setSize(width, height)
    Object.assign(this.labelRenderer.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
    container.appendChild(this.labelRenderer.domElement)

    this.scene.background = new THREE.Color(COLORS.background)
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb0b8c4, 1.6))
    const sun = new THREE.DirectionalLight(0xffffff, 1.6)
    sun.position.set(-12, 24, 18)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, far: 80 })
    sun.shadow.bias = -0.0005
    this.scene.add(sun)
    this.scene.add(this.world)

    this.camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 300)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.maxPolarAngle = Math.PI / 2.1
    this.controls.minDistance = 4
    this.controls.maxDistance = 80
    // 利用者が自分でカメラを動かし始めたら、自動のカメラ移動は止める
    this.controls.addEventListener('start', () => (this.camTween = null))

    const outline = (color: number) => {
      const l = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
        new THREE.LineBasicMaterial({ color }),
      )
      l.visible = false
      this.scene.add(l)
      return l
    }
    this.hoverBox = outline(COLORS.hover)
    this.selectBox = outline(COLORS.select)

    const el = this.renderer.domElement
    el.addEventListener('pointermove', this.onPointerMove)
    el.addEventListener('pointerleave', this.onPointerLeave)
    el.addEventListener('pointerdown', this.onPointerDown)
    el.addEventListener('pointerup', this.onPointerUp)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.loop()
  }

  // ------------------------------------------------------------ 公開 API

  /**
   * API の結果を反映する。
   * @param animateEvents data.events をアニメーションで再生する（初回表示で events が空なら何も起きない）
   * @param replay        「直近の操作を再生」用。在庫の表示は変えずにアニメーションだけ流す
   */
  update(data: WarehouseSceneData, { animateEvents = true, replay = false } = {}) {
    const key = data.locations.map((l) => `${l.id}:${l.code}:${l.zone}`).join('|')
    if (key !== this.layoutKey) {
      this.buildLayout(data)
      this.layoutKey = key
    }
    const previous = this.stock
    const prevData = this.data
    this.data = data

    if (!replay) {
      this.stock = new Map()
      for (const s of data.stock) {
        const cur = this.stock.get(s.locationId) ?? { qty: 0, allocated: 0 }
        cur.qty += s.quantity
        cur.allocated += s.allocatedQty
        this.stock.set(s.locationId, cur)
      }
      if (animateEvents) {
        for (const e of data.events) {
          if (e.txType === 'INBOUND' && this.cells.has(e.locationId)) {
            this.pendingInbound.set(e.locationId, (this.pendingInbound.get(e.locationId) ?? 0) + e.quantityChange)
          }
        }
      }
      // 引当（在庫履歴に残らない）は前回との差分で光らせる
      if (prevData && animateEvents) {
        for (const [id, cur] of this.stock) {
          const before = previous.get(id)?.allocated ?? 0
          if (cur.allocated > before) this.pulse(id, COLORS.outbound, `引当 ${cur.allocated - before}`)
        }
      }
      for (const id of this.cells.keys()) this.refreshCell(id)
      this.syncStocktakes(data)
    }

    if (animateEvents) {
      data.events.forEach((e, i) => this.playEvent(e, i * 1.3, replay))
    }
    this.syncTrucks()
  }

  /** 選択中のロケーション（外から変更する場合） */
  select(locationId: number | null) {
    this.selectedId = locationId
    this.placeOutline(this.selectBox, locationId)
  }

  /** 全体を見下ろす視点。扉の外のトラックまで入るように、少し手前まで含める */
  private overviewPose(): { target: THREE.Vector3; position: THREE.Vector3 } | null {
    if (!this.layout) return null
    const b = this.layout.bounds
    const cx = (b.minX + b.maxX) / 2
    const cz = (b.minZ + b.maxZ + 2) / 2
    const span = Math.max(b.maxX - b.minX, (b.maxZ + 6 - b.minZ) * 1.2)
    return {
      target: new THREE.Vector3(cx, 0, cz),
      position: new THREE.Vector3(cx + span * 0.25, span * 1.45, cz + span * 0.85),
    }
  }

  resetView() {
    const pose = this.overviewPose()
    if (!pose) return
    this.camTween = null
    this.controls.target.copy(pose.target)
    this.camera.position.copy(pose.position)
    this.controls.update()
  }

  // ------------------------------------------------------------ トレーニング用の操作

  /** アニメーションの一時停止・再開 */
  setPaused(paused: boolean) {
    this.paused = paused
  }

  /** 再生中のアニメーションがあるか（フォークリフトやトラックが動いている間は true） */
  isBusy(): boolean {
    return this.anims.length > 0
  }

  /** カメラを滑らかに移動する */
  flyTo(target: THREE.Vector3, position: THREE.Vector3, dur = 1.4) {
    this.camTween = {
      t: 0,
      dur,
      fromT: this.controls.target.clone(),
      toT: target,
      fromP: this.camera.position.clone(),
      toP: position,
    }
  }

  focusOverview() {
    const pose = this.overviewPose()
    if (pose) this.flyTo(pose.target, pose.position)
  }

  /** 入荷場または出荷場の扉の前（トラックも入る位置）へ */
  focusDock(kind: 'receiving' | 'shipping') {
    if (!this.layout) return
    const dock = kind === 'receiving' ? this.layout.receiving : this.layout.shipping
    const z = this.layout.frontWallZ
    this.flyTo(new THREE.Vector3(dock.doorX, 0.8, z - 2), new THREE.Vector3(dock.doorX + 9, 11, z + 16))
  }

  /** 扉の外のトラックから、目的のロケーションまでの経路が収まる視点へ */
  focusRoute(kind: 'receiving' | 'shipping', locationId: number) {
    const layout = this.layout
    const cell = layout?.cells.get(locationId)
    if (!layout || !cell) return
    const dock = kind === 'receiving' ? layout.receiving : layout.shipping
    const truck = new THREE.Vector3(dock.doorX, 0, layout.frontWallZ + 3)
    const place = new THREE.Vector3(cell.x, cell.y, cell.z)
    const mid = truck.clone().add(place).multiplyScalar(0.5)
    const span = Math.max(14, truck.distanceTo(place) * 1.15 + 6)
    this.flyTo(
      new THREE.Vector3(mid.x, 0.5, mid.z),
      new THREE.Vector3(mid.x + span * 0.2, span * 0.95, mid.z + span * 0.75),
    )
  }

  focusLocation(locationId: number) {
    const cell = this.layout?.cells.get(locationId)
    if (!cell) return
    this.flyTo(
      new THREE.Vector3(cell.x, cell.y + 0.5, cell.z),
      new THREE.Vector3(cell.x + 4, cell.y + 6.5, cell.z + 9),
    )
  }

  /**
   * アニメーションなしで、指定の状態に作り直す（トレーニングで手順を戻る・飛ばすとき用）。
   * カメラの位置は変えない。待機中のトラックは最初から止まっている。
   */
  reset(data: WarehouseSceneData) {
    const hadLayout = this.layout !== null
    const position = this.camera.position.clone()
    const target = this.controls.target.clone()
    this.layoutKey = ''
    this.update(data, { animateEvents: false })
    // update が始めたトラックの到着アニメーションは捨てて、止まった状態にする
    this.anims = []
    this.activeInbound = this.activeOutbound = 0
    if (data.inboundWaitingCount > 0) this.receivingTruck?.park()
    if (data.outboundWaitingCount > 0) this.shippingTruck?.park()
    this.camTween = null
    if (hadLayout) {
      this.camera.position.copy(position)
      this.controls.target.copy(target)
      this.controls.update()
    }
  }

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.frame)
    this.resizeObserver.disconnect()
    const el = this.renderer.domElement
    el.removeEventListener('pointermove', this.onPointerMove)
    el.removeEventListener('pointerleave', this.onPointerLeave)
    el.removeEventListener('pointerdown', this.onPointerDown)
    el.removeEventListener('pointerup', this.onPointerUp)
    this.controls.dispose()
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
        o.geometry.dispose()
        const m = o.material
        for (const mat of Array.isArray(m) ? m : [m]) mat.dispose()
      }
    })
    this.renderer.dispose()
    el.remove()
    this.labelRenderer.domElement.remove()
  }

  /** アニメーションを登録する（Truck からも使う） */
  play(anim: Anim) {
    this.anims.push(anim)
  }

  // ------------------------------------------------------------ 静的な部分

  private buildLayout(data: WarehouseSceneData) {
    this.anims = []
    this.pendingInbound.clear()
    this.activeInbound = this.activeOutbound = 0
    this.scene.remove(this.world)
    this.world.traverse((o) => {
      if (o instanceof CSS2DObject) o.element.remove()
    })
    this.world = new THREE.Group()
    this.scene.add(this.world)
    this.cells.clear()
    this.zoneLabels.clear()
    this.stocktakeKey = ''
    this.stocktakeGroup = new THREE.Group()
    this.world.add(this.stocktakeGroup)

    const layout = computeLayout(data.locations)
    this.layout = layout
    const { bounds } = layout
    const mats = this.mats

    // 床と壁
    const w = bounds.maxX - bounds.minX
    const d = bounds.maxZ - bounds.minZ
    const floor = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, d), mats.floor)
    floor.position.set((bounds.minX + bounds.maxX) / 2, -0.05, (bounds.minZ + bounds.maxZ) / 2)
    floor.receiveShadow = true
    this.world.add(floor)
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0xd4d8dd }))
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -0.11
    ground.receiveShadow = true
    this.world.add(ground)

    const wallH = 3.2
    const addWall = (x1: number, z1: number, x2: number, z2: number, h = wallH) => {
      const len = Math.hypot(x2 - x1, z2 - z1)
      if (len < 0.05) return
      const wall = new THREE.Mesh(new THREE.BoxGeometry(len, h, 0.15), mats.wall)
      wall.position.set((x1 + x2) / 2, h / 2, (z1 + z2) / 2)
      wall.rotation.y = -Math.atan2(z2 - z1, x2 - x1)
      wall.receiveShadow = true
      this.world.add(wall)
    }
    addWall(bounds.minX, bounds.minZ, bounds.maxX, bounds.minZ)
    addWall(bounds.minX, bounds.minZ, bounds.minX, bounds.maxZ)
    addWall(bounds.maxX, bounds.minZ, bounds.maxX, bounds.maxZ)
    // 手前の壁は低くして中が見えるように。扉（幅 3m）の部分は空ける
    const doors = [layout.receiving.doorX, layout.shipping.doorX].sort((a, b) => a - b)
    let x = bounds.minX
    for (const dx of doors) {
      addWall(x, bounds.maxZ, dx - 1.5, bounds.maxZ, 1.0)
      x = dx + 1.5
    }
    addWall(x, bounds.maxZ, bounds.maxX, bounds.maxZ, 1.0)
    // 扉の位置は床に黄色の帯で示す
    const doorMat = new THREE.MeshBasicMaterial({ color: COLORS.aisleLine })
    for (const dx of doors) {
      const stripe = new THREE.Mesh(new THREE.PlaneGeometry(3, 0.5), doorMat)
      stripe.rotation.x = -Math.PI / 2
      stripe.position.set(dx, 0.013, bounds.maxZ - 0.3)
      this.world.add(stripe)
    }

    // 通路の黄色い線
    const lineMat = new THREE.MeshBasicMaterial({ color: COLORS.aisleLine })
    const addLine = (x1: number, x2: number, z: number) => {
      const line = new THREE.Mesh(new THREE.PlaneGeometry(x2 - x1, 0.08), lineMat)
      line.rotation.x = -Math.PI / 2
      line.position.set((x1 + x2) / 2, 0.012, z)
      this.world.add(line)
    }
    addLine(bounds.minX + 0.5, bounds.maxX - 0.5, layout.mainAisleZ - 1.2)
    addLine(bounds.minX + 0.5, bounds.maxX - 0.5, layout.mainAisleZ + 1.2)

    // エリア
    let storageIndex = 0
    for (const zone of layout.zones) {
      const color =
        zone.kind === 'storage' ? STORAGE_FLOORS[storageIndex++ % STORAGE_FLOORS.length] : ZONE_FLOOR[zone.kind]
      const patch = new THREE.Mesh(
        new THREE.PlaneGeometry(zone.maxX - zone.minX, zone.maxZ - zone.minZ),
        new THREE.MeshStandardMaterial({ color, roughness: 0.9 }),
      )
      patch.rotation.x = -Math.PI / 2
      patch.position.set((zone.minX + zone.maxX) / 2, 0.006, (zone.minZ + zone.maxZ) / 2)
      patch.receiveShadow = true
      this.world.add(patch)

      if (zone.levels > 0) this.buildRack(zone)
      if (zone.kind === 'cold') this.buildColdRoom(zone)

      const text = zoneTitle(zone)
      const tag = label(text, `wh3d-zone wh3d-zone-${zone.kind}`)
      tag.position.set(
        (zone.minX + zone.maxX) / 2,
        zone.levels > 0 ? zone.levels * LEVEL_H + 0.6 : 0.2,
        zone.levels > 0 ? zone.rackZ : zone.minZ + 0.2,
      )
      this.world.add(tag)
      this.zoneLabels.set(zone.zone, tag)
    }

    // セル（当たり判定用の透明な箱）
    for (const cell of layout.cells.values()) {
      const dock = cell.kind === 'receiving' || cell.kind === 'shipping'
      const hit = new THREE.Mesh(
        dock ? mats.dockHitGeo : mats.cellHitGeo,
        new THREE.MeshBasicMaterial({ visible: false }),
      )
      hit.position.set(cell.x, cell.y + (dock ? 0.45 : LEVEL_H / 2 - 0.05), cell.z)
      hit.userData.locationId = cell.locationId
      this.world.add(hit)
      if (dock) {
        // 床置きの区画は白線で囲む
        const frame = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.PlaneGeometry(1.6, 1.3)),
          new THREE.LineBasicMaterial({ color: 0xffffff }),
        )
        frame.rotation.x = -Math.PI / 2
        frame.position.set(cell.x, 0.015, cell.z)
        this.world.add(frame)
        const code = label(cell.code, 'wh3d-code')
        code.position.set(cell.x, 0.05, cell.z + 0.95)
        this.world.add(code)
      }
      this.cells.set(cell.locationId, { layout: cell, hit, stack: null, key: '' })
    }

    // トラック
    this.receivingTruck = new Truck(this, layout.receiving, layout.frontWallZ, mats)
    this.shippingTruck = new Truck(this, layout.shipping, layout.frontWallZ, mats)
    this.world.add(this.receivingTruck.group, this.shippingTruck.group)

    this.hoverBox.visible = false
    this.placeOutline(this.selectBox, this.selectedId)
    this.resetView()
  }

  private buildRack(zone: ZoneLayout) {
    const mats = this.mats
    const height = zone.levels * LEVEL_H + 0.1
    const x0 = zone.minX + 0.3
    const bays = zone.bays.length
    const z = zone.rackZ
    for (let i = 0; i <= bays; i++) {
      for (const dz of [-CELL_D / 2 + 0.03, CELL_D / 2 - 0.03]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, height, 0.06), mats.rack)
        post.position.set(x0 + i * CELL_W, height / 2, z + dz)
        post.castShadow = true
        this.world.add(post)
      }
    }
    for (let lv = 0; lv <= zone.levels; lv++) {
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(bays * CELL_W, 0.05, CELL_D), mats.shelf)
      shelf.position.set(x0 + (bays * CELL_W) / 2, lv * LEVEL_H + 0.025, z)
      shelf.castShadow = lv > 0
      shelf.receiveShadow = true
      this.world.add(shelf)
      // 段の前面のオレンジの梁
      const beam = new THREE.Mesh(new THREE.BoxGeometry(bays * CELL_W, 0.08, 0.04), mats.boxAllocated)
      beam.position.set(x0 + (bays * CELL_W) / 2, lv * LEVEL_H + 0.04, z + CELL_D / 2)
      if (lv > 0) this.world.add(beam)
    }
  }

  private buildColdRoom(zone: ZoneLayout) {
    const h = zone.levels * LEVEL_H + 0.8
    const mat = new THREE.MeshStandardMaterial({
      color: 0x69c0ff,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
    const room = new THREE.Mesh(new THREE.BoxGeometry(zone.maxX - zone.minX, h, zone.maxZ - zone.minZ), mat)
    room.position.set((zone.minX + zone.maxX) / 2, h / 2, (zone.minZ + zone.maxZ) / 2)
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(room.geometry),
      new THREE.LineBasicMaterial({ color: 0x1890ff }),
    )
    edges.position.copy(room.position)
    this.world.add(room, edges)
  }

  // ------------------------------------------------------------ 在庫の表示

  private refreshCell(id: number) {
    const cell = this.cells.get(id)
    if (!cell) return
    const s = this.stock.get(id) ?? { qty: 0, allocated: 0 }
    const qty = Math.max(0, s.qty - (this.pendingInbound.get(id) ?? 0))
    const n = boxCount(qty)
    const allocated = s.allocated > 0 ? Math.min(n, Math.max(1, Math.round((n * s.allocated) / Math.max(qty, 1)))) : 0
    const key = `${n}/${allocated}`
    if (key === cell.key) return
    cell.key = key
    if (cell.stack) {
      this.world.remove(cell.stack)
      cell.stack = null
    }
    if (n === 0) return
    const dock = cell.layout.kind === 'receiving' || cell.layout.kind === 'shipping'
    const stack = boxStack(this.mats, n, allocated, dock)
    stack.position.set(cell.layout.x, cell.layout.y, cell.layout.z)
    this.world.add(stack)
    cell.stack = stack
  }

  private syncStocktakes(data: WarehouseSceneData) {
    const layout = this.layout
    if (!layout) return
    const key = data.stocktakes.map((s) => `${s.id}:${s.zone}:${s.countedCount}/${s.lineCount}`).join('|')
    // 棚卸中のエリアは、エリア名の横に進捗を出す
    for (const zone of layout.zones) {
      const tag = this.zoneLabels.get(zone.zone)
      if (!tag) continue
      const st = data.stocktakes.find((s) => s.zone === zone.zone || (s.zone === null && zone.levels > 0))
      setLabel(tag, st ? `${zoneTitle(zone)}　🔒 棚卸中 ${st.countedCount}/${st.lineCount}` : zoneTitle(zone))
      tag.element.classList.toggle('wh3d-zone-frozen', !!st)
    }
    if (key === this.stocktakeKey) return
    this.stocktakeKey = key
    this.world.remove(this.stocktakeGroup)
    this.stocktakeGroup = new THREE.Group()
    this.world.add(this.stocktakeGroup)
    this.scanPlanes = []

    const frozen = layout.zones.filter(
      (z) => z.levels > 0 && data.stocktakes.some((s) => s.zone === null || s.zone === z.zone),
    )
    for (const zone of frozen) {
      const w = zone.maxX - zone.minX
      const d = zone.maxZ - zone.minZ
      const h = zone.levels * LEVEL_H + 0.5
      const cx = (zone.minX + zone.maxX) / 2
      const cz = (zone.minZ + zone.maxZ) / 2
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        new THREE.MeshBasicMaterial({ color: COLORS.adjust, transparent: true, opacity: 0.08, depthWrite: false }),
      )
      box.position.set(cx, h / 2, cz)
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(box.geometry),
        new THREE.LineBasicMaterial({ color: COLORS.adjust }),
      )
      edges.position.copy(box.position)
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(w, d),
        new THREE.MeshBasicMaterial({
          color: COLORS.adjust,
          transparent: true,
          opacity: 0.35,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      )
      plane.rotation.x = -Math.PI / 2
      plane.position.set(cx, 0.1, cz)
      this.stocktakeGroup.add(box, edges, plane)
      this.scanPlanes.push({ mesh: plane, minY: 0.1, maxY: h - 0.05 })
    }
  }

  private syncTrucks() {
    const d = this.data
    if (!d) return
    const rcv = this.receivingTruck
    const shp = this.shippingTruck
    if (rcv) {
      rcv.sync(d.inboundWaitingCount > 0 || this.activeInbound > 0)
      const next = d.inboundWaiting[0]
      setLabel(
        rcv.tag,
        d.inboundWaitingCount > 0
          ? `🚚 入荷待ち ${d.inboundWaitingCount}件${next ? `（${next.partnerName}）` : ''}`
          : '🚚 荷降ろし中',
      )
    }
    if (shp) {
      if (this.activeOutbound === 0) shp.sync(d.outboundWaitingCount > 0)
      setLabel(shp.tag, d.outboundWaitingCount > 0 ? `🚚 出荷待ち ${d.outboundWaitingCount}件` : '🚚 積み込み中')
    }
  }

  // ------------------------------------------------------------ イベントの再生

  private playEvent(e: SceneEvent, delay: number, replay: boolean) {
    const cell = this.cells.get(e.locationId)
    if (!cell || !this.layout) return
    const qty = Math.abs(e.quantityChange)
    if (e.txType === 'ADJUST') {
      this.play(
        sequence([
          wait(delay),
          {
            dur: 0,
            end: () => this.pulse(e.locationId, COLORS.adjust, `棚卸調整 ${signed(e.quantityChange)}`),
          },
        ]),
      )
    } else if (e.txType === 'INBOUND') {
      this.playForklift(cell, e, qty, delay, 'in', replay)
    } else {
      this.playForklift(cell, e, qty, delay, 'out', replay)
    }
  }

  /**
   * 入庫：トラック → 扉の内側（荷降ろし）→ 棚。出庫：棚 → 扉の内側 → トラック（積み込み）。
   */
  private playForklift(cell: CellState, e: SceneEvent, qty: number, delay: number, dir: 'in' | 'out', replay: boolean) {
    const layout = this.layout!
    const truck = (dir === 'in' ? this.receivingTruck : this.shippingTruck)!
    const dock = dir === 'in' ? layout.receiving : layout.shipping
    const route = pathFromDock(layout, dock, cell.layout)
    const path = dir === 'in' ? route : [...route].reverse()
    const n = Math.max(1, Math.min(6, boxCount(qty)))
    const isDockCell = cell.layout.kind === 'receiving' || cell.layout.kind === 'shipping'
    const shelfY = cell.layout.y + (isDockCell ? 0.14 : 0.03)
    const cellPos = new THREE.Vector3(cell.layout.x, cell.layout.y, cell.layout.z)

    if (dir === 'in') this.activeInbound++
    else this.activeOutbound++

    const { group: fl, forks } = createForklift(this.mats)
    const cargo = boxStack(this.mats, n, 0, true)
    cargo.scale.setScalar(0.7)
    fl.visible = false
    const startPt = path[0]
    fl.position.set(startPt.x, 0, startPt.z)
    this.world.add(fl)

    const steps: Step[] = [wait(delay)]
    let truckWait = 0
    // トラックがいなければ先に到着させ、止まるまで待つ
    steps.push({
      dur: 0,
      end: () => {
        truckWait = truck.arrive()
      },
    })
    const waitTruck: Step = {
      dur: 0,
      start: () => {
        waitTruck.dur = truckWait
      },
    }
    steps.push(waitTruck)

    const forkWorld = () => forks.localToWorld(new THREE.Vector3(0, 0.02, -0.5))
    const attachCargo = () => {
      this.world.remove(cargo)
      cargo.position.set(0, 0.02, -0.5)
      cargo.scale.setScalar(0.7)
      forks.add(cargo)
    }
    const detachCargo = () => {
      const p = new THREE.Vector3()
      cargo.getWorldPosition(p)
      forks.remove(cargo)
      cargo.position.copy(p)
      this.world.add(cargo)
    }
    const moveCargo = (from: () => THREE.Vector3, to: () => THREE.Vector3, dur: number, fade?: 'in' | 'out'): Step => {
      let a = new THREE.Vector3()
      let b = new THREE.Vector3()
      return {
        dur,
        start: () => {
          a = from()
          b = to()
          if (cargo.parent !== this.world) {
            if (cargo.parent) cargo.parent.remove(cargo)
            this.world.add(cargo)
          }
        },
        update: (t) => {
          const k = ease(t)
          cargo.position.lerpVectors(a, b, k)
          cargo.position.y += Math.sin(Math.PI * k) * 0.3
          if (fade) cargo.scale.setScalar(0.7 * (fade === 'in' ? 0.4 + 0.6 * k : 1 - 0.6 * k))
        },
      }
    }

    // フォークリフトを向きを変えながら経路に沿って走らせる
    const drive = (pts: Vec2[], reverseLast = false): Step[] => {
      const out: Step[] = []
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]
        const b = pts[i]
        const len = Math.hypot(b.x - a.x, b.z - a.z)
        const backing = reverseLast && i === 1
        const yaw = Math.atan2(-(b.x - a.x), -(b.z - a.z)) + (backing ? Math.PI : 0)
        out.push({ dur: 0.25, start: () => (turnFrom = fl.rotation.y), update: (t) => turn(t, yaw) })
        out.push({
          dur: Math.max(0.2, len / FORKLIFT_SPEED),
          update: (t) => {
            const k = ease(t)
            fl.position.set(a.x + (b.x - a.x) * k, 0, a.z + (b.z - a.z) * k)
          },
        })
      }
      return out
    }
    let turnFrom = 0
    const turn = (t: number, yaw: number) => {
      let diff = yaw - turnFrom
      while (diff > Math.PI) diff -= 2 * Math.PI
      while (diff < -Math.PI) diff += 2 * Math.PI
      fl.rotation.y = turnFrom + diff * ease(t)
    }
    const liftTo = (y: number, dur = 0.8): Step => {
      let from = 0
      return { dur, start: () => (from = forks.position.y), update: (t) => (forks.position.y = from + (y - from) * ease(t)) }
    }
    const faceRack: Step = { dur: 0.3, start: () => (turnFrom = fl.rotation.y), update: (t) => turn(t, 0) }

    if (dir === 'in') {
      // 荷降ろし：トラックの荷台からフォークの上へ
      steps.push({
        dur: 0,
        start: () => {
          fl.visible = true
          fl.rotation.y = Math.PI // トラックの方を向く
          forks.position.y = 0.6
        },
      })
      steps.push(moveCargo(() => truck.back, forkWorld, 0.9, 'in'))
      steps.push({ dur: 0, start: attachCargo })
      steps.push(liftTo(0.1, 0.4))
      steps.push(...drive(path))
      steps.push(faceRack)
      steps.push(liftTo(shelfY + 0.08))
      steps.push(moveCargo(forkWorld, () => cellPos.clone().setY(shelfY), 0.6))
      steps.push({
        dur: 0,
        end: () => {
          this.world.remove(cargo)
          if (!replay) {
            const left = (this.pendingInbound.get(e.locationId) ?? 0) - e.quantityChange
            if (left > 0) this.pendingInbound.set(e.locationId, left)
            else this.pendingInbound.delete(e.locationId)
            this.refreshCell(e.locationId)
          }
          this.pulse(e.locationId, COLORS.inbound, `入庫 +${qty}`, e.itemName)
        },
      })
      steps.push(liftTo(0.1, 0.6))
    } else {
      steps.push({
        dur: 0,
        start: () => {
          fl.visible = true
          fl.rotation.y = 0
          forks.position.y = shelfY + 0.08
        },
      })
      steps.push({
        dur: 0,
        start: () => {
          cargo.position.copy(cellPos).setY(shelfY)
          this.world.add(cargo)
          this.pulse(e.locationId, COLORS.outbound, `出庫 −${qty}`, e.itemName)
        },
      })
      steps.push(moveCargo(() => cellPos.clone().setY(shelfY), forkWorld, 0.6))
      steps.push({ dur: 0, start: attachCargo })
      steps.push(liftTo(0.1))
      steps.push(...drive(path, true))
      // 積み込み：トラックの方を向いて荷台へ
      steps.push({ dur: 0.3, start: () => (turnFrom = fl.rotation.y), update: (t) => turn(t, Math.PI) })
      steps.push(liftTo(0.6, 0.4))
      steps.push({ dur: 0, start: detachCargo })
      steps.push(moveCargo(forkWorld, () => truck.back, 0.9, 'out'))
      steps.push({ dur: 0, start: () => this.world.remove(cargo) })
    }

    // フォークリフトは少し待ってから消える
    steps.push(wait(0.6))
    steps.push({
      dur: 0.4,
      update: (t) => fl.scale.setScalar(1 - t),
      end: () => {
        this.world.remove(fl)
        if (dir === 'in') {
          this.activeInbound--
          this.syncTrucks()
        } else {
          this.activeOutbound--
          // 最後の出庫が終わったら、トラックが出発する（待ちがあれば次のトラックが来る）
          if (this.activeOutbound === 0) {
            truck.depart(() => this.syncTrucks())
          }
        }
      },
    })
    this.play(sequence(steps))
  }

  /** セルを光らせて、文字を浮かび上がらせる */
  private pulse(locationId: number, color: number, text: string, sub?: string) {
    const cell = this.cells.get(locationId)
    if (!cell) return
    const dock = cell.layout.kind === 'receiving' || cell.layout.kind === 'shipping'
    const center = cell.hit.position.clone()
    const ring = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(dock ? 1.5 : CELL_W - 0.1, dock ? 0.9 : LEVEL_H - 0.1, CELL_D)),
      new THREE.LineBasicMaterial({ color, transparent: true }),
    )
    ring.position.copy(center)
    const glow = new THREE.Mesh(
      new THREE.BoxGeometry(dock ? 1.5 : CELL_W - 0.1, dock ? 0.9 : LEVEL_H - 0.1, CELL_D),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false }),
    )
    glow.position.copy(center)
    const tag = label(sub ? `${text}　${sub}` : text, 'wh3d-float')
    tag.element.style.setProperty('--c', `#${color.toString(16).padStart(6, '0')}`)
    tag.position.copy(center).setY(center.y + 0.6)
    this.world.add(ring, glow, tag)
    const ringMat = ring.material as THREE.LineBasicMaterial
    const glowMat = glow.material as THREE.MeshBasicMaterial
    this.play(
      sequence([
        {
          dur: 2.4,
          update: (t) => {
            const s = 1 + 0.15 * Math.sin(t * Math.PI * 4) * (1 - t)
            ring.scale.setScalar(s)
            glowMat.opacity = 0.35 * (1 - t)
            ringMat.opacity = 1 - t * t
            tag.position.y = center.y + 0.6 + t * 1.2
            tag.element.style.opacity = String(t < 0.7 ? 1 : (1 - t) / 0.3)
          },
          end: () => {
            this.world.remove(ring, glow, tag)
            tag.element.remove()
            ring.geometry.dispose()
            ringMat.dispose()
            glow.geometry.dispose()
            glowMat.dispose()
          },
        },
      ]),
    )
  }

  // ------------------------------------------------------------ 操作・描画ループ

  private placeOutline(box: THREE.LineSegments, locationId: number | null) {
    const cell = locationId == null ? undefined : this.cells.get(locationId)
    if (!cell) {
      box.visible = false
      return
    }
    const geo = cell.hit.geometry as THREE.BoxGeometry
    const { width, height, depth } = geo.parameters
    box.scale.set(width + 0.04, height + 0.04, depth + 0.04)
    box.position.copy(cell.hit.position)
    box.visible = true
  }

  private pick(clientX: number, clientY: number): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const hits = this.raycaster.intersectObjects([...this.cells.values()].map((c) => c.hit), false)
    return hits.length ? (hits[0].object.userData.locationId as number) : null
  }

  private onPointerMove = (ev: PointerEvent) => {
    const id = this.pick(ev.clientX, ev.clientY)
    if (id !== this.hoveredId) {
      this.hoveredId = id
      this.placeOutline(this.hoverBox, id)
      this.renderer.domElement.style.cursor = id == null ? 'grab' : 'pointer'
    }
    this.callbacks.onHover(id, ev.clientX, ev.clientY)
  }

  private onPointerLeave = () => {
    this.hoveredId = null
    this.hoverBox.visible = false
    this.callbacks.onHover(null, 0, 0)
  }

  private onPointerDown = (ev: PointerEvent) => {
    this.pointerDown = { x: ev.clientX, y: ev.clientY }
  }

  /** ドラッグ（視点の回転）ではなくクリックのときだけ選択する */
  private onPointerUp = (ev: PointerEvent) => {
    const down = this.pointerDown
    this.pointerDown = null
    if (!down || Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5) return
    const id = this.pick(ev.clientX, ev.clientY)
    this.select(id)
    this.callbacks.onSelect(id)
  }

  private resize() {
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    if (!w || !h) return
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
    this.labelRenderer.setSize(w, h)
  }

  private loop = () => {
    if (this.disposed) return
    this.frame = requestAnimationFrame(this.loop)
    // タブが裏にあった後などで間隔が空いても、一度に進めすぎない
    const rawDt = Math.min(this.clock.getDelta(), 0.1)
    const dt = this.paused ? 0 : rawDt
    const tween = this.camTween
    if (tween) {
      tween.t += rawDt
      const k = ease(Math.min(1, tween.t / tween.dur))
      this.controls.target.lerpVectors(tween.fromT, tween.toT, k)
      this.camera.position.lerpVectors(tween.fromP, tween.toP, k)
      if (tween.t >= tween.dur) this.camTween = null
    }
    // 実行中に play() で追加されたアニメーションを消さないよう、先に取り出してから進める
    const running = this.anims
    this.anims = []
    const unfinished = running.filter((a) => !a(dt))
    this.anims = unfinished.concat(this.anims)
    const time = this.clock.elapsedTime
    for (const s of this.scanPlanes) {
      s.mesh.position.y = s.minY + (s.maxY - s.minY) * (0.5 - 0.5 * Math.cos(time * 1.4))
    }
    this.controls.update()
    this.renderer.render(this.scene, this.camera)
    this.labelRenderer.render(this.scene, this.camera)
  }
}

function zoneTitle(zone: ZoneLayout): string {
  switch (zone.kind) {
    case 'receiving':
      return `入荷場（${zone.zone}）`
    case 'shipping':
      return `出荷場（${zone.zone}）`
    case 'cold':
      return `❄ ${zone.zone}エリア`
    default:
      return `${zone.zone} エリア`
  }
}

const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`)

/** ツールチップ用：ロケーションの在庫行 */
export function stockAt(data: WarehouseSceneData | null, locationId: number): SceneStock[] {
  return data ? data.stock.filter((s) => s.locationId === locationId) : []
}
