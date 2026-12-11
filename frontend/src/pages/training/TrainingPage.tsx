import {
  AimOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons'
import { Alert, Button, Card, Col, Row, Segmented, Space, Switch, Table, Tag, Typography } from 'antd'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { SceneStock } from '../../api/warehouse'
import { inboundLesson } from '../../training/scenarios/inbound'
import { outboundLesson } from '../../training/scenarios/outbound'
import { stocktakeLesson } from '../../training/scenarios/stocktake'
import { TrainingController } from '../../training/controller'
import type { Lang, MiniTable, Term } from '../../training/types'
import { WarehouseScene, stockAt } from '../../warehouse3d/WarehouseScene'
import '../warehouse/warehouse3d.css'
import './training.css'

const LANG_KEY = 'wms.training.lang'
const LESSONS = [inboundLesson, outboundLesson, stocktakeLesson]

function loadLang(): Lang {
  try {
    const v = localStorage.getItem(LANG_KEY)
    if (v === 'ja' || v === 'zh') return v
  } catch {
    // 保存領域を使えない環境では、既定の日本語にする
  }
  return 'ja'
}

/** 画面の文言（レッスンの文章は training/scenarios 側にある） */
const UI = {
  title: { ja: '入職前トレーニング', zh: '入职前培训' },
  subtitle: {
    ja: '倉庫システム（WMS）の業務を、3D アニメーションで体験します',
    zh: '通过 3D 动画，体验仓库系统（WMS）的业务',
  },
  notice: {
    ja: '各社の WMS は、画面や用語が異なります。このトレーニングは、共通する考え方と業務の流れをつかむためのものです。入社後は、自社の画面での研修も受けてください。',
    zh: '各公司的 WMS 画面和用语并不相同。本培训用来掌握共通的思路和业务流程，入职后请再接受公司自己系统的培训。',
  },
  step: { ja: 'ステップ', zh: '步骤' },
  lesson: { ja: 'レッスン', zh: '课程' },
  prev: { ja: '前へ', zh: '上一步' },
  next: { ja: '次へ', zh: '下一步' },
  replay: { ja: 'もう一度見る', zh: '重播' },
  auto: { ja: '自動で進む', zh: '自动播放' },
  pause: { ja: '一時停止', zh: '暂停' },
  resume: { ja: '再開', zh: '继续' },
  playing: { ja: '再生中…', zh: '播放中…' },
  resetView: { ja: '視点リセット', zh: '重置视角' },
  points: { ja: 'ポイント', zh: '要点' },
  terms: { ja: '用語', zh: '术语' },
  etymology: { ja: '語源メモ', zh: '词源笔记' },
  screen: { ja: '実際のアプリの画面', zh: '对应的实际画面' },
  backToApp: { ja: 'アプリへ', zh: '前往应用' },
  hint: { ja: 'ドラッグで回転・ホイールで拡大・棚をクリックで在庫表示', zh: '拖动旋转，滚轮缩放，点击货架查看库存' },
  noStock: { ja: '在庫なし', zh: '无库存' },
  keys: { ja: '← → キーでも進めます', zh: '也可以用 ← → 键切换' },
} as const

function MiniTableView({ table, lang }: { table: MiniTable; lang: Lang }) {
  const columns = table.columns.map((c, ci) => ({
    title: c[lang],
    dataIndex: `c${ci}`,
    key: `c${ci}`,
    onCell: (_: Record<string, string>, ri?: number) =>
      table.highlight?.some(([r, col]) => r === ri && col === ci) ? { className: 'tr-hl' } : {},
  }))
  const data = table.rows.map((row, ri) => {
    const rec: Record<string, string> = { key: String(ri) }
    row.forEach((v, ci) => {
      rec[`c${ci}`] = typeof v === 'string' ? v : v[lang]
    })
    return rec
  })
  return (
    <div>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {table.caption[lang]}
      </Typography.Text>
      <Table size="small" pagination={false} columns={columns} dataSource={data} scroll={{ x: 'max-content' }} />
    </div>
  )
}

function TermView({ term, lang }: { term: Term; lang: Lang }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <Space size={6} wrap>
        <span className="tr-term-name">{lang === 'ja' ? term.ja : term.zh}</span>
        <Tag>{lang === 'ja' ? term.zh : term.ja}</Tag>
        <Tag color="blue">{term.en}</Tag>
      </Space>
      <Typography.Paragraph style={{ marginBottom: 2, fontSize: 13 }}>{term.note[lang]}</Typography.Paragraph>
      {term.etymology && (
        <details className="tr-etymology">
          <summary>{UI.etymology[lang]}</summary>
          <p>{term.etymology[lang]}</p>
        </details>
      )}
    </div>
  )
}

