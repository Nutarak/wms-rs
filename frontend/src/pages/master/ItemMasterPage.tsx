import { Form, Input, InputNumber, Select } from 'antd'
import type { Item } from '../../api/masters'
import MasterListPage from '../../components/MasterListPage'

const UNITS = ['個', '箱', 'ケース', 'パレット', 'kg'].map((u) => ({ value: u, label: u }))

export default function ItemMasterPage() {
  return (
    <MasterListPage<Item>
      title="商品マスタ"
      resource="items"
      keywordPlaceholder="商品コード・商品名・JAN"
      createDefaults={{ unit: '個', safetyStock: 0 }}
      columns={[
        { title: '商品コード', dataIndex: 'code', width: 130 },
        { title: '商品名', dataIndex: 'name' },
        { title: 'JAN コード', dataIndex: 'janCode', width: 150 },
        { title: '単位', dataIndex: 'unit', width: 80 },
        { title: '安全在庫数', dataIndex: 'safetyStock', width: 110, align: 'right' },
      ]}
      formFields={(mode) => (
        <>
          <Form.Item name="code" label="商品コード" rules={[{ required: true, message: '商品コードは必須です' }]}>
            <Input disabled={mode === 'edit'} placeholder="例：ITM-0001" />
          </Form.Item>
          <Form.Item name="name" label="商品名" rules={[{ required: true, message: '商品名は必須です' }]}>
            <Input />
          </Form.Item>
          <Form.Item
            name="janCode"
            label="JAN コード"
            rules={[{ pattern: /^(\d{8}|\d{13})$/, message: 'JAN コードは 8 桁または 13 桁の数字です' }]}
          >
            <Input placeholder="任意" />
          </Form.Item>
          <Form.Item name="unit" label="単位" rules={[{ required: true, message: '単位は必須です' }]}>
            <Select options={UNITS} />
          </Form.Item>
          <Form.Item name="safetyStock" label="安全在庫数" rules={[{ required: true, message: '安全在庫数は必須です' }]}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
        </>
      )}
    />
  )
}
