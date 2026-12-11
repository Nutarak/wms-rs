import { PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { Button, Card, DatePicker, Form, Input, Select, Table, Tag } from 'antd'
import type { Dayjs } from 'dayjs'
import { Link, useNavigate } from 'react-router-dom'
import { INBOUND_STATUS, inboundApi, type InboundFilters, type InboundStatus, type InboundSummary } from '../../api/inbound'
import { useAuth } from '../../auth/AuthContext'
import { usePagedList } from '../../hooks/usePagedList'

interface SearchForm {
  keyword?: string
  status?: InboundStatus
  dates?: [Dayjs | null, Dayjs | null] | null
}

const STATUS_OPTIONS = (Object.keys(INBOUND_STATUS) as InboundStatus[]).map((s) => ({
  value: s,
  label: INBOUND_STATUS[s].label,
}))

export default function InboundListPage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const list = usePagedList<InboundSummary, InboundFilters>('inbound-orders', inboundApi.list)

  const onSearch = ({ keyword, status, dates }: SearchForm) =>
    list.search({
      keyword,
      status,
      dateFrom: dates?.[0]?.format('YYYY-MM-DD'),
      dateTo: dates?.[1]?.format('YYYY-MM-DD'),
    })

  return (
    <Card
      title="入荷管理"
      extra={
        user?.role === 'ADMIN' && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/inbound/new')}>
            入荷予定登録
          </Button>
        )
      }
    >
      <Form<SearchForm> layout="inline" style={{ marginBottom: 16, rowGap: 8 }} onFinish={onSearch}>
        <Form.Item name="keyword">
          <Input placeholder="入荷番号・仕入先名" allowClear style={{ width: 220 }} />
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

      <Table<InboundSummary>
        rowKey="id"
        size="middle"
        loading={list.loading}
        dataSource={list.data.content}
        pagination={list.pagination}
        columns={[
          {
            title: '入荷番号',
            dataIndex: 'orderNo',
            width: 170,
            render: (no: string, r) => <Link to={`/inbound/${r.id}`}>{no}</Link>,
          },
          { title: '入荷予定日', dataIndex: 'scheduledDate', width: 120 },
          { title: '仕入先', dataIndex: 'supplierName' },
          { title: '明細数', dataIndex: 'lineCount', width: 80, align: 'right' },
          { title: '予定数量', dataIndex: 'totalPlannedQty', width: 100, align: 'right' },
          {
            title: '入荷数量',
            dataIndex: 'totalReceivedQty',
            width: 100,
            align: 'right',
            render: (v: number | null, r) =>
              v === null ? '—' : <span style={{ color: v < r.totalPlannedQty ? '#cf1322' : undefined }}>{v}</span>,
          },
          {
            title: '状態',
            dataIndex: 'status',
            width: 100,
            render: (s: InboundStatus) => <Tag color={INBOUND_STATUS[s].color}>{INBOUND_STATUS[s].label}</Tag>,
          },
        ]}
      />
    </Card>
  )
}
