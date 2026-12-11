import { ArrowLeftOutlined, CheckOutlined, SaveOutlined } from '@ant-design/icons'
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  InputNumber,
  Popconfirm,
  Progress,
  Result,
  Segmented,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from 'antd'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { STOCKTAKE_STATUS, stocktakeApi, type StocktakeDetail, type StocktakeLine } from '../../api/stocktake'
import { useAuth } from '../../auth/AuthContext'

type Filter = 'all' | 'notCounted' | 'diff'
const fmt = (v: string | null) => (v ? new Date(v).toLocaleString('ja-JP') : '')

export default function StocktakeDetailPage() {
  const { id } = useParams()
  const stocktakeId = Number(id)
  const navigate = useNavigate()
  const { user } = useAuth()
  const { message } = App.useApp()

  const [st, setSt] = useState<StocktakeDetail | null>(null)
  const [notFound, setNotFound] = useState(false)
  /** 画面で入力した（まだ保存していない）実数。明細 ID → 数量 */
  const [edits, setEdits] = useState<Record<number, number | null>>({})
  const [filter, setFilter] = useState<Filter>('all')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    stocktakeApi
      .get(stocktakeId)
      .then(setSt)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) setNotFound(true)
        else message.error(e instanceof Error ? e.message : '読み込みに失敗しました')
      })
  }, [stocktakeId, message])

  if (notFound) {
    return <Result status="404" title="棚卸が見つかりません" extra={<Button onClick={() => navigate('/stocktake')}>一覧へ戻る</Button>} />
  }
  if (!st) return <Spin />

  const editable = st.status === 'IN_PROGRESS'
  const counted = (l: StocktakeLine) => (l.id in edits ? edits[l.id] : l.countedQty)
  const dirtyCount = Object.keys(edits).length
  const countedCount = st.lines.filter((l) => counted(l) !== null).length
  const diffLines = st.lines.filter((l) => counted(l) !== null && counted(l) !== l.bookQty)

  const visible = st.lines.filter((l) =>
    filter === 'notCounted' ? counted(l) === null : filter === 'diff' ? diffLines.includes(l) : true,
  )

  /** 未保存の入力を保存する。保存するものがなければ何もしない */
  const save = async (): Promise<boolean> => {
    if (dirtyCount === 0) return true
    try {
      const updated = await stocktakeApi.saveCounts(
        st.id,
        Object.entries(edits).map(([lineId, countedQty]) => ({ lineId: Number(lineId), countedQty })),
      )
      setSt(updated)
      setEdits({})
      return true
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存に失敗しました')
      return false
    }
  }

  const onSave = async () => {
    setBusy(true)
    if (await save()) message.success('保存しました')
    setBusy(false)
  }

  const onComplete = async () => {
    setBusy(true)
    try {
      if (!(await save())) return
      setSt(await stocktakeApi.complete(st.id))
      message.success('棚卸を確定しました。在庫を実数に調整しました')
    } catch (e) {
      message.error(e instanceof Error ? e.message : '確定に失敗しました')
    } finally {
      setBusy(false)
    }
  }

  const onCancel = async () => {
    setBusy(true)
    try {
      setSt(await stocktakeApi.cancel(st.id))
      setEdits({})
      message.success('棚卸を取消しました。入出庫停止を解除しました')
    } catch (e) {
      message.error(e instanceof Error ? e.message : '取消に失敗しました')
    } finally {
      setBusy(false)
    }
  }

  const status = STOCKTAKE_STATUS[st.status]
  const isAdmin = user?.role === 'ADMIN'

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Button type="link" icon={<ArrowLeftOutlined />} onClick={() => navigate('/stocktake')} style={{ padding: 0 }}>
        棚卸一覧へ戻る
      </Button>

      <Card
        title={
          <Space>
            棚卸 {st.stocktakeNo}
            <Tag color={status.color}>{status.label}</Tag>
          </Space>
        }
        extra={
          editable &&
          isAdmin && (
            <Popconfirm title="この棚卸を取消しますか？" description="入力した実数は反映されません。" okText="取消する" cancelText="やめる" onConfirm={onCancel}>
              <Button danger disabled={busy}>
                取消
              </Button>
            </Popconfirm>
          )
        }
      >
        {editable && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            title={`棚卸中：${st.zone ? `エリア ${st.zone}` : '全エリア'} のロケーションは入庫・引当・出荷を停止しています`}
          />
        )}
        <Descriptions column={{ xs: 1, md: 3 }} size="small">
          <Descriptions.Item label="対象エリア">{st.zone ?? '全エリア'}</Descriptions.Item>
          <Descriptions.Item label="開始">
            {st.createdBy}（{fmt(st.createdAt)}）
          </Descriptions.Item>
          {st.completedAt && (
            <Descriptions.Item label="確定">
              {st.completedBy}（{fmt(st.completedAt)}）
            </Descriptions.Item>
          )}
          {st.note && <Descriptions.Item label="備考">{st.note}</Descriptions.Item>}
        </Descriptions>
        <Space size="large" style={{ marginTop: 8 }}>
          <span>
            入力状況：
            <Progress
              percent={Math.round((countedCount / st.lines.length) * 100)}
              size="small"
              style={{ width: 200, display: 'inline-flex' }}
              format={() => `${countedCount}/${st.lines.length}`}
            />
          </span>
          <span>
            差異：<Typography.Text type={diffLines.length > 0 ? 'danger' : undefined}>{diffLines.length} 件</Typography.Text>
          </span>
        </Space>
      </Card>

      <Card
        title="明細"
        extra={
          <Segmented<Filter>
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: `すべて（${st.lines.length}）` },
              { value: 'notCounted', label: `未入力（${st.lines.length - countedCount}）` },
              { value: 'diff', label: `差異あり（${diffLines.length}）` },
            ]}
          />
        }
      >
        <Table<StocktakeLine>
          rowKey="id"
          size="middle"
          pagination={false}
          dataSource={visible}
          columns={[
            { title: '棚番', dataIndex: 'locationCode', width: 120, render: (v: string) => <strong>{v}</strong> },
            { title: '商品コード', dataIndex: 'itemCode', width: 120 },
            { title: '商品名', dataIndex: 'itemName' },
            {
              title: '帳簿数',
              dataIndex: 'bookQty',
              width: 100,
              align: 'right',
              render: (v: number, l) => `${v} ${l.unit}`,
            },
            {
              title: '実数',
              width: 140,
              align: 'right',
              render: (_, l) =>
                editable ? (
                  <InputNumber
                    min={0}
                    value={counted(l)}
                    placeholder="未入力"
                    onChange={(v) => setEdits((prev) => ({ ...prev, [l.id]: v }))}
                    style={{ width: 110, borderColor: l.id in edits ? '#faad14' : undefined }}
                  />
                ) : (
                  (counted(l) ?? '—')
                ),
            },
            {
              title: '差異',
              width: 80,
              align: 'right',
              render: (_, l) => {
                const c = counted(l)
                if (c === null) return '—'
                const diff = c - l.bookQty
                return (
                  <span style={{ color: diff < 0 ? '#cf1322' : diff > 0 ? '#d46b08' : undefined, fontWeight: diff ? 600 : undefined }}>
                    {diff > 0 ? `+${diff}` : diff}
                  </span>
                )
              },
            },
            { title: '入力者', dataIndex: 'countedBy', width: 100, render: (v: string | null) => v ?? '' },
          ]}
        />
        {editable && (
          <Space style={{ marginTop: 16, width: '100%', justifyContent: 'flex-end' }}>
            {dirtyCount > 0 && <Typography.Text type="warning">未保存の入力が {dirtyCount} 件あります</Typography.Text>}
            <Button icon={<SaveOutlined />} onClick={onSave} loading={busy} disabled={dirtyCount === 0}>
              一時保存
            </Button>
            {isAdmin && (
              <Popconfirm
                title="棚卸を確定しますか？"
                description={`差異のある ${diffLines.length} 件の在庫を実数に合わせます。取り消せません。`}
                okText="確定する"
                cancelText="やめる"
                onConfirm={onComplete}
                disabled={countedCount < st.lines.length}
              >
                <Button type="primary" icon={<CheckOutlined />} loading={busy} disabled={countedCount < st.lines.length}>
                  棚卸確定
                </Button>
              </Popconfirm>
            )}
          </Space>
        )}
      </Card>
    </Space>
  )
}
