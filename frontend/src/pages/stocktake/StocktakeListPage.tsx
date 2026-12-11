import { PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { Alert, App, Button, Card, Form, Input, Modal, Progress, Select, Table, Tag } from 'antd'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { fetchZones } from '../../api/masters'
import { STOCKTAKE_STATUS, stocktakeApi, type StocktakeStatus, type StocktakeSummary } from '../../api/stocktake'
import { useAuth } from '../../auth/AuthContext'
import { usePagedList } from '../../hooks/usePagedList'

const ALL_ZONES = '__ALL__'

export default function StocktakeListPage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { message } = App.useApp()
  const list = usePagedList<StocktakeSummary, { status?: StocktakeStatus }>('stocktakes', stocktakeApi.list)
  const [zones, setZones] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [form] = Form.useForm<{ zone: string; note?: string }>()

  useEffect(() => {
    fetchZones().then(setZones).catch(() => setZones([]))
  }, [])

  const create = async () => {
    const { zone, note } = await form.validateFields().catch(() => ({ zone: undefined, note: undefined }))
    if (!zone) return
    setCreating(true)
    try {
      const st = await stocktakeApi.create({ zone: zone === ALL_ZONES ? undefined : zone, note })
      message.success(`棚卸 ${st.stocktakeNo} を開始しました`)
      navigate(`/stocktake/${st.id}`)
    } catch (e) {
      message.error(e instanceof Error ? e.message : '開始できませんでした')
    } finally {
      setCreating(false)
    }
  }

  return (
    <Card
      title="棚卸"
      extra={
        user?.role === 'ADMIN' && (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              form.resetFields()
              setOpen(true)
            }}
          >
            棚卸開始
          </Button>
        )
      }
    >
      <Form layout="inline" style={{ marginBottom: 16 }} onFinish={list.search}>
        <Form.Item name="status">
          <Select
            placeholder="状態"
            allowClear
            style={{ width: 120 }}
            options={(Object.keys(STOCKTAKE_STATUS) as StocktakeStatus[]).map((s) => ({
              value: s,
              label: STOCKTAKE_STATUS[s].label,
            }))}
          />
        </Form.Item>
        <Button type="primary" htmlType="submit" icon={<SearchOutlined />}>
          検索
        </Button>
      </Form>

      <Table<StocktakeSummary>
        rowKey="id"
        size="middle"
        loading={list.loading}
        dataSource={list.data.content}
        pagination={list.pagination}
        columns={[
          {
            title: '棚卸番号',
            dataIndex: 'stocktakeNo',
            width: 170,
            render: (no: string, r) => <Link to={`/stocktake/${r.id}`}>{no}</Link>,
          },
          { title: '対象エリア', dataIndex: 'zone', width: 110, render: (z: string | null) => z ?? '全エリア' },
          {
            title: '入力状況',
            width: 200,
            render: (_, r) => (
              <Progress
                percent={Math.round((r.countedCount / r.lineCount) * 100)}
                size="small"
                format={() => `${r.countedCount}/${r.lineCount}`}
              />
            ),
          },
          {
            title: '差異',
            dataIndex: 'diffCount',
            width: 90,
            align: 'right',
            render: (n: number) => (n > 0 ? <span style={{ color: '#cf1322' }}>{n} 件</span> : '0 件'),
          },
          {
            title: '開始',
            render: (_, r) => `${r.createdBy}（${new Date(r.createdAt).toLocaleString('ja-JP')}）`,
          },
          {
            title: '状態',
            dataIndex: 'status',
            width: 100,
            render: (s: StocktakeStatus) => <Tag color={STOCKTAKE_STATUS[s].color}>{STOCKTAKE_STATUS[s].label}</Tag>,
          },
        ]}
      />

      <Modal
        title="棚卸開始"
        open={open}
        onOk={create}
        okText="開始"
        confirmLoading={creating}
        onCancel={() => setOpen(false)}
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title="棚卸中は、対象エリアのロケーションで入庫・引当・出荷ができなくなります。"
        />
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="zone" label="対象エリア" rules={[{ required: true, message: 'エリアを選んでください' }]}>
            <Select
              placeholder="エリアを選択"
              options={[{ value: ALL_ZONES, label: '全エリア' }, ...zones.map((z) => ({ value: z, label: z }))]}
            />
          </Form.Item>
          <Form.Item name="note" label="備考">
            <Input placeholder="例：月末棚卸" maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  )
}
