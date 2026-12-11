import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { App, Button, Card, DatePicker, Form, Input, InputNumber, Space, Typography } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { inboundApi } from '../../api/inbound'
import type { Item, Partner } from '../../api/masters'
import MasterSelect from '../../components/MasterSelect'

interface FormValues {
  supplierId: number
  scheduledDate: Dayjs
  note?: string
  lines: { itemId?: number; plannedQty?: number }[]
}

export default function InboundCreatePage() {
  const [form] = Form.useForm<FormValues>()
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [saving, setSaving] = useState(false)
  /** 明細の行番号 → 選んだ商品の単位（数量の横に表示） */
  const [units, setUnits] = useState<Record<number, string>>({})

  const onFinish = async (values: FormValues) => {
    setSaving(true)
    try {
      const created = await inboundApi.create({
        supplierId: values.supplierId,
        scheduledDate: values.scheduledDate.format('YYYY-MM-DD'),
        note: values.note,
        lines: values.lines.map((l) => ({ itemId: l.itemId!, plannedQty: l.plannedQty! })),
      })
      message.success(`入荷予定 ${created.orderNo} を登録しました`)
      navigate(`/inbound/${created.id}`)
    } catch (e) {
      message.error(e instanceof ApiError ? e.message : '登録に失敗しました')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card title="入荷予定登録">
      <Form<FormValues>
        form={form}
        layout="vertical"
        style={{ maxWidth: 760 }}
        initialValues={{ scheduledDate: dayjs(), lines: [{}] }}
        onFinish={onFinish}
      >
        <Space size="large" align="start" wrap>
          <Form.Item name="supplierId" label="仕入先" rules={[{ required: true, message: '仕入先を選んでください' }]}>
            <MasterSelect<Partner>
              resource="partners"
              params={{ partnerType: 'SUPPLIER' }}
              labelOf={(p) => `${p.code} ${p.name}`}
              placeholder="仕入先を検索"
              style={{ width: 320 }}
            />
          </Form.Item>
          <Form.Item
            name="scheduledDate"
            label="入荷予定日"
            rules={[{ required: true, message: '入荷予定日を選んでください' }]}
          >
            <DatePicker />
          </Form.Item>
        </Space>
        <Form.Item name="note" label="備考">
          <Input.TextArea rows={2} maxLength={500} />
        </Form.Item>

        <Typography.Title level={5}>明細</Typography.Title>
        <Form.List
          name="lines"
          rules={[
            {
              validator: async (_, lines) => {
                if (!lines || lines.length === 0) throw new Error('明細を 1 行以上入力してください')
              },
            },
          ]}
        >
          {(fields, { add, remove }, { errors }) => (
            <>
              {fields.map((field, index) => (
                <Space key={field.key} align="start" style={{ display: 'flex' }}>
                  <Typography.Text type="secondary" style={{ display: 'inline-block', width: 24, lineHeight: '32px' }}>
                    {index + 1}
                  </Typography.Text>
                  <Form.Item
                    name={[field.name, 'itemId']}
                    rules={[
                      { required: true, message: '商品を選んでください' },
                      {
                        // 同じ商品を 2 行に入れない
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
                      onRecord={(item) => setUnits((u) => ({ ...u, [field.key]: item?.unit ?? '' }))}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[field.name, 'plannedQty']}
                    rules={[{ required: true, message: '数量を入力してください' }]}
                  >
                    <InputNumber min={1} placeholder="予定数量" style={{ width: 130 }} suffix={units[field.key]} />
                  </Form.Item>
                  <Button
                    icon={<DeleteOutlined />}
                    disabled={fields.length === 1}
                    onClick={() => remove(field.name)}
                    aria-label="行を削除"
                  />
                </Space>
              ))}
              <Form.ErrorList errors={errors} />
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
          <Button onClick={() => navigate('/inbound')}>キャンセル</Button>
          <Button type="primary" htmlType="submit" loading={saving}>
            登録
          </Button>
        </Space>
      </Form>
    </Card>
  )
}
