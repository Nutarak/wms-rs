// Java 版と Rust 版に同じシナリオを流し、レスポンス（ステータス・Content-Type・JSON）を比較する。
// 使い方は docs/API_COMPARISON.md。両方とも「空の DB ＋ マスタのみ（DEMO_DATA_ENABLED=false）」で起動しておくこと
// （ID や伝票番号まで一致するかを比べるため）。
//   JAVA_URL=http://localhost:18080 RS_URL=http://localhost:18081 node scripts/compare-api.mjs

const TARGETS = {
  java: process.env.JAVA_URL ?? 'http://localhost:18080',
  rs: process.env.RS_URL ?? 'http://localhost:18081',
}
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)

async function run(base) {
  const steps = []
  let token = null
  const call = async (name, method, path, body, opts = {}) => {
    const headers = {}
    const t = opts.token === undefined ? token : opts.token
    if (t) headers.Authorization = `Bearer ${t}`
    let payload
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payload = typeof body === 'string' ? body : JSON.stringify(body)
    }
    const r = await fetch(base + '/api' + path, { method, headers, body: payload })
    const text = await r.text()
    let json
    try { json = text ? JSON.parse(text) : null } catch { json = { __raw: text.slice(0, 200) } }
    steps.push({ name, method, path, status: r.status, ctype: (r.headers.get('content-type') || '').split(';')[0], body: json })
    return json
  }
  const login = async (u, p) => (await call(`login ${u}`, 'POST', '/auth/login', { username: u, password: p }, { token: null })).token

  // ---- 認証 ----
  await call('demo-accounts', 'GET', '/auth/demo-accounts', undefined, { token: null })
  token = await login('admin', 'admin123')
  const op = await login('operator', 'operator123')
  await call('login wrong pw', 'POST', '/auth/login', { username: 'admin', password: 'x' }, { token: null })
  await call('login empty', 'POST', '/auth/login', {}, { token: null })
  await call('me', 'GET', '/auth/me')
  await call('no token', 'GET', '/items', undefined, { token: null })
  await call('bad token', 'GET', '/items', undefined, { token: 'abc.def.ghi' })
  await call('unknown api', 'GET', '/nope')

  // ---- 商品 ----
  await call('items page', 'GET', '/items?page=0&size=5')
  await call('items keyword', 'GET', '/items?keyword=' + encodeURIComponent('茶'))
  await call('items inactive filter', 'GET', '/items?active=false')
  await call('item 1', 'GET', '/items/1')
  await call('item 404', 'GET', '/items/99999')
  await call('item bad id', 'GET', '/items/abc')
  const item = await call('item create', 'POST', '/items', { code: 'CMP-1', name: '比較用', janCode: '4901234567962', unit: '個', safetyStock: 5 })
  await call('item create dup', 'POST', '/items', { code: 'CMP-1', name: '比較用', unit: '個', safetyStock: 5 })
  await call('item create invalid', 'POST', '/items', { code: 'あ', name: '', janCode: '123', unit: '', safetyStock: -1 })
  await call('item create null safety', 'POST', '/items', { code: 'CMP-2', name: 'x', unit: '個' })
  await call('item create malformed', 'POST', '/items', '{"code":')
  await call('item update', 'PUT', `/items/${item.id}`, { name: '比較用2', janCode: null, unit: '箱', safetyStock: 1, active: true, version: 0 })
  await call('item update stale', 'PUT', `/items/${item.id}`, { name: '比較用3', unit: '箱', safetyStock: 1, active: true, version: 0 })
  await call('item update no version', 'PUT', `/items/${item.id}`, { name: '比較用3', unit: '箱', safetyStock: 1, active: true })
  await call('item update 404', 'PUT', '/items/99999', { name: 'x', unit: '箱', safetyStock: 1, active: true, version: 0 })
  await call('item create operator', 'POST', '/items', { code: 'CMP-OP', name: 'x', unit: '個', safetyStock: 0 }, { token: op })

  // ---- ロケーション・取引先 ----
  await call('locations zone A', 'GET', '/locations?zone=A')
  await call('zones', 'GET', '/locations/zones')
  const loc = await call('location create', 'POST', '/locations', { code: 'CMP-01-01', zone: 'CMP', description: '比較' })
  await call('location create invalid', 'POST', '/locations', { code: '', zone: '' })
  await call('location update', 'PUT', `/locations/${loc.id}`, { zone: 'CMP', description: null, active: true, version: 0 })
  const sup = (await call('partners supplier', 'GET', '/partners?partnerType=SUPPLIER')).content[0]
  const cus = (await call('partners customer', 'GET', '/partners?partnerType=CUSTOMER&keyword=CUS-001')).content[0]
  await call('partners bad type', 'GET', '/partners?partnerType=FOO')
  await call('partner create invalid', 'POST', '/partners', { code: 'CMP-P', name: 'x', partnerType: 'SUPPLIER', phone: 'abc' })
  await call('partner create no type', 'POST', '/partners', { code: 'CMP-P', name: 'x' })
  const p = await call('partner create', 'POST', '/partners', { code: 'CMP-P', name: '比較商事', partnerType: 'CUSTOMER', phone: '03-0000-0000' })
  await call('partner update', 'PUT', `/partners/${p.id}`, { name: '比較商事2', phone: null, address: '東京', active: true, version: 0 })

  const locs = (await call('locations all', 'GET', '/locations?size=100')).content
  const A1 = locs.find((l) => l.code === 'A-01-01')
  const B1 = locs.find((l) => l.code === 'B-01-01')

  // ---- 入荷 ----
  await call('inbound create empty lines', 'POST', '/inbound-orders', { supplierId: sup.id, scheduledDate: today, lines: [] })
  await call('inbound create invalid', 'POST', '/inbound-orders', { supplierId: sup.id, scheduledDate: today, lines: [{ itemId: 1, plannedQty: 0 }, { itemId: 1, plannedQty: 5 }] })
  await call('inbound create customer as supplier', 'POST', '/inbound-orders', { supplierId: cus.id, scheduledDate: today, lines: [{ itemId: 1, plannedQty: 5 }] })
  await call('inbound create no body', 'POST', '/inbound-orders', {})
  const in1 = await call('inbound create', 'POST', '/inbound-orders', { supplierId: sup.id, scheduledDate: today, note: 'メモ', lines: [{ itemId: 1, plannedQty: 50 }, { itemId: 2, plannedQty: 30 }] })
  await call('inbound list planned', 'GET', '/inbound-orders?status=PLANNED')
  await call('inbound list keyword', 'GET', `/inbound-orders?keyword=${in1.orderNo}`)
  await call('inbound list date', 'GET', `/inbound-orders?dateFrom=${today}&dateTo=${today}`)
  await call('inbound list bad date', 'GET', '/inbound-orders?dateFrom=2026-13-40')
  await call('inbound get', 'GET', `/inbound-orders/${in1.id}`)
  await call('inbound get 404', 'GET', '/inbound-orders/99999')
  await call('inbound receive missing loc', 'POST', `/inbound-orders/${in1.id}/receive`, { lines: in1.lines.map((l) => ({ lineId: l.id, receivedQty: l.plannedQty })) })
  await call('inbound receive negative', 'POST', `/inbound-orders/${in1.id}/receive`, { lines: in1.lines.map((l) => ({ lineId: l.id, receivedQty: -1, locationId: A1.id })) })
  await call('inbound receive partial lines', 'POST', `/inbound-orders/${in1.id}/receive`, { lines: [{ lineId: in1.lines[0].id, receivedQty: 50, locationId: A1.id }] })
  await call('inbound receive', 'POST', `/inbound-orders/${in1.id}/receive`, { lines: [{ lineId: in1.lines[0].id, receivedQty: 48, locationId: A1.id }, { lineId: in1.lines[1].id, receivedQty: 30, locationId: B1.id }] })
  await call('inbound receive again', 'POST', `/inbound-orders/${in1.id}/receive`, { lines: in1.lines.map((l) => ({ lineId: l.id, receivedQty: 1, locationId: A1.id })) })
  await call('inbound cancel completed', 'POST', `/inbound-orders/${in1.id}/cancel`)
  const in2 = await call('inbound create 2', 'POST', '/inbound-orders', { supplierId: sup.id, scheduledDate: today, lines: [{ itemId: 3, plannedQty: 10 }] })
  await call('inbound cancel', 'POST', `/inbound-orders/${in2.id}/cancel`)
  await call('inbound receive cancelled', 'POST', `/inbound-orders/${in2.id}/receive`, { lines: [{ lineId: in2.lines[0].id, receivedQty: 10, locationId: A1.id }] })
  await call('inbound create operator', 'POST', '/inbound-orders', { supplierId: sup.id, scheduledDate: today, lines: [{ itemId: 1, plannedQty: 5 }] }, { token: op })

  // ---- 在庫 ----
  await call('inventory', 'GET', '/inventory')
  await call('inventory zone', 'GET', '/inventory?zone=A')
  await call('inventory keyword', 'GET', '/inventory?keyword=ITM-0002')
  await call('available', 'GET', '/inventory/available?itemIds=1,2,999')
  await call('transactions', 'GET', '/inventory/transactions')
  await call('transactions inbound', 'GET', '/inventory/transactions?txType=INBOUND')

  // ---- 出荷 ----
  await call('outbound create invalid', 'POST', '/outbound-orders', { customerId: cus.id, scheduledDate: today, lines: [{ itemId: 1, orderedQty: 0 }] })
  await call('outbound create supplier as customer', 'POST', '/outbound-orders', { customerId: sup.id, scheduledDate: today, lines: [{ itemId: 1, orderedQty: 1 }] })
  const out1 = await call('outbound create', 'POST', '/outbound-orders', { customerId: cus.id, scheduledDate: today, lines: [{ itemId: 1, orderedQty: 20 }, { itemId: 2, orderedQty: 5 }] })
  await call('outbound ship before allocate', 'POST', `/outbound-orders/${out1.id}/ship`)
  await call('outbound allocate', 'POST', `/outbound-orders/${out1.id}/allocate`)
  await call('outbound allocate again', 'POST', `/outbound-orders/${out1.id}/allocate`)
  const big = await call('outbound create big', 'POST', '/outbound-orders', { customerId: cus.id, scheduledDate: today, lines: [{ itemId: 1, orderedQty: 9999 }, { itemId: 3, orderedQty: 1 }] })
  await call('outbound allocate insufficient', 'POST', `/outbound-orders/${big.id}/allocate`)
  await call('outbound list allocated', 'GET', '/outbound-orders?status=ALLOCATED')
  await call('outbound ship (operator)', 'POST', `/outbound-orders/${out1.id}/ship`, undefined, { token: op })
  await call('outbound ship again', 'POST', `/outbound-orders/${out1.id}/ship`)
  await call('outbound cancel shipped', 'POST', `/outbound-orders/${out1.id}/cancel`)
  const out3 = await call('outbound create 3', 'POST', '/outbound-orders', { customerId: cus.id, scheduledDate: today, lines: [{ itemId: 1, orderedQty: 3 }] })
  await call('outbound allocate 3', 'POST', `/outbound-orders/${out3.id}/allocate`)
  await call('outbound cancel allocated', 'POST', `/outbound-orders/${out3.id}/cancel`)
  await call('outbound get', 'GET', `/outbound-orders/${out3.id}`)
  await call('inventory after outbound', 'GET', '/inventory')

  // ---- 棚卸 ----
  const st = await call('stocktake create A', 'POST', '/stocktakes', { zone: 'A', note: '比較' })
  await call('stocktake create A again', 'POST', '/stocktakes', { zone: 'A' })
  await call('stocktake create all while A', 'POST', '/stocktakes', {})
  await call('stocktake create operator', 'POST', '/stocktakes', { zone: 'B' }, { token: op })
  const in3 = await call('inbound create 3', 'POST', '/inbound-orders', { supplierId: sup.id, scheduledDate: today, lines: [{ itemId: 1, plannedQty: 5 }] })
  await call('inbound receive into frozen', 'POST', `/inbound-orders/${in3.id}/receive`, { lines: [{ lineId: in3.lines[0].id, receivedQty: 5, locationId: A1.id }] })
  const out4 = await call('outbound create 4', 'POST', '/outbound-orders', { customerId: cus.id, scheduledDate: today, lines: [{ itemId: 1, orderedQty: 1 }] })
  await call('outbound allocate frozen', 'POST', `/outbound-orders/${out4.id}/allocate`)
  await call('stocktake counts negative', 'PUT', `/stocktakes/${st.id}/counts`, { lines: [{ lineId: st.lines[0].id, countedQty: -1 }] })
  await call('stocktake complete uncounted', 'POST', `/stocktakes/${st.id}/complete`)
  await call('stocktake counts partial', 'PUT', `/stocktakes/${st.id}/counts`, { lines: [{ lineId: st.lines[0].id, countedQty: st.lines[0].bookQty - 2 }] })
  await call('stocktake list', 'GET', '/stocktakes')
  await call('stocktake counts all', 'PUT', `/stocktakes/${st.id}/counts`, { lines: st.lines.map((l, i) => ({ lineId: l.id, countedQty: i === 0 ? l.bookQty - 2 : l.bookQty })) })
  await call('stocktake complete', 'POST', `/stocktakes/${st.id}/complete`)
  await call('stocktake complete again', 'POST', `/stocktakes/${st.id}/complete`)
  const st2 = await call('stocktake create B', 'POST', '/stocktakes', { zone: 'B' })
  await call('stocktake cancel', 'POST', `/stocktakes/${st2.id}/cancel`)
  await call('stocktake get', 'GET', `/stocktakes/${st.id}`)
  await call('stocktake 404', 'GET', '/stocktakes/99999')

  // ---- ダッシュボード・3D ----
  await call('dashboard', 'GET', '/dashboard')
  await call('scene', 'GET', '/warehouse/scene')
  await call('scene since 2', 'GET', '/warehouse/scene?sinceId=2')
  await call('scene recent 3', 'GET', '/warehouse/scene?recent=3')
  await call('transactions final', 'GET', '/inventory/transactions?size=50')
  return steps
}

