import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { App, Button, Card, DatePicker, Form, Input, InputNumber, Space, Typography } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { inventoryApi } from '../../api/inventory'
import type { Item, Partner } from '../../api/masters'
import { outboundApi } from '../../api/outbound'
import MasterSelect from '../../components/MasterSelect'

interface FormValues {
  customerId: number
  scheduledDate: Dayjs
  note?: string
  lines: { itemId?: number; orderedQty?: number }[]
}

/** 明細ごとの補助情報（単位と引当可能数） */
interface LineInfo {
  unit: string
  available?: number
}

export default function OutboundCreatePage() {
  const [form] = Form.useForm<FormValues>()
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [saving, setSaving] = useState(false)
  const [info, setInfo] = useState<Record<number, LineInfo>>({})
  const lines = Form.useWatch('lines', form) ?? []

  const onItemSelected = (key: number, item: Item | undefined) => {
    setInfo((prev) => ({ ...prev, [key]: { unit: item?.unit ?? '' } }))
    if (!item) return
    inventoryApi
      .available([item.id])
      .then((res) => setInfo((prev) => ({ ...prev, [key]: { unit: item.unit, available: res[item.id] ?? 0 } })))
      .catch(() => {})
  }

  const onFinish = async (values: FormValues) => {
    setSaving(true)
    try {
      const created = await outboundApi.create({
        customerId: values.customerId,
        scheduledDate: values.scheduledDate.format('YYYY-MM-DD'),
        note: values.note,
        lines: values.lines.map((l) => ({ itemId: l.itemId!, orderedQty: l.orderedQty! })),
      })
      message.success(`出荷指示 ${created.orderNo} を登録しました`)
      navigate(`/outbound/${created.id}`)
    } catch (e) {
      message.error(e instanceof ApiError ? e.message : '登録に失敗しました')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card title="出荷指示登録">
      <Form<FormValues>
        form={form}
        layout="vertical"
        style={{ maxWidth: 900 }}
        initialValues={{ scheduledDate: dayjs(), lines: [{}] }}
        onFinish={onFinish}
      >
        <Space size="large" align="start" wrap>
          <Form.Item name="customerId" label="出荷先" rules={[{ required: true, message: '出荷先を選んでください' }]}>
            <MasterSelect<Partner>
              resource="partners"
              params={{ partnerType: 'CUSTOMER' }}
              labelOf={(p) => `${p.code} ${p.name}`}
              placeholder="出荷先を検索"
              style={{ width: 320 }}
            />
          </Form.Item>
          <Form.Item
            name="scheduledDate"
            label="出荷予定日"
            rules={[{ required: true, message: '出荷予定日を選んでください' }]}
          >
            <DatePicker />
          </Form.Item>
        </Space>
        <Form.Item name="note" label="備考">
          <Input.TextArea rows={2} maxLength={500} />
        </Form.Item>

        <Typography.Title level={5}>明細</Typography.Title>
        <Form.List name="lines">
          {(fields, { add, remove }) => (
            <>
              {fields.map((field, index) => {
                const lineInfo = info[field.key]
                const qty = lines[index]?.orderedQty
                const short = lineInfo?.available !== undefined && qty !== undefined && qty > lineInfo.available
                return (
                  <Space key={field.key} align="start" style={{ display: 'flex' }}>
                    <Typography.Text type="secondary" style={{ display: 'inline-block', width: 24, lineHeight: '32px' }}>
                      {index + 1}
                    </Typography.Text>
                    <Form.Item
                      name={[field.name, 'itemId']}
                      rules={[
                        { required: true, message: '商品を選んでください' },
                        {
                          validator: async (_, itemId) => {
                            const all = form.getFieldValue('lines') as FormValues['lines']
                            if (itemId && all.filter((l) => l?.itemId === itemId).length > 1) {
                              throw new Error('同じ商品が他の行にあります')
                            }
                          },
                        },
                      ]}
                    >
                      <MasterSelect<Item>
                        resource="items"
                        labelOf={(i) => `${i.code} ${i.name}`}
                        placeholder="商品を検索"
                        style={{ width: 380 }}
                        onRecord={(item) => onItemSelected(field.key, item)}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[field.name, 'orderedQty']}
                      rules={[{ required: true, message: '数量を入力してください' }]}
                      validateStatus={short ? 'warning' : undefined}
                      help={short ? '引当可能数を超えています' : undefined}
                      style={{ width: 130 }}
                    >
                      <InputNumber min={1} placeholder="数量" style={{ width: 130 }} suffix={lineInfo?.unit} />
                    </Form.Item>
                    <Typography.Text type="secondary" style={{ display: 'inline-block', width: 120, lineHeight: '32px' }}>
                      {lineInfo?.available !== undefined && `引当可能 ${lineInfo.available}`}
                    </Typography.Text>
                    <Button
                      icon={<DeleteOutlined />}
                      disabled={fields.length === 1}
                      onClick={() => remove(field.name)}
                      aria-label="行を削除"
                    />
                  </Space>
                )
              })}
              <Button
                type="dashed"
                icon={<PlusOutlined />}
                onClick={() => add({})}
                style={{ display: 'block', marginLeft: 32, marginBottom: 24 }}
              >
                明細を追加
              </Button>
            </>
          )}
        </Form.List>

        <Space>
          <Button onClick={() => navigate('/outbound')}>キャンセル</Button>
          <Button type="primary" htmlType="submit" loading={saving}>
            登録
          </Button>
        </Space>
      </Form>
    </Card>
  )
}
