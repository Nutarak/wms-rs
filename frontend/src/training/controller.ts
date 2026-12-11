/**
 * トレーニングの進行役。シナリオの各手順を、3D シーンに反映する。
 *
 * 実際のアプリの 3D 画面は、データベースの在庫履歴を一定間隔で読み込んで動く。
 * ここでは代わりに、シナリオが持つ「手順ごとの状態」を同じ形のデータ（WarehouseSceneData）に変換して渡す。
 * 同じ描画エンジンを使うので、見た目も動きも本物と同じになる。
 *
 * 手順 i の開始時点の状態は、初期状態に手順 0〜i-1 の effect を順に適用したもの。
 * なので、どの手順へ飛んでも・戻っても、同じ状態から再生できる。
 */
import type { SceneEvent, SceneStock, WarehouseSceneData } from '../api/warehouse'
import type { WarehouseScene } from '../warehouse3d/WarehouseScene'
import type { PlannedEvent, Scenario, SimState, TrainingStep } from './types'

export class TrainingController {
  /** states[i] = 手順 i の開始時点。states[steps.length] = 最後の手順が終わった後 */
  readonly states: SimState[]
  private current: WarehouseSceneData | null = null
  private readonly scene: WarehouseScene
  private readonly scenario: Scenario

  constructor(scene: WarehouseScene, scenario: Scenario) {
    this.scene = scene
    this.scenario = scenario
    this.states = [scenario.initial]
    for (const step of scenario.steps) {
      const prev = this.states[this.states.length - 1]
      this.states.push(step.effect ? step.effect(prev) : prev)
    }
  }

  /** いま 3D に出している状態（ツールチップ用） */
  get data(): WarehouseSceneData | null {
    return this.current
  }

  /** 手順 index の最初から再生する（戻る・飛ばす・もう一度見る、すべてこれ） */
  go(index: number) {
    const step = this.scenario.steps[index]
    if (!step) return
    const before = this.states[index]
    const after = this.states[index + 1]
    const planned = step.events?.(before) ?? []

    // 1. 手順の開始時点の状態に、アニメーションなしで戻す
    this.current = this.toData(before, [], index)
    this.scene.setPaused(false)
    this.scene.reset(this.current)
    this.scene.select(this.locationId(step.highlight))

    // 2. カメラを動かす
    this.focus(step)

    // 3. この手順の変化をアニメーション付きで反映する
    if (planned.length > 0 || after !== before) {
      this.current = this.toData(after, planned, index)
      this.scene.update(this.current, { animateEvents: true })
    }
  }

  private focus(step: TrainingStep) {
    const f = step.focus
    if (f.kind === 'overview') this.scene.focusOverview()
    else if (f.kind === 'dock') this.scene.focusDock(f.dock)
    else {
      const id = this.locationId(f.code)
      if (id == null) return
      if (f.kind === 'route') this.scene.focusRoute(f.dock, id)
      else this.scene.focusLocation(id)
    }
  }

  private locationId(code: string | undefined): number | null {
    if (!code) return null
    return this.scenario.locations.find((l) => l.code === code)?.id ?? null
  }

  /** シナリオの状態 → API と同じ形のデータ */
  private toData(state: SimState, planned: PlannedEvent[], stepIndex: number): WarehouseSceneData {
    const byCode = new Map(this.scenario.locations.map((l) => [l.code, l]))
    const stock: SceneStock[] = state.stock.flatMap((s) => {
      const loc = byCode.get(s.code)
      return loc
        ? [
            {
              locationId: loc.id,
              itemId: hash(s.itemCode),
              itemCode: s.itemCode,
              itemName: s.itemName,
              unit: s.unit,
              quantity: s.quantity,
              allocatedQty: s.allocatedQty,
            },
          ]
        : []
    })
    // 履歴 ID は、手順ごとに重ならない大きな数にする
    const base = 1000 + stepIndex * 100
    const events: SceneEvent[] = planned.flatMap((p, i) => {
      const loc = byCode.get(p.code)
      return loc
        ? [
            {
              id: base + i + 1,
              txType: p.txType,
              locationId: loc.id,
              locationCode: p.code,
              itemCode: p.itemCode,
              itemName: p.itemName,
              quantityChange: p.change,
              quantityAfter: p.after,
              refNo: p.refNo,
              createdBy: 'training',
              createdAt: new Date().toISOString(),
            },
          ]
        : []
    })
    return {
      latestTxId: base + planned.length,
      locations: this.scenario.locations.map(({ id, code, zone }) => ({ id, code, zone })),
      stock,
      stocktakes: state.stocktakes ?? [],
      inboundWaiting: state.inboundWaiting,
      inboundWaitingCount: state.inboundWaiting.length,
      outboundWaiting: state.outboundWaiting,
      outboundWaitingCount: state.outboundWaiting.length,
      events,
    }
  }
}

/** 商品コードから、重ならない程度の数値 ID を作る */
function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}