export default function TrainingPage() {
  const [lessonId, setLessonId] = useState(LESSONS[0].id)
  const scenario = LESSONS.find((l) => l.id === lessonId) ?? LESSONS[0]
  const last = scenario.steps.length - 1
  const containerRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<WarehouseScene | null>(null)
  const ctrlRef = useRef<TrainingController | null>(null)
  const [lang, setLang] = useState<Lang>(loadLang)
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [paused, setPaused] = useState(false)
  const [autoplay, setAutoplay] = useState(false)
  const [hover, setHover] = useState<{ x: number; y: number; code: string; zone: string; stock: SceneStock[] } | null>(
    null,
  )

  const step = scenario.steps[index]

  const goTo = useCallback(
    (i: number) => {
      const next = Math.max(0, Math.min(last, i))
      setIndex(next)
      setPaused(false)
      ctrlRef.current?.go(next)
    },
    [last],
  )

  // 3D シーンの準備（画面を開いている間は 1 つだけ使い回す）
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const scene = new WarehouseScene(container, {
      onHover: (id, x, y) => {
        const data = ctrlRef.current?.data ?? null
        const loc = id == null ? undefined : data?.locations.find((l) => l.id === id)
        setHover(loc && id != null ? { x, y, code: loc.code, zone: loc.zone, stock: stockAt(data, id) } : null)
      },
      onSelect: () => {},
    })
    sceneRef.current = scene
    const timer = window.setInterval(() => setBusy(scene.isBusy()), 250)
    return () => {
      window.clearInterval(timer)
      scene.dispose()
      sceneRef.current = null
    }
  }, [])

  // レッスンが決まったら、その最初の手順を再生する
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const ctrl = new TrainingController(scene, scenario)
    ctrlRef.current = ctrl
    ctrl.go(0)
    return () => {
      ctrlRef.current = null
    }
  }, [scenario])

  const changeLesson = (id: string) => {
    setLessonId(id)
    setIndex(0)
    setPaused(false)
    setAutoplay(false)
  }

  // 自動再生：動きが終わってから、読む時間を置いて次へ進む
  useEffect(() => {
    if (!autoplay) return
    let cancelled = false
    let timer = 0
    const wait = () => {
      if (cancelled) return
      if (sceneRef.current?.isBusy()) {
        timer = window.setTimeout(wait, 300)
        return
      }
      timer = window.setTimeout(() => {
        if (cancelled) return
        if (index < last) goTo(index + 1)
        else setAutoplay(false)
      }, step.readMs ?? 6000)
    }
    timer = window.setTimeout(wait, 600)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [autoplay, index, last, step.readMs, goTo])

  // キーボード操作
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') goTo(index + 1)
      else if (e.key === 'ArrowLeft') goTo(index - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goTo, index])

  const changeLang = (l: Lang) => {
    setLang(l)
    try {
      localStorage.setItem(LANG_KEY, l)
    } catch {
      // 保存できなくても、この画面の間は切り替わる
    }
  }

  const togglePause = () => {
    const next = !paused
    setPaused(next)
    sceneRef.current?.setPaused(next)
  }

  return (
    <div className="tr-page">
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Row justify="space-between" align="middle" gutter={[8, 8]}>
          <Col>
            <Typography.Title level={3} style={{ marginBottom: 0 }}>
              {UI.title[lang]}
              <Tag color="blue" style={{ marginLeft: 12, verticalAlign: 'middle' }}>
                {scenario.title[lang]}
              </Tag>
            </Typography.Title>
            <Typography.Text type="secondary">{UI.subtitle[lang]}</Typography.Text>
            <div style={{ marginTop: 8 }}>
              <Segmented
                value={lessonId}
                onChange={(v) => changeLesson(String(v))}
                options={LESSONS.map((l, i) => ({ label: `${UI.lesson[lang]} ${i + 1}：${l.title[lang]}`, value: l.id }))}
              />
            </div>
          </Col>
          <Col>
            <Space wrap>
              <Segmented
                value={lang}
                onChange={(v) => changeLang(v as Lang)}
                options={[
                  { label: '日本語', value: 'ja' },
                  { label: '中文', value: 'zh' },
                ]}
              />
              <Link to="/">
                <Button>{UI.backToApp[lang]}</Button>
              </Link>
            </Space>
          </Col>
        </Row>

        <Alert type="info" showIcon closable title={UI.notice[lang]} />

        <Row gutter={[16, 16]}>
          <Col xs={24} xl={15}>
            <Card styles={{ body: { padding: 0 } }}>
              <div className="tr-stage">
                <div ref={containerRef} className="wh3d-canvas" />
                <div className="tr-badge">
                  {UI.step[lang]} {index + 1} / {scenario.steps.length}
                </div>
                {busy && <div className="tr-busy">{UI.playing[lang]}</div>}
                <div className="tr-caption">{step.caption[lang]}</div>
              </div>
            </Card>
            <Row justify="space-between" align="middle" gutter={[8, 8]} style={{ marginTop: 12 }}>
              <Col>
                <Space wrap>
                  <Button icon={<ArrowLeftOutlined />} disabled={index === 0} onClick={() => goTo(index - 1)}>
                    {UI.prev[lang]}
                  </Button>
                  <Button type="primary" disabled={index === last} onClick={() => goTo(index + 1)}>
                    {UI.next[lang]} <ArrowRightOutlined />
                  </Button>
                  <Button icon={<ReloadOutlined />} onClick={() => goTo(index)}>
                    {UI.replay[lang]}
                  </Button>
                  <Button
                    icon={paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
                    onClick={togglePause}
                  >
                    {paused ? UI.resume[lang] : UI.pause[lang]}
                  </Button>
                  <Button icon={<AimOutlined />} onClick={() => sceneRef.current?.focusOverview()}>
                    {UI.resetView[lang]}
                  </Button>
                </Space>
              </Col>
              <Col>
                <Space>
                  <Switch checked={autoplay} onChange={setAutoplay} />
                  <span>{UI.auto[lang]}</span>
                </Space>
              </Col>
            </Row>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {UI.hint[lang]}　{UI.keys[lang]}
            </Typography.Text>
          </Col>

          <Col xs={24} xl={9}>
            <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
              <Card size="small">
                <div className="tr-dots" style={{ marginBottom: 12 }}>
                  {scenario.steps.map((s, i) => (
                    <Button
                      key={s.id}
                      size="small"
                      shape="circle"
                      type={i === index ? 'primary' : 'default'}
                      title={s.title[lang]}
                      onClick={() => goTo(i)}
                    >
                      {i + 1}
                    </Button>
                  ))}
                </div>
                <Typography.Title level={4} style={{ marginTop: 0 }}>
                  {step.title[lang]}
                </Typography.Title>
                {step.body.map((p, i) => (
                  <Typography.Paragraph key={i}>{p[lang]}</Typography.Paragraph>
                ))}
                {step.screen && (
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    {UI.screen[lang]}：<Link to={step.screen.route}>{step.screen.label[lang]}</Link>
                  </Typography.Text>
                )}
              </Card>

              {step.points && (
                <Card size="small" title={UI.points[lang]}>
                  <ul style={{ margin: 0, paddingLeft: 20 }}>
                    {step.points.map((p, i) => (
                      <li key={i} style={{ marginBottom: 4 }}>
                        {p[lang]}
                      </li>
                    ))}
                  </ul>
                </Card>
              )}

              {step.tables?.map((tb, i) => (
                <Card size="small" key={i}>
                  <MiniTableView table={tb} lang={lang} />
                </Card>
              ))}

              {step.terms && (
                <Card size="small" title={UI.terms[lang]}>
                  {step.terms.map((term) => (
                    <TermView key={term.ja} term={term} lang={lang} />
                  ))}
                </Card>
              )}
            </Space>
          </Col>
        </Row>
      </Space>

      {hover && (
        <div className="wh3d-tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
          <div className="wh3d-tooltip-title">
            {hover.code}（{hover.zone}）
          </div>
          {hover.stock.length === 0 ? (
            <div>{UI.noStock[lang]}</div>
          ) : (
            hover.stock.map((s) => (
              <div key={s.itemId}>
                {s.itemName}：{s.quantity}
                {s.unit}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
