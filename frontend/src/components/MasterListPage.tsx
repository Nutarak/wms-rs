import { PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { App, Button, Card, Form, Input, Modal, Select, Space, Switch, Table, Tag, type TableColumnsType } from 'antd'
import { useState, type ReactNode } from 'react'
import { ApiError } from '../api/client'
import { masterApi, type MasterRecord } from '../api/masters'
import { useAuth } from '../auth/AuthContext'
import { usePagedList } from '../hooks/usePagedList'

type Filters = Record<string, string | boolean | undefined>

interface Props<T extends MasterRecord> {
  title: string
  /** API のパス（items / locations / partners） */
  resource: string
  /** 一覧の列（状態・更新日時・操作の列は自動で追加） */
  columns: TableColumnsType<T>
  /** キーワード欄のプレースホルダー */
  keywordPlaceholder: string
  /** キーワード・状態以外の絞り込み項目（Form.Item） */
  extraFilters?: ReactNode
  /** 登録・編集フォームの項目（Form.Item）。mode で登録時だけの項目を出し分ける */
  formFields: (mode: 'create' | 'edit') => ReactNode
  /** 登録フォームの初期値 */
  createDefaults?: Partial<T>
}


/**
 * マスタ画面の共通部品：検索 → 一覧（ページング）→ 登録／編集モーダル。
 * 登録・編集ボタンは管理者だけに表示する。
 */
export default function MasterListPage<T extends MasterRecord>(props: Props<T>) {
  const { title, resource, columns, keywordPlaceholder, extraFilters, formFields, createDefaults } = props
  const { user } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  const { message } = App.useApp()
  const [searchForm] = Form.useForm<Filters>()
  const [editForm] = Form.useForm()

  const list = usePagedList<T, Filters>(resource, (filters, page, size) =>
    masterApi<T>(resource).list({ ...filters, page, size }),
  )
  /** null: モーダル非表示、'new': 新規登録、T: 編集中のレコード */
  const [editing, setEditing] = useState<T | 'new' | null>(null)
  const [saving, setSaving] = useState(false)

  const openCreate = () => {
    editForm.resetFields()
    editForm.setFieldsValue(createDefaults ?? {})
    setEditing('new')
  }

  const openEdit = (record: T) => {
    editForm.resetFields()
    editForm.setFieldsValue(record)
    setEditing(record)
  }

  const save = async () => {
    let values
    try {
      values = await editForm.validateFields()
    } catch {
      return // 入力エラーは各項目の下に表示済み
    }
    setSaving(true)
    try {
      const apiClient = masterApi<T>(resource)
      if (editing === 'new') {
        await apiClient.create(values)
        message.success('登録しました')
      } else if (editing) {
        await apiClient.update(editing.id, { ...values, version: editing.version })
        message.success('更新しました')
      }
      setEditing(null)
      list.reload()
    } catch (e) {
      if (e instanceof ApiError) {
        // サーバーの入力チェックエラーを各項目の下に表示する
        editForm.setFields(Object.entries(e.fieldErrors).map(([name, msg]) => ({ name, errors: [msg] })))
        message.error(e.message)
      } else {
        message.error('保存に失敗しました')
      }
    } finally {
      setSaving(false)
    }
  }

  const allColumns: TableColumnsType<T> = [
    ...columns,
    {
      title: '状態',
      dataIndex: 'active',
      width: 80,
      render: (active: boolean) => (active ? <Tag color="green">有効</Tag> : <Tag>無効</Tag>),
    },
    {
      title: '更新日時',
      dataIndex: 'updatedAt',
      width: 170,
      render: (v: string) => new Date(v).toLocaleString('ja-JP'),
    },
    ...(isAdmin
      ? [{ title: '操作', key: 'actions', width: 80, render: (_: unknown, r: T) => <a onClick={() => openEdit(r)}>編集</a> }]
      : []),
  ]

  return (
    <Card
      title={title}
      extra={
        isAdmin && (
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新規登録
          </Button>
        )
      }
    >
      <Form
        form={searchForm}
        layout="inline"
        style={{ marginBottom: 16, rowGap: 8 }}
        onFinish={list.search}
      >
        <Form.Item name="keyword">
          <Input placeholder={keywordPlaceholder} allowClear style={{ width: 260 }} />
        </Form.Item>
        {extraFilters}
        <Form.Item name="active">
          <Select
            placeholder="状態"
            allowClear
            style={{ width: 110 }}
            options={[
              { value: true, label: '有効' },
              { value: false, label: '無効' },
            ]}
          />
        </Form.Item>
        <Button type="primary" htmlType="submit" icon={<SearchOutlined />}>
          検索
        </Button>
      </Form>

      <Table<T>
        rowKey="id"
        size="middle"
        columns={allColumns}
        dataSource={list.data.content}
        loading={list.loading}
        pagination={list.pagination}
      />

      <Modal
        title={`${title} ${editing === 'new' ? '新規登録' : '編集'}`}
        open={editing !== null}
        onOk={save}
        okText={editing === 'new' ? '登録' : '更新'}
        confirmLoading={saving}
        onCancel={() => setEditing(null)}
        destroyOnHidden
        forceRender
      >
        <Form form={editForm} layout="vertical" autoComplete="off">
          {editing !== null && formFields(editing === 'new' ? 'create' : 'edit')}
          {editing !== null && editing !== 'new' && (
            <Space>
              <Form.Item name="active" label="状態" valuePropName="checked">
                <Switch checkedChildren="有効" unCheckedChildren="無効" />
              </Form.Item>
            </Space>
          )}
        </Form>
      </Modal>
    </Card>
  )
}
