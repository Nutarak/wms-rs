import { SearchOutlined } from '@ant-design/icons'
import { Button, Card, Form, Input, Select, Table, Tabs, Tag } from 'antd'
import { useEffect, useState } from 'react'
import {
  TX_TYPE,
  inventoryApi,
  type InventoryRow,
  type InventoryTransaction,
  type TxType,
} from '../../api/inventory'
import { fetchZones } from '../../api/masters'
import { usePagedList } from '../../hooks/usePagedList'

function StockTab() {
  const list = usePagedList<InventoryRow, { keyword?: string; zone?: string }>('inventory', inventoryApi.list)
  const [zones, setZones] = useState<string[]>([])
  useEffect(() => {
    fetchZones().then(setZones).catch(() => setZones([]))
  }, [])

  return (
    <>
      <Form layout="inline" style={{ marginBottom: 16, rowGap: 8 }} onFinish={list.search}>
        <Form.Item name="keyword">
          <Input placeholder="商品コード・商品名・棚番" allowClear style={{ width: 240 }} />
        </Form.Item>
        <Form.Item name="zone">
          <Select placeholder="エリア" allowClear style={{ width: 120 }} options={zones.map((z) => ({ value: z, label: z }))} />
        </Form.Item>
        <Button type="primary" htmlType="submit" icon={<SearchOutlined />}>
          検索
        </Button>
      </Form>
      <Table<InventoryRow>
        rowKey={(r) => `${r.itemId}-${r.locationId}`}
        size="middle"
        loading={list.loading}
        dataSource={list.data.content}
        pagination={list.pagination}
        columns={[
          { title: '商品コード', dataIndex: 'itemCode', width: 130 },
          { title: '商品名', dataIndex: 'itemName' },
          { title: '棚番', dataIndex: 'locationCode', width: 120 },
          { title: 'エリア', dataIndex: 'zone', width: 90 },
          {
            title: '在庫数',
            dataIndex: 'quantity',
            width: 110,
            align: 'right',
            render: (q: number, r) => `${q} ${r.unit}`,
          },
          {
            title: '引当済',
            dataIndex: 'allocatedQty',
            width: 90,
            align: 'right',
            render: (q: number) => (q > 0 ? <span style={{ color: '#d46b08' }}>{q}</span> : 0),
          },
          {
            title: '引当可能',
            dataIndex: 'availableQty',
            width: 100,
            align: 'right',
            render: (q: number) => <strong>{q}</strong>,
          },
          {
            title: '最終更新',
            dataIndex: 'updatedAt',
            width: 170,
            render: (v: string) => new Date(v).toLocaleString('ja-JP'),
          },
        ]}
      />
    </>
  )
}

function HistoryTab() {
  const list = usePagedList<InventoryTransaction, { keyword?: string; txType?: TxType }>(
    'inventory/transactions',
    inventoryApi.transactions,
  )
  return (
    <>
      <Form layout="inline" style={{ marginBottom: 16, rowGap: 8 }} onFinish={list.search}>
        <Form.Item name="keyword">
          <Input placeholder="商品コード・商品名・伝票番号" allowClear style={{ width: 260 }} />
        </Form.Item>
        <Form.Item name="txType">
          <Select
            placeholder="種類"
            allowClear
            style={{ width: 120 }}
            options={(Object.keys(TX_TYPE) as TxType[]).map((t) => ({ value: t, label: TX_TYPE[t].label }))}
          />
        </Form.Item>
        <Button type="primary" htmlType="submit" icon={<SearchOutlined />}>
          検索
        </Button>
      </Form>
      <Table<InventoryTransaction>
        rowKey="id"
        size="middle"
        loading={list.loading}
        dataSource={list.data.content}
        pagination={list.pagination}
        columns={[
          {
            title: '日時',
            dataIndex: 'createdAt',
            width: 170,
            render: (v: string) => new Date(v).toLocaleString('ja-JP'),
          },
          {
            title: '種類',
            dataIndex: 'txType',
            width: 100,
            render: (t: TxType) => <Tag color={TX_TYPE[t].color}>{TX_TYPE[t].label}</Tag>,
          },
          { title: '商品', render: (_, r) => `${r.itemCode} ${r.itemName}` },
          { title: '棚番', dataIndex: 'locationCode', width: 110 },
          {
            title: '増減',
            dataIndex: 'quantityChange',
            width: 80,
            align: 'right',
            render: (v: number) => <span style={{ color: v < 0 ? '#cf1322' : '#389e0d' }}>{v > 0 ? `+${v}` : v}</span>,
          },
          { title: '増減後', dataIndex: 'quantityAfter', width: 80, align: 'right' },
          { title: '伝票番号', dataIndex: 'refNo', width: 170, render: (no: string | null) => no ?? '—' },
          { title: '担当', dataIndex: 'createdBy', width: 100 },
        ]}
      />
    </>
  )
}

export default function InventoryPage() {
  return (
    <Card title="在庫照会">
      <Tabs
        items={[
          { key: 'stock', label: '在庫一覧', children: <StockTab /> },
          { key: 'history', label: '在庫履歴', children: <HistoryTab /> },
        ]}
      />
    </Card>
  )
}
