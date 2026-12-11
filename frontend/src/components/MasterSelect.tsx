import { Select } from 'antd'
import { useEffect, useState, type CSSProperties } from 'react'
import { masterApi, type MasterRecord } from '../api/masters'

interface Props<T extends MasterRecord> {
  /** items / locations / partners */
  resource: string
  /** 追加の絞り込み（例：{ partnerType: 'SUPPLIER' }） */
  params?: Record<string, string>
  /** 選択肢の表示 */
  labelOf: (r: T) => string
  value?: number
  onChange?: (value: number | undefined) => void
  /** 選択したレコード全体が必要なとき（単位の表示など） */
  onRecord?: (record: T | undefined) => void
  placeholder?: string
  style?: CSSProperties
  disabled?: boolean
  status?: 'error'
}

/**
 * マスタから選ぶセレクトボックス。入力した文字でサーバー側を検索する（有効なものだけ）。
 * 件数が多くても先頭 50 件だけ取得するので重くならない。
 */
export default function MasterSelect<T extends MasterRecord>(props: Props<T>) {
  const { resource, params, labelOf, value, onChange, onRecord, placeholder, style, disabled, status } = props
  const [keyword, setKeyword] = useState('')
  const [options, setOptions] = useState<T[]>([])
  /** 一度でも表示したレコード（検索で選択肢が変わっても、選択中の表示名を保つため） */
  const [known, setKnown] = useState<Map<number, T>>(new Map())
  const paramsKey = JSON.stringify(params ?? {})

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      masterApi<T>(resource)
        .list({ ...JSON.parse(paramsKey), keyword, active: true, size: 50 })
        .then((page) => {
          if (cancelled) return
          setOptions(page.content)
          setKnown((prev) => {
            const next = new Map(prev)
            page.content.forEach((r) => next.set(r.id, r))
            return next
          })
        })
        .catch(() => {})
    }, 250) // 入力のたびに API を呼ばないよう少し待つ
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [resource, paramsKey, keyword])

  const list = value !== undefined && known.has(value) && !options.some((o) => o.id === value)
    ? [known.get(value)!, ...options]
    : options

  return (
    <Select<number>
      showSearch={{ filterOption: false, onSearch: setKeyword }}
      allowClear
      value={value}
      placeholder={placeholder}
      style={style}
      disabled={disabled}
      status={status}
      notFoundContent="該当なし"
      options={list.map((r) => ({ value: r.id, label: labelOf(r) }))}
      onChange={(v) => {
        onChange?.(v)
        onRecord?.(v === undefined ? undefined : known.get(v))
      }}
    />
  )
}
