import {
  AlertOutlined,
  CarOutlined,
  ClockCircleOutlined,
  InboxOutlined,
  LockOutlined,
  ShoppingOutlined,
  WarningFilled,
} from '@ant-design/icons'
import { Alert, App, Card, Col, Empty, List, Row, Space, Spin, Statistic, Typography } from 'antd'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { fetchDashboard, type DashboardSummary } from '../api/dashboard'
import { useAuth } from '../auth/AuthContext'
import MovementChart from '../components/MovementChart'

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

function formatToday(iso: string) {
  const d = new Date(`${iso}T00:00:00`)
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`
}

/** 遅延などの注意事項。色だけでなくアイコンと文字でも示す */
function Warn({ children }: { children: ReactNode }) {
  return (
    <Typography.Text type="danger" style={{ fontSize: 12 }}>
      <WarningFilled /> {children}
    </Typography.Text>
  )
}

interface TileProps {
  title: string
  icon: ReactNode
  value: number
  to: string
  footer: ReactNode
}

function Tile({ title, icon, value, to, footer }: TileProps) {
  const navigate = useNavigate()
  return (
    <Card hoverable onClick={() => navigate(to)} style={{ height: '100%' }}>
      <Statistic
        title={
          <Space>
            {icon}
            {title}
          </Space>
        }
        value={value}
        suffix="件"
      />
      <div style={{ marginTop: 8, minHeight: 22 }}>{footer}</div>
    </Card>
  )
}

export default function DashboardPage() {
  const { user } = useAuth()
  const { message } = App.useApp()
  const [data, setData] = useState<DashboardSummary | null>(null)

  useEffect(() => {
    fetchDashboard()
      .then(setData)
      .catch((e) => message.error(e instanceof Error ? e.message : '読み込みに失敗しました'))
  }, [message])

  if (!data) return <Spin />

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <div>
        <Typography.Title level={4} style={{ marginBottom: 0 }}>
          ダッシュボード
        </Typography.Title>
        <Typography.Text type="secondary">
          {formatToday(data.today)}　{user?.displayName} さん
        </Typography.Text>
      </div>

      {data.activeStocktakes.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={
            <span>
              棚卸中：
              {data.activeStocktakes.map((s, i) => (
                <span key={s.id}>
                  {i > 0 && '、'}
                  <Link to={`/stocktake/${s.id}`}>
                    {s.stocktakeNo}（{s.zone ?? '全エリア'}）
                  </Link>
                </span>
              ))}
              　対象エリアは入庫・引当・出荷を停止しています
            </span>
          }
        />
      )}

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} xl={6}>
          <Tile
            title="本日の入荷予定"
            icon={<InboxOutlined />}
            value={data.inboundDueToday}
            to="/inbound"
            footer={
              <Space size="middle">
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  本日入荷済 {data.inboundReceivedToday} 件
                </Typography.Text>
                {data.inboundOverdue > 0 && <Warn>遅延 {data.inboundOverdue} 件</Warn>}
              </Space>
            }
          />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Tile
            title="本日の出荷予定"
            icon={<CarOutlined />}
            value={data.outboundDueToday}
            to="/outbound"
            footer={
              <Space size="middle">
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  本日出荷済 {data.outboundShippedToday} 件
                </Typography.Text>
                {data.outboundOverdue > 0 && <Warn>遅延 {data.outboundOverdue} 件</Warn>}
              </Space>
            }
          />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Tile
            title="引当待ち"
            icon={<LockOutlined />}
            value={data.outboundUnallocated}
            to="/outbound"
            footer={
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                <ClockCircleOutlined /> 在庫の引当が済んでいない出荷指示
              </Typography.Text>
            }
          />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Tile
            title="ピッキング待ち"
            icon={<ShoppingOutlined />}
            value={data.outboundAllocated}
            to="/outbound"
            footer={
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                <ClockCircleOutlined /> 引当済み・出荷確定前の出荷指示
              </Typography.Text>
            }
          />
        </Col>
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={15}>
          <Card title="直近 7 日間の入出庫数" style={{ height: '100%' }}>
            <MovementChart data={data.movements} />
          </Card>
        </Col>
        <Col xs={24} xl={9}>
          <Card
            title={
              <Space>
                <AlertOutlined />
                在庫アラート
                {data.lowStockCount > 0 && (
                  <Typography.Text type="danger" style={{ fontWeight: 'normal' }}>
                    {data.lowStockCount} 件
                  </Typography.Text>
                )}
              </Space>
            }
            extra={<Link to="/inventory">在庫照会へ</Link>}
            style={{ height: '100%' }}
          >
            {data.lowStock.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="安全在庫を下回っている商品はありません" />
            ) : (
              <>
                <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
                  引当可能数が安全在庫数を下回っている商品（不足が大きい順）
                </Typography.Paragraph>
                <List
                  size="small"
                  dataSource={data.lowStock}
                  renderItem={(s) => (
                    <List.Item
                      extra={
                        <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                          <Typography.Text type="danger" strong>
                            {s.availableQty}
                          </Typography.Text>
                          <Typography.Text type="secondary"> / {s.safetyStock} {s.unit}</Typography.Text>
                        </span>
                      }
                    >
                      <List.Item.Meta
                        avatar={<WarningFilled style={{ color: '#cf1322' }} />}
                        title={s.itemName}
                        description={s.itemCode}
                      />
                    </List.Item>
                  )}
                />
                {data.lowStockCount > data.lowStock.length && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    他 {data.lowStockCount - data.lowStock.length} 件
                  </Typography.Text>
                )}
              </>
            )}
          </Card>
        </Col>
      </Row>
    </Space>
  )
}
