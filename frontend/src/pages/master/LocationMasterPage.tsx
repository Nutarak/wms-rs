import { AutoComplete, Form, Input, Select } from 'antd'
import { useEffect, useState } from 'react'
import { fetchZones, type Location } from '../../api/masters'
import MasterListPage from '../../components/MasterListPage'

export default function LocationMasterPage() {
  const [zones, setZones] = useState<string[]>([])
  useEffect(() => {
    fetchZones().then(setZones).catch(() => setZones([]))
  }, [])
  const zoneOptions = zones.map((z) => ({ value: z, label: z }))

  return (
    <MasterListPage<Location>
      title="ロケーションマスタ"
      resource="locations"
      keywordPlaceholder="棚番・説明"
      extraFilters={
        <Form.Item name="zone">
          <Select placeholder="エリア" allowClear style={{ width: 120 }} options={zoneOptions} />
        </Form.Item>
      }
      columns={[
        { title: '棚番', dataIndex: 'code', width: 140 },
        { title: 'エリア', dataIndex: 'zone', width: 120 },
        { title: '説明', dataIndex: 'description' },
      ]}
      formFields={(mode) => (
        <>
          <Form.Item name="code" label="棚番" rules={[{ required: true, message: '棚番は必須です' }]}>
            <Input disabled={mode === 'edit'} placeholder="例：A-01-01" />
          </Form.Item>
          <Form.Item name="zone" label="エリア" rules={[{ required: true, message: 'エリアは必須です' }]}>
            {/* 既存のエリアから選ぶか、新しいエリア名を入力する */}
            <AutoComplete options={zoneOptions} placeholder="例：A、冷蔵" />
          </Form.Item>
          <Form.Item name="description" label="説明">
            <Input placeholder="任意" />
          </Form.Item>
        </>
      )}
    />
  )
}