// ---- 比較 ----
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
const shape = (s) => s.replace(/\d/g, '9')
const formats = { java: new Set(), rs: new Set() }
function norm(v, side) {
  if (typeof v === 'string') {
    if (TS.test(v)) { formats[side].add(shape(v)); return '<timestamp>' }
    if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(v)) return '<jwt>'
    return v
  }
  if (Array.isArray(v)) return v.map((x) => norm(x, side))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, norm(x, side)]))
  return v
}
function diff(a, b, path, out) {
  if (JSON.stringify(a) === JSON.stringify(b)) return
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const k of keys) {
      if (!(k in a)) out.push(`${path}.${k}: (Java になし) rs=${JSON.stringify(b[k])}`)
      else if (!(k in b)) out.push(`${path}.${k}: java=${JSON.stringify(a[k])} (Rust になし)`)
      else diff(a[k], b[k], `${path}.${k}`, out)
    }
    return
  }
  out.push(`${path}: java=${JSON.stringify(a)} rs=${JSON.stringify(b)}`)
}

const results = {}
for (const [k, base] of Object.entries(TARGETS)) results[k] = await run(base)
let same = 0
const report = []
for (let i = 0; i < Math.max(results.java.length, results.rs.length); i++) {
  const j = results.java[i], r = results.rs[i]
  const d = []
  if (j.status !== r.status) d.push(`status: java=${j.status} rs=${r.status}`)
  if (j.ctype !== r.ctype) d.push(`content-type: java=${j.ctype} rs=${r.ctype}`)
  diff(norm(j.body, 'java'), norm(r.body, 'rs'), '$', d)
  if (d.length === 0) same++
  else report.push(`■ ${i + 1}. ${j.name}（${j.method} ${j.path} → java ${j.status} / rs ${r.status}）\n    ` + d.slice(0, 12).join('\n    ') + (d.length > 12 ? `\n    …他 ${d.length - 12} 件` : ''))
}
console.log(`steps=${results.java.length} 一致=${same} 差異=${report.length}`)
console.log('日時の形式 java:', [...formats.java].join(' | '))
console.log('日時の形式 rs  :', [...formats.rs].join(' | '))
console.log(report.join('\n'))
