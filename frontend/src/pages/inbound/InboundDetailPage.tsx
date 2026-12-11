import { ArrowLeftOutlined, CheckOutlined } from '@ant-design/icons'
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  InputNumber,
  Popconfirm,
  Result,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from 'antd'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { INBOUND_STATUS, inboundApi, type InboundDetail, type InboundLine } from '../../api/inbound'
import type { Location } from '../../api/masters'
import { useAuth } from '../../auth/AuthContext'
import MasterSelect from '../../components/MasterSelect'

/** 入荷実績の入力値（明細 ID ごと） */
type ReceiveInput = Record<number, { qty: number | null; locationId?: number }>

const fmt = (v: string | null) => (v ? new Date(v).toLocaleString('ja-JP') : '—')
const locationLabel = (l: Location) => `${l.code}（${l.zone}）`

export default function InboundDetailPage() {
  const { id } = useParams()
  const orderId = Number(id)
  const navigate = useNavigate()
  const { user } = useAuth()
  const { message } = App.useApp()

  const [order, setOrder] = useState<InboundDetail | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [input, setInput] = useState<ReceiveInput>({})
  const [submitting, setSubmitting] = useState(false)
  /** 入力チェックで問題があった明細 ID */
  const [invalid, setInvalid] = useState<Set<number>>(new Set())

  const applyOrder = (o: InboundDetail) => {
    setOrder(o)
    // 入荷数量の初期値は予定数量
    setInput(Object.fromEntries(o.lines.map((l) => [l.id, { qty: l.plannedQty }])))
    setInvalid(new Set())
  }

  useEffect(() => {
    inboundApi
      .get(orderId)
      .then(applyOrder)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) setNotFound(true)
        else message.error(e instanceof Error ? e.message : '読み込みに失敗しました')
      })
  }, [orderId, message])

  if (notFound) {
    return <Result status="404" title="入荷予定が見つかりません" extra={<Button onClick={() => navigate('/inbound')}>一覧へ戻る</Button>} />
  }
  if (!order) return <Spin />

  const editable = order.status === 'PLANNED'
  const setLine = (lineId: number, patch: Partial<ReceiveInput[number]>) =>
    setInput((prev) => ({ ...prev, [lineId]: { ...prev[lineId], ...patch } }))

  /** 全明細に同じロケーションを設定 */
  const setAllLocations = (locationId: number | undefined) =>
    setInput((prev) =>
      Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, { ...v, locationId }])) as ReceiveInput,
    )

  const receive = async () => {
    const bad = new Set(
      order.lines
        .filter((l) => {
          const v = input[l.id]
          return v.qty === null || (v.qty > 0 && !v.locationId)
        })
        .map((l) => l.id),
    )
    setInvalid(bad)
    if (bad.size > 0) {
      message.error('入荷数量と、数量が 1 以上の明細のロケーションを入力してください')
      return
    }
    setSubmitting(true)
    try {
      const updated = await inboundApi.receive(
        order.id,
        order.lines.map((l) => ({
          lineId: l.id,
          receivedQty: input[l.id].qty!,
          locationId: input[l.id].qty! > 0 ? input[l.id].locationId : undefined,
        })),
      )
      applyOrder(updated)
      message.success('入荷を確定しました。在庫に反映されています')
    } catch (e) {
      message.error(e instanceof Error ? e.message : '確定に失敗しました')
    } finally {
      setSubmitting(false)
    }
  }

  const cancel = async () => {
    try {
      applyOrder(await inboundApi.cancel(order.id))
      message.success('入荷予定を取消しました')
    } catch (e) {
      message.error(e instanceof Error ? e.message : '取消に失敗しました')
    }
  }

  const status = INBOUND_STATUS[order.status]

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Button type="link" icon={<ArrowLeftOutlined />} onClick={() => navigate('/inbound')} style={{ padding: 0 }}>
        入荷一覧へ戻る
      </Button>

      <Card
        title={
          <Space>
            入荷 {order.orderNo}
            <Tag color={status.color}>{status.label}</Tag>
          </Space>
        }
        extra={
          editable &&
          user?.role === 'ADMIN' && (
            <Popconfirm title="この入荷予定を取消しますか？" okText="取消する" cancelText="やめる" onConfirm={cancel}>
              <Button danger>取消</Button>
            </Popconfirm>
          )
        }
      >
        <Descriptions column={{ xs: 1, md: 3 }} size="small">
          <Descriptions.Item label="仕入先">
            {order.supplierCode} {order.supplierName}
          </Descriptions.Item>
          <Descriptions.Item label="入荷予定日">{order.scheduledDate}</Descriptions.Item>
          <Descriptions.Item label="登録">
            {order.createdBy}（{fmt(order.createdAt)}）
          </Descriptions.Item>
          {order.receivedAt && (
            <Descriptions.Item label="入荷確定">
              {order.receivedBy}（{fmt(order.receivedAt)}）
            </Descriptions.Item>
          )}
          {order.note && (
            <Descriptions.Item label="備考" span={3}>
              {order.note}
            </Descriptions.Item>
          )}
        </Descriptions>
      </Card>

      <Card
        title={editable ? '入荷実績登録（検品・入庫）' : '明細'}
        extra={
          editable && (
            <Space>
              <Typography.Text type="secondary">ロケーション一括指定</Typography.Text>
              <MasterSelect<Location>
                resource="locations"
                labelOf={locationLabel}
                placeholder="全明細に設定"
                style={{ width: 200 }}
                onChange={setAllLocations}
              />
            </Space>
          )
        }
      >
        {editable && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            title="実際に届いた数量と、置いたロケーションを入力して「入荷確定」を押してください。届かなかった商品は 0 にします。"
          />
        )}
        <Table<InboundLine>
          rowKey="id"
          size="middle"
          pagination={false}
          dataSource={order.lines}
          columns={[
            { title: '#', dataIndex: 'lineNo', width: 50 },
            { title: '商品コード', dataIndex: 'itemCode', width: 120 },
            { title: '商品名', dataIndex: 'itemName' },
            {
              title: '予定数量',
              dataIndex: 'plannedQty',
              width: 100,
              align: 'right',
              render: (v: number, l) => `${v} ${l.unit}`,
            },
            {
              title: '入荷数量',
              width: 140,
              align: 'right',
              render: (_, l) =>
                editable ? (
                  <InputNumber
                    min={0}
                    value={input[l.id]?.qty}
                    onChange={(qty) => setLine(l.id, { qty })}
                    status={invalid.has(l.id) && input[l.id]?.qty === null ? 'error' : undefined}
                    style={{ width: 110 }}
                  />
                ) : (
                  (l.receivedQty ?? '—')
                ),
            },
            {
              title: '差異',
              width: 80,
              align: 'right',
              render: (_, l) => {
                const received = editable ? input[l.id]?.qty : l.receivedQty
                if (received === null || received === undefined) return '—'
                const diff = received - l.plannedQty
                return <span style={{ color: diff < 0 ? '#cf1322' : diff > 0 ? '#d46b08' : undefined }}>{diff > 0 ? `+${diff}` : diff}</span>
              },
            },
            {
              title: 'ロケーション',
              width: 220,
              render: (_, l) =>
                editable ? (
                  <MasterSelect<Location>
                    resource="locations"
                    labelOf={locationLabel}
                    value={input[l.id]?.locationId}
                    onChange={(locationId) => setLine(l.id, { locationId })}
                    disabled={input[l.id]?.qty === 0}
                    status={invalid.has(l.id) && !input[l.id]?.locationId ? 'error' : undefined}
                    placeholder="棚番を検索"
                    style={{ width: 200 }}
                  />
                ) : (
                  (l.locationCode ?? '—')
                ),
            },
          ]}
        />
        {editable && (
          <div style={{ marginTop: 16, textAlign: 'right' }}>
            <Popconfirm
              title="入荷を確定しますか？"
              description="確定すると在庫に反映され、取り消せません。"
              okText="確定する"
              cancelText="やめる"
              onConfirm={receive}
            >
              <Button type="primary" icon={<CheckOutlined />} loading={submitting}>
                入荷確定
              </Button>
            </Popconfirm>
          </div>
        )}
      </Card>
    </Space>
  )
}
