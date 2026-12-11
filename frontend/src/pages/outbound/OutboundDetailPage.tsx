import { ArrowLeftOutlined, CarOutlined, LockOutlined, PrinterOutlined } from '@ant-design/icons'
import { Alert, App, Button, Card, Descriptions, Popconfirm, Result, Space, Spin, Steps, Table, Tag } from 'antd'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { OUTBOUND_STATUS, outboundApi, type OutboundDetail, type OutboundLine, type Pick } from '../../api/outbound'
import { useAuth } from '../../auth/AuthContext'

const fmt = (v: string | null) => (v ? new Date(v).toLocaleString('ja-JP') : '')
const STEP_INDEX = { ORDERED: 0, ALLOCATED: 1, SHIPPED: 2, CANCELLED: 0 } as const

export default function OutboundDetailPage() {
  const { id } = useParams()
  const orderId = Number(id)
  const navigate = useNavigate()
  const { user } = useAuth()
  const { message } = App.useApp()

  const [order, setOrder] = useState<OutboundDetail | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 引当できなかったときのメッセージ（画面に残して見せる） */
  const [allocError, setAllocError] = useState<string | null>(null)

  useEffect(() => {
    outboundApi
      .get(orderId)
      .then(setOrder)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) setNotFound(true)
        else message.error(e instanceof Error ? e.message : '読み込みに失敗しました')
      })
  }, [orderId, message])

  if (notFound) {
    return (
      <Result
        status="404"
        title="出荷指示が見つかりません"
        extra={<Button onClick={() => navigate('/outbound')}>一覧へ戻る</Button>}
      />
    )
  }
  if (!order) return <Spin />

  const run = async (action: (id: number) => Promise<OutboundDetail>, success: string) => {
    setBusy(true)
    setAllocError(null)
    try {
      setOrder(await action(order.id))
      message.success(success)
    } catch (e) {
      const msg = e instanceof Error ? e.message : '処理に失敗しました'
      if (action === outboundApi.allocate) setAllocError(msg)
      else message.error(msg)
    } finally {
      setBusy(false)
    }
  }

  const status = OUTBOUND_STATUS[order.status]
  const cancellable = (order.status === 'ORDERED' || order.status === 'ALLOCATED') && user?.role === 'ADMIN'

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Button type="link" icon={<ArrowLeftOutlined />} onClick={() => navigate('/outbound')} style={{ padding: 0 }}>
        出荷一覧へ戻る
      </Button>

      <Card
        title={
          <Space>
            出荷 {order.orderNo}
            <Tag color={status.color}>{status.label}</Tag>
          </Space>
        }
        extra={
          cancellable && (
            <Popconfirm
              title="この出荷指示を取消しますか？"
              description={order.status === 'ALLOCATED' ? '引当済みの在庫は解除されます。' : undefined}
              okText="取消する"
              cancelText="やめる"
              onConfirm={() => run(outboundApi.cancel, '出荷指示を取消しました')}
            >
              <Button danger>取消</Button>
            </Popconfirm>
          )
        }
      >
        {order.status === 'CANCELLED' ? (
          <Alert type="warning" showIcon title="この出荷指示は取消されています" style={{ marginBottom: 16 }} />
        ) : (
          <Steps
            size="small"
            current={STEP_INDEX[order.status]}
            status={order.status === 'SHIPPED' ? 'finish' : 'process'}
            style={{ marginBottom: 24, maxWidth: 720 }}
            items={[
              { title: '出荷指示', content: `${order.createdBy} ${fmt(order.createdAt)}` },
              { title: '引当', content: order.allocatedBy ? `${order.allocatedBy} ${fmt(order.allocatedAt)}` : '' },
              { title: '出荷', content: order.shippedBy ? `${order.shippedBy} ${fmt(order.shippedAt)}` : '' },
            ]}
          />
        )}
        <Descriptions column={{ xs: 1, md: 3 }} size="small">
          <Descriptions.Item label="出荷先">
            {order.customerCode} {order.customerName}
          </Descriptions.Item>
          <Descriptions.Item label="出荷予定日">{order.scheduledDate}</Descriptions.Item>
          {order.note && <Descriptions.Item label="備考">{order.note}</Descriptions.Item>}
        </Descriptions>
      </Card>

      <Card
        title="明細"
        extra={
          order.status === 'ORDERED' && (
            <Button type="primary" icon={<LockOutlined />} loading={busy} onClick={() => run(outboundApi.allocate, '引当しました。ピッキングリストを確認してください')}>
              引当
            </Button>
          )
        }
      >
        {allocError && (
          <Alert
            type="error"
            showIcon
            closable={{ onClose: () => setAllocError(null) }}
            title="引当できませんでした"
            description={allocError}
            style={{ marginBottom: 16 }}
          />
        )}
        <Table<OutboundLine>
          rowKey="id"
          size="middle"
          pagination={false}
          dataSource={order.lines}
          columns={[
            { title: '#', dataIndex: 'lineNo', width: 50 },
            { title: '商品コード', dataIndex: 'itemCode', width: 130 },
            { title: '商品名', dataIndex: 'itemName' },
            {
              title: '数量',
              dataIndex: 'orderedQty',
              width: 110,
              align: 'right',
              render: (v: number, l) => `${v} ${l.unit}`,
            },
          ]}
        />
      </Card>

      {order.picks.length > 0 && (
        <Card
          title="ピッキングリスト"
          extra={
            <Space>
              <Button icon={<PrinterOutlined />} onClick={() => window.print()}>
                印刷
              </Button>
              {order.status === 'ALLOCATED' && (
                <Popconfirm
                  title="出荷を確定しますか？"
                  description="ピッキングした在庫が減ります。取り消せません。"
                  okText="確定する"
                  cancelText="やめる"
                  onConfirm={() => run(outboundApi.ship, '出荷を確定しました。在庫に反映されています')}
                >
                  <Button type="primary" icon={<CarOutlined />} loading={busy}>
                    出荷確定
                  </Button>
                </Popconfirm>
              )}
            </Space>
          }
        >
          {order.status === 'ALLOCATED' && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 16 }}
              title="棚番の順に商品を集めてください。すべて集めたら「出荷確定」を押します。"
            />
          )}
          <Table<Pick>
            rowKey={(p) => `${p.lineId}-${p.locationId}`}
            size="middle"
            pagination={false}
            dataSource={order.picks}
            columns={[
              { title: '棚番', dataIndex: 'locationCode', width: 120, render: (v: string) => <strong>{v}</strong> },
              { title: 'エリア', dataIndex: 'zone', width: 90 },
              { title: '商品コード', dataIndex: 'itemCode', width: 130 },
              { title: '商品名', dataIndex: 'itemName' },
              {
                title: 'ピッキング数',
                dataIndex: 'qty',
                width: 120,
                align: 'right',
                render: (v: number, p) => `${v} ${p.unit}`,
              },
            ]}
          />
        </Card>
      )}
    </Space>
  )
}
