import { AimOutlined, HistoryOutlined, LockOutlined } from '@ant-design/icons'
import { Alert, App, Badge, Button, Card, Col, Descriptions, Empty, List, Row, Space, Table, Tag, Typography } from 'antd'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { TX_TYPE } from '../../api/inventory'
import { fetchWarehouseScene, type SceneEvent, type WarehouseSceneData } from '../../api/warehouse'
import { WarehouseScene, stockAt } from '../../warehouse3d/WarehouseScene'
import './warehouse3d.css'

const POLL_MS = 3000
/** 他の画面から戻ってきたときに再生する最大件数 */
const MAX_CATCH_UP = 10
const LAST_TX_KEY = 'wms.wh3d.lastTxId'
const LOG_SIZE = 30

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('ja-JP')

function Legend() {
  const swatch = (color: string, text: string, border?: string) => (
    <Space size={6}>
      <span className="wh3d-swatch" style={{ background: color, borderColor: border ?? color }} />
      <span>{text}</span>
    </Space>
  )
  return (
    <Space orientation="vertical" size={4} style={{ fontSize: 13 }}>
      {swatch('#c8a171', '在庫（箱 1 個 ≒ 20）')}
      {swatch('#fa8c16', '引当済み（出荷待ち）')}
      {swatch('#d9f7be', '入荷場', '#95de64')}
      {swatch('#ffe7ba', '出荷場', '#ffc069')}
      {swatch('#c6ecfa', '冷蔵エリア', '#69c0ff')}
      {swatch('rgba(146,84,222,0.25)', '棚卸中（入出庫停止）', '#9254de')}
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        ドラッグで回転・右ドラッグで移動・ホイールで拡大
      </Typography.Text>
    </Space>
  )
}

