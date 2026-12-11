import { PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { Button, Card, DatePicker, Form, Input, Select, Table, Tag } from 'antd'
import type { Dayjs } from 'dayjs'
import { Link, useNavigate } from 'react-router-dom'
import {
  OUTBOUND_STATUS,
  outboundApi,
  type OutboundFilters,
  type OutboundStatus,
  type OutboundSummary,
} from '../../api/outbound'
import { useAuth } from '../../auth/AuthContext'
import { usePagedList } from '../../hooks/usePagedList'

interface SearchForm {
  keyword?: string
  status?: OutboundStatus
  dates?: [Dayjs | null, Dayjs | null] | null
}

const STATUS_OPTIONS = (Object.keys(OUTBOUND_STATUS) as OutboundStatus[]).map((s) => ({
  value: s,
  label: OUTBOUND_STATUS[s].label,
}))

export default function OutboundListPage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const list = usePagedList<OutboundSummary, OutboundFilters>('outbound-orders', outboundApi.list)

  const onSearch = ({ keyword, status, dates }: SearchForm) =>
    list.search({
      keyword,
      status,
      dateFrom: dates?.[0]?.format('YYYY-MM-DD'),
      dateTo: dates?.[1]?.format('YYYY-MM-DD'),
    })

  return (
    <Card
      title="出荷管理"
      extra={
        user?.role === 'ADMIN' && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/outbound/new')}>
            出荷指示登録
          </Button>
        )
      }
    >
      <Form<SearchForm> layout="inline" style={{ marginBottom: 16, rowGap: 8 }} onFinish={onSearch}>
        <Form.Item name="keyword">
          <Input placeholder="出荷番号・出荷先名" allowClear style={{ width: 220 }} />
        </Form.Item>
        <Form.Item name="status">
          <Select placeholder="状態" allowClear style={{ width: 120 }} options={STATUS_OPTIONS} />
        </Form.Item>
        <Form.Item name="dates">
          <DatePicker.RangePicker placeholder={['予定日（開始）', '予定日（終了）']} style={{ width: 300 }} />
        </Form.Item>
        <Button type="primary" htmlType="submit" icon={<SearchOutlined />}>
          検索
        </Button>
      </Form>

      <Table<OutboundSummary>
        rowKey="id"
        size="middle"
        loading={list.loading}
        dataSource={list.data.content}
        pagination={list.pagination}
        columns={[
          {
            title: '出荷番号',
            dataIndex: 'orderNo',
            width: 180,
            render: (no: string, r) => <Link to={`/outbound/${r.id}`}>{no}</Link>,
          },
          { title: '出荷予定日', dataIndex: 'scheduledDate', width: 120 },
          { title: '出荷先', dataIndex: 'customerName' },
          { title: '明細数', dataIndex: 'lineCount', width: 80, align: 'right' },
          { title: '数量', dataIndex: 'totalOrderedQty', width: 90, align: 'right' },
          {
            title: '出荷日時',
            dataIndex: 'shippedAt',
            width: 170,
            render: (v: string | null) => (v ? new Date(v).toLocaleString('ja-JP') : '—'),
          },
          {
            title: '状態',
            dataIndex: 'status',
            width: 100,
            render: (s: OutboundStatus) => <Tag color={OUTBOUND_STATUS[s].color}>{OUTBOUND_STATUS[s].label}</Tag>,
          },
        ]}
      />
    </Card>
  )
}
