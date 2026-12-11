import { Form, Input, Radio, Select, Tag } from 'antd'
import { PARTNER_TYPE_LABEL, type Partner, type PartnerType } from '../../api/masters'
import MasterListPage from '../../components/MasterListPage'

const TYPE_OPTIONS = (Object.keys(PARTNER_TYPE_LABEL) as PartnerType[]).map((t) => ({
  value: t,
  label: PARTNER_TYPE_LABEL[t],
}))

export default function PartnerMasterPage() {
  return (
    <MasterListPage<Partner>
      title="取引先マスタ"
      resource="partners"
      keywordPlaceholder="取引先コード・取引先名"
      createDefaults={{ partnerType: 'SUPPLIER' }}
      extraFilters={
        <Form.Item name="partnerType">
          <Select placeholder="区分" allowClear style={{ width: 110 }} options={TYPE_OPTIONS} />
        </Form.Item>
      }
      columns={[
        { title: '取引先コード', dataIndex: 'code', width: 130 },
        { title: '取引先名', dataIndex: 'name' },
        {
          title: '区分',
          dataIndex: 'partnerType',
          width: 90,
          render: (t: PartnerType) => <Tag color={t === 'SUPPLIER' ? 'orange' : 'geekblue'}>{PARTNER_TYPE_LABEL[t]}</Tag>,
        },
        { title: '電話番号', dataIndex: 'phone', width: 140 },
        { title: '住所', dataIndex: 'address' },
      ]}
      formFields={(mode) => (
        <>
          <Form.Item name="code" label="取引先コード" rules={[{ required: true, message: '取引先コードは必須です' }]}>
            <Input disabled={mode === 'edit'} placeholder="例：SUP-001" />
          </Form.Item>
          <Form.Item name="name" label="取引先名" rules={[{ required: true, message: '取引先名は必須です' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="partnerType" label="区分" rules={[{ required: true, message: '区分は必須です' }]}>
            <Radio.Group options={TYPE_OPTIONS} disabled={mode === 'edit'} />
          </Form.Item>
          <Form.Item name="phone" label="電話番号" rules={[{ pattern: /^[0-9-]*$/, message: '数字とハイフンのみです' }]}>
            <Input placeholder="例：03-1234-5678" />
          </Form.Item>
          <Form.Item name="address" label="住所">
            <Input />
          </Form.Item>
        </>
      )}
    />
  )
}
