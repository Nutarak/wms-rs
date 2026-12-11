import { Segmented, Table } from 'antd'
import { useState } from 'react'
import type { DailyMovement } from '../api/dashboard'

/**
 * 日ごとの入庫数・出庫数の棒グラフ（SVG）。
 * - 2 系列なので凡例を表示し、色だけに頼らないようホバーで数値を出す
 * - 出庫のオレンジは白背景とのコントラストが低いので「表」表示も用意する
 */

const SERIES = [
  { key: 'inboundQty', label: '入庫', color: '#257de0' },
  { key: 'outboundQty', label: '出庫', color: '#f47230' },
] as const

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']
const dayLabel = (iso: string) => {
  const d = new Date(`${iso}T00:00:00`)
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）`
}

/** 目盛りの上限をきりのいい数にする（例：37 → 40、180 → 200） */
function niceMax(v: number): number {
  if (v <= 0) return 4
  const pow = 10 ** Math.floor(Math.log10(v))
  const n = v / pow
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 4 : n <= 5 ? 5 : 10
  return step * pow
}

/** 上の角だけ丸めた棒（下端は基準線に接する） */
function barPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, w / 2, h)
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`
}

const W = 640
const H = 240
const PAD = { top: 12, right: 8, bottom: 28, left: 40 }

export default function MovementChart({ data }: { data: DailyMovement[] }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const [hover, setHover] = useState<number | null>(null)

  const max = niceMax(Math.max(...data.flatMap((d) => [d.inboundQty, d.outboundQty])))
  const ticks = [0, 1, 2, 3, 4].map((i) => (max / 4) * i)
  const plotW = W - PAD.left - PAD.right
  const plotH = H - PAD.top - PAD.bottom
  const band = plotW / data.length
  const barW = Math.min(18, band * 0.28)
  const gap = 2
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <div style={{ display: 'flex', gap: 16, fontSize: 12, color: '#666' }}>
          {SERIES.map((s) => (
            <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 10, height: 10, borderRadius: 2, background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
        <Segmented
          size="small"
          value={view}
          onChange={setView}
          options={[
            { value: 'chart', label: 'グラフ' },
            { value: 'table', label: '表' },
          ]}
        />
      </div>

      {view === 'table' ? (
        <Table<DailyMovement>
          size="small"
          rowKey="date"
          pagination={false}
          dataSource={data}
          columns={[
            { title: '日付', dataIndex: 'date', render: dayLabel },
            { title: '入庫数', dataIndex: 'inboundQty', align: 'right' },
            { title: '出庫数', dataIndex: 'outboundQty', align: 'right' },
          ]}
        />
      ) : (
        <div style={{ position: 'relative' }}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            width="100%"
            role="img"
            aria-label="直近 7 日間の入庫数と出庫数"
            onMouseLeave={() => setHover(null)}
            style={{ display: 'block' }}
          >
            {/* 目盛り線（控えめに） */}
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? '#bfbfbf' : '#f0f0f0'} />
                <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="#8c8c8c">
                  {t}
                </text>
              </g>
            ))}

            {data.map((d, i) => {
              const cx = PAD.left + band * i + band / 2
              return (
                <g key={d.date}>
                  {hover === i && (
                    <rect x={PAD.left + band * i + 2} y={PAD.top} width={band - 4} height={plotH} fill="#f5f5f5" rx={4} />
                  )}
                  {SERIES.map((s, si) => {
                    const v = d[s.key]
                    if (v <= 0) return null
                    const x = si === 0 ? cx - gap / 2 - barW : cx + gap / 2
                    return <path key={s.key} d={barPath(x, y(v), barW, y(0) - y(v), 4)} fill={s.color} />
                  })}
                  <text x={cx} y={H - 8} textAnchor="middle" fontSize={11} fill="#8c8c8c">
                    {dayLabel(d.date)}
                  </text>
                  {/* ホバー判定は棒より広く（1 日分の幅全体） */}
                  <rect
                    x={PAD.left + band * i}
                    y={PAD.top}
                    width={band}
                    height={plotH}
                    fill="transparent"
                    onMouseEnter={() => setHover(i)}
                  />
                </g>
              )
            })}
          </svg>

          {hover !== null && (
            <div
              style={{
                position: 'absolute',
                top: 8,
                left: `${((PAD.left + band * hover + band / 2) / W) * 100}%`,
                transform: hover > data.length / 2 ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)',
                background: '#fff',
                border: '1px solid #f0f0f0',
                borderRadius: 6,
                boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                padding: '8px 12px',
                fontSize: 12,
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{dayLabel(data[hover].date)}</div>
              {SERIES.map((s) => (
                <div key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: s.color }} />
                  <span style={{ color: '#666' }}>{s.label}</span>
                  <span style={{ marginLeft: 'auto', paddingLeft: 12, fontVariantNumeric: 'tabular-nums' }}>
                    {data[hover][s.key]}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