export default function Warehouse3DPage() {
  const { message } = App.useApp()
  const containerRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<WarehouseScene | null>(null)
  const [data, setData] = useState<WarehouseSceneData | null>(null)
  const dataRef = useRef<WarehouseSceneData | null>(null)
  const [log, setLog] = useState<SceneEvent[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [hover, setHover] = useState<{ id: number; x: number; y: number } | null>(null)
  const [online, setOnline] = useState(true)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)

  const addLog = useCallback((events: SceneEvent[]) => {
    if (events.length === 0) return
    setLog((prev) => {
      const seen = new Set(prev.map((e) => e.id))
      return [...events.filter((e) => !seen.has(e.id)).reverse(), ...prev].slice(0, LOG_SIZE)
    })
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const scene = new WarehouseScene(container, {
      onHover: (id, x, y) => setHover(id == null ? null : { id, x, y }),
      onSelect: setSelectedId,
    })
    sceneRef.current = scene

    let stopped = false
    let timer: number | undefined
    let lastTxId: number | null = null
    {
      const saved = Number(sessionStorage.getItem(LAST_TX_KEY))
      if (saved > 0) lastTxId = saved
    }

    const poll = async (first: boolean) => {
      try {
        const res = await fetchWarehouseScene(lastTxId == null ? {} : { sinceId: lastTxId })
        if (stopped) return
        // デモ環境は起動時にデータを作り直すので、ID が巻き戻ったら履歴は再生しない
        let events = lastTxId != null && res.latestTxId >= lastTxId ? res.events : []
        if (first) events = events.slice(-MAX_CATCH_UP)
        const view = { ...res, events }
        scene.update(view, { animateEvents: true })
        if (first && events.length > 0) {
          message.info(`前回の表示以降の操作 ${events.length} 件を再生します`)
        }
        addLog(events)
        lastTxId = res.latestTxId
        sessionStorage.setItem(LAST_TX_KEY, String(res.latestTxId))
        dataRef.current = view
        setData(view)
        setOnline(true)
        setUpdatedAt(new Date())
      } catch {
        if (!stopped) setOnline(false)
      } finally {
        if (!stopped) timer = window.setTimeout(() => poll(false), POLL_MS)
      }
    }
    poll(true)

    return () => {
      stopped = true
      window.clearTimeout(timer)
      scene.dispose()
      sceneRef.current = null
    }
  }, [addLog, message])

  const replay = async () => {
    try {
      const res = await fetchWarehouseScene({ recent: 8 })
      if (res.events.length === 0) {
        message.info('在庫の操作履歴がまだありません')
        return
      }
      sceneRef.current?.update(res, { replay: true })
      message.info(`直近の操作 ${res.events.length} 件を再生します（在庫数は変わりません）`)
    } catch (e) {
      message.error(e instanceof Error ? e.message : '読み込みに失敗しました')
    }
  }

  const selectLocation = (id: number | null) => {
    setSelectedId(id)
    sceneRef.current?.select(id)
  }

  const selected = data?.locations.find((l) => l.id === selectedId) ?? null
  const selectedStock = selected ? stockAt(data, selected.id) : []
  const hovered = hover ? data?.locations.find((l) => l.id === hover.id) : undefined
  const hoveredStock = hover ? stockAt(data, hover.id) : []
  const frozenZone = (zone: string) => data?.stocktakes.some((s) => s.zone === null || s.zone === zone) ?? false

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Row justify="space-between" align="middle" gutter={[8, 8]}>
        <Col>
          <Typography.Title level={4} style={{ marginBottom: 0 }}>
            3D 倉庫ビュー
          </Typography.Title>
          <Typography.Text type="secondary">
            入荷・出荷・棚卸の操作が、{POLL_MS / 1000} 秒ごとにこの画面へ反映されます
          </Typography.Text>
        </Col>
        <Col>
          <Space wrap>
            <Badge
              status={online ? 'processing' : 'error'}
              text={
                online
                  ? `自動更新中${updatedAt ? `（${updatedAt.toLocaleTimeString('ja-JP')}）` : ''}`
                  : '接続できません（再試行中）'
              }
            />
            <Button icon={<HistoryOutlined />} onClick={replay}>
              直近の操作を再生
            </Button>
            <Button icon={<AimOutlined />} onClick={() => sceneRef.current?.resetView()}>
              視点リセット
            </Button>
          </Space>
        </Col>
      </Row>

      <Alert
        type="info"
        showIcon
        closable
        title={
          <span>
            別のタブで <Link to="/inbound">入荷</Link>・<Link to="/outbound">出荷</Link>・
            <Link to="/stocktake">棚卸</Link> を操作すると、フォークリフトやトラックが動きます。
            他の画面から戻ってきたときも、その間の操作をまとめて再生します。
          </span>
        }
      />

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={17}>
          <Card styles={{ body: { padding: 0 } }}>
            <div ref={containerRef} className="wh3d-canvas" />
          </Card>
        </Col>
        <Col xs={24} xl={7}>
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Card size="small" title="凡例">
              <Legend />
            </Card>

            <Card
              size="small"
              title="ロケーション"
              extra={selected && <Button size="small" type="link" onClick={() => selectLocation(null)}>選択解除</Button>}
            >
              {selected ? (
                <Space orientation="vertical" style={{ width: '100%' }}>
                  <Descriptions size="small" column={1}>
                    <Descriptions.Item label="棚番">{selected.code}</Descriptions.Item>
                    <Descriptions.Item label="エリア">
                      {selected.zone}
                      {frozenZone(selected.zone) && (
                        <Tag color="purple" icon={<LockOutlined />} style={{ marginLeft: 8 }}>
                          棚卸中
                        </Tag>
                      )}
                    </Descriptions.Item>
                  </Descriptions>
                  <Table
                    size="small"
                    rowKey="itemId"
                    pagination={false}
                    dataSource={selectedStock}
                    locale={{ emptyText: '在庫なし' }}
                    columns={[
                      { title: '商品', dataIndex: 'itemName', ellipsis: true },
                      { title: '在庫', dataIndex: 'quantity', align: 'right', width: 60 },
                      {
                        title: '引当',
                        dataIndex: 'allocatedQty',
                        align: 'right',
                        width: 60,
                        render: (v: number) => (v > 0 ? <Typography.Text type="warning">{v}</Typography.Text> : 0),
                      },
                    ]}
                  />
                </Space>
              ) : (
                <Typography.Text type="secondary">棚や床の区画をクリックすると、在庫を表示します</Typography.Text>
              )}
            </Card>

            <Card size="small" title="入出荷の状況">
              <Descriptions size="small" column={1}>
                <Descriptions.Item label="入荷待ち（本日まで）">{data?.inboundWaitingCount ?? '-'} 件</Descriptions.Item>
                <Descriptions.Item label="出荷待ち（引当済）">{data?.outboundWaitingCount ?? '-'} 件</Descriptions.Item>
                <Descriptions.Item label="棚卸中">
                  {data && data.stocktakes.length > 0
                    ? data.stocktakes.map((s) => (
                        <Link key={s.id} to={`/stocktake/${s.id}`} style={{ marginRight: 8 }}>
                          {s.stocktakeNo}（{s.zone ?? '全エリア'} {s.countedCount}/{s.lineCount}）
                        </Link>
                      ))
                    : 'なし'}
                </Descriptions.Item>
              </Descriptions>
            </Card>

            <Card size="small" title="操作ログ（この画面を開いてから）">
              {log.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="まだ操作はありません" />
              ) : (
                <List
                  size="small"
                  dataSource={log}
                  style={{ maxHeight: 320, overflow: 'auto' }}
                  renderItem={(e) => (
                    <List.Item
                      style={{ cursor: 'pointer', paddingInline: 0 }}
                      onClick={() => selectLocation(e.locationId)}
                    >
                      <Space size={6} wrap style={{ fontSize: 12 }}>
                        <Typography.Text type="secondary">{timeOf(e.createdAt)}</Typography.Text>
                        <Tag color={TX_TYPE[e.txType].color} style={{ marginInlineEnd: 0 }}>
                          {TX_TYPE[e.txType].label}
                        </Tag>
                        <span>
                          {e.locationCode} {e.itemName}{' '}
                          <b>{e.quantityChange > 0 ? `+${e.quantityChange}` : e.quantityChange}</b>
                        </span>
                        {e.refNo && <Typography.Text type="secondary">{e.refNo}</Typography.Text>}
                      </Space>
                    </List.Item>
                  )}
                />
              )}
            </Card>
          </Space>
        </Col>
      </Row>

      {hover && hovered && (
        <div className="wh3d-tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
          <div className="wh3d-tooltip-title">
            {hovered.code}（{hovered.zone}）{frozenZone(hovered.zone) && ' 🔒棚卸中'}
          </div>
          {hoveredStock.length === 0 ? (
            <div>在庫なし</div>
          ) : (
            hoveredStock.map((s) => (
              <div key={s.itemId}>
                {s.itemName}：{s.quantity}
                {s.unit}
                {s.allocatedQty > 0 && <span className="wh3d-tooltip-alloc">（引当 {s.allocatedQty}）</span>}
              </div>
            ))
          )}
        </div>
      )}
    </Space>
  )
}
