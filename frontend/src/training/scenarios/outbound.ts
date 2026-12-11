/**
 * レッスン 2：出荷指示 → 引当 → ピッキング → 出荷確定
 *
 * レッスン 1 の続き。入荷で入庫したボールペン（A-03-01）が、ここでは出荷される。
 */
import type { DockOrder } from '../../api/warehouse'
import { baseStock, demoLocations } from '../demoWarehouse'
import type { L10n, Scenario, SimState, SimStock } from '../types'

const t = (ja: string, zh: string): L10n => ({ ja, zh })

const ORDER_NO = 'OB-DEMO-001'
const PEN = { code: 'A-03-01', itemCode: 'ITM-0003', itemName: 'ボールペン（黒）', unit: '箱' }
const PAPER = { code: 'A-02-01', itemCode: 'ITM-0002', itemName: 'コピー用紙 A4', unit: '箱' }
const PEN_STOCK = 118
const PAPER_STOCK = 60
const PEN_QTY = 30
const PAPER_QTY = 20

const order: DockOrder = {
  id: 1,
  orderNo: ORDER_NO,
  partnerName: 'サンプル小売株式会社',
  scheduledDate: '本日',
  totalQty: PEN_QTY + PAPER_QTY,
}

/** 在庫のうち、このレッスンで動かす 2 行だけを差し替える */
function withStock(pen: Pick<SimStock, 'quantity' | 'allocatedQty'>, paper: Pick<SimStock, 'quantity' | 'allocatedQty'>) {
  return [
    ...baseStock.filter((s) => s.code !== PAPER.code),
    { ...PAPER, ...paper },
    { ...PEN, ...pen },
  ]
}

const initial: SimState = {
  inboundWaiting: [],
  outboundWaiting: [],
  stock: withStock(
    { quantity: PEN_STOCK, allocatedQty: 0 },
    { quantity: PAPER_STOCK, allocatedQty: 0 },
  ),
}

export const outboundLesson: Scenario = {
  id: 'outbound',
  title: t('引当 → ピッキング → 出荷', '分配 → 拣货 → 出货'),
  summary: t(
    '注文を受けてから、在庫を確保し、棚から取り出してトラックに積むまで',
    '从接到订单，到预留库存、从货架取货并装车为止',
  ),
  locations: demoLocations,
  initial,
  steps: [
    // ------------------------------------------------------------ 0. 全体像
    {
      id: 'overview',
      title: t('出荷の全体像', '出货全貌'),
      caption: t(
        '出荷指示 → 引当 → ピッキング → 出荷確定',
        '出货指令 → 分配 → 拣货 → 确认出货',
      ),
      body: [
        t(
          '出荷は、入荷と逆向きの流れです。ただし、入荷になかった大事な段階が 1 つあります。商品を棚から取り出す前に、まず在庫を「この注文のために取り置く」こと。これが引当です。',
          '出货是与入荷相反的流程。不过多了一个入荷里没有的重要环节：在从货架取货之前，先把库存「为这张订单预留起来」，这就是引当（分配库存）。',
        ),
        t(
          'このレッスンでは、前のレッスンで入庫したボールペン（A-03-01）と、コピー用紙（A-02-01）の 2 品目を出荷します。',
          '本课会出货上一课入库的圆珠笔（A-03-01）和复印纸（A-02-01）两种商品。',
        ),
      ],
      points: [
        t('流れは 4 段階：出荷指示 → 引当 → ピッキング → 出荷確定', '流程共四个阶段：出货指令 → 分配 → 拣货 → 确认出货'),
        t('在庫が実際に減るのは、最後の「出荷確定」のとき', '库存真正减少，是在最后的「确认出货」时'),
      ],
      terms: [
        {
          ja: '出荷指示',
          zh: '出货指令',
          en: 'Outbound order',
          note: t('「誰に、何を、いくつ、いつまでに送るか」を示す注文。', '指明「发给谁、发什么、多少、何时之前」的订单。'),
        },
      ],
      screen: { route: '/outbound', label: t('出荷管理', '出荷管理') },
      focus: { kind: 'overview' },
      readMs: 7000,
    },

    // ------------------------------------------------------------ 1. 出荷指示
    {
      id: 'order',
      title: t('出荷指示が登録される', '登记出货指令'),
      caption: t(
        '出荷先・予定日・商品と数量を登録します。まだ在庫は動きません',
        '登记发货对象、预定日、商品和数量。此时库存还不会动',
      ),
      body: [
        t(
          'お客様（出荷先）から注文を受けると、出荷指示として登録します。商品と数量のほか、出荷の予定日も決まります。',
          '收到客户（发货对象）的订单后，登记为出货指令。除商品和数量外，还要确定预定的发货日。',
        ),
        t(
          'この時点では、まだ商品を取り置いていません。つまり、同じ在庫を別の注文が先に使ってしまう可能性が残っています。',
          '此时还没有为它预留商品。也就是说，同一批库存仍有可能被别的订单先用掉。',
        ),
      ],
      points: [
        t('状態は「出荷指示（ORDERED）」', '状态为「出货指令（ORDERED）」'),
        t('在庫はまだ 1 個も動かない', '库存一件都还没有动'),
      ],
      tables: [
        {
          caption: t('出荷指示の例（出荷管理 → 新規登録）', '出货指令示例（出荷管理 → 新建）'),
          columns: [t('出荷番号', '出货编号'), t('出荷先', '发货对象'), t('商品', '商品'), t('数量', '数量'), t('状態', '状态')],
          rows: [
            [ORDER_NO, order.partnerName, PEN.itemName, String(PEN_QTY), t('出荷指示', '出货指令')],
            [ORDER_NO, order.partnerName, PAPER.itemName, String(PAPER_QTY), t('出荷指示', '出货指令')],
          ],
        },
      ],
      screen: { route: '/outbound/new', label: t('出荷指示の登録画面', '出货指令登记画面') },
      focus: { kind: 'dock', dock: 'shipping' },
      readMs: 7000,
    },

    // ------------------------------------------------------------ 2. 引当
    {
      id: 'allocate',
      title: t('引当：在庫を取り置く', '分配：预留库存'),
      caption: t(
        'この注文のために在庫を確保します。確保した在庫は、他の注文には使えません',
        '为这张订单预留库存。预留的库存，其他订单不能再用',
      ),
      body: [
        t(
          '引当では、在庫の中から、この注文に使う分を取り置きます。同時に「どの棚から取るか」も決まります（このアプリでは棚番の順に割り当てます）。3D では、取り置かれた箱がオレンジ色になります。',
          '分配时，从库存中为这张订单预留出要用的部分，同时决定「从哪个货架取货」（本应用按库位号顺序分配）。3D 里，被预留的箱子会变成橙色。',
        ),
        t(
          'なぜ必要か：引当をしないと、同じ在庫を 2 つの注文が取り合い、後から「足りない」と分かってしまいます。先に取り置けば、その注文は確実に出荷できます。',
          '为什么需要：不预留的话，两张订单会抢同一批库存，事后才发现「不够」。先预留好，这张订单就一定能发出去。',
        ),
        t(
          '1 品目でも足りないときは、一部だけ引当することはせず、何も引当しないで「どの商品がいくつ足りないか」を知らせます。',
          '只要有一种商品不够，就不会只预留一部分，而是一件都不预留，并告知「哪种商品缺多少」。',
        ),
        t(
          '※ 3D では分かりやすくするため、引当済みの注文がある間、出荷場の扉の外にトラックが待つ表現にしています。',
          '※ 为便于理解，3D 里只要有已分配的订单，发货区门外就会有一辆卡车在等候。',
        ),
      ],
      points: [
        t('在庫数は変わらない。変わるのは「引当済」の数', '库存数不变，变的是「已分配」数量'),
        t('引当可能数 ＝ 在庫数 − 引当済数', '可分配数 ＝ 库存数 − 已分配数'),
      ],
      terms: [
        {
          ja: '引当',
          zh: '分配（预留库存）',
          en: 'Allocation',
          note: t(
            '注文のために在庫を取り置くこと。会計の「引当金」（将来の支出に備えて先に取り分けておく金額）も、同じ「取り分けておく」という発想です。',
            '为订单预留库存。会计里的「准备金（引当金）」——为将来的支出预先留出的金额——也是同样「先留出来」的思路。',
          ),
          etymology: t(
            '英語の allocate は、ラテン語の ad-（〜へ）＋ locare（置く）が語源で、前のレッスンのロケーション（location）と同じ仲間です。「ある場所へ置く」が元の意味で、そこから「割り当てる」になりました。',
            '英语 allocate 来自拉丁语 ad-（向）＋ locare（放置），与上一课的库位（location）同源。本义是「放到某个位置」，后来引申为「分配」。',
          ),
        },
        {
          ja: '引当済数／引当可能数',
          zh: '已分配数／可分配数',
          en: 'Allocated / Available',
          note: t(
            '引当済数は取り置き済みの数、引当可能数は、まだ他の注文に使える数。',
            '已分配数是已预留的数量，可分配数是还能给其他订单使用的数量。',
          ),
        },
        {
          ja: '欠品',
          zh: '缺货',
          en: 'Stock-out',
          note: t('必要な数に対して、使える在庫が足りないこと。', '可用库存不足以满足需要的数量。'),
        },
      ],
      tables: [
        {
          caption: t('引当後の在庫照会', '分配后的库存查询'),
          columns: [t('商品', '商品'), t('ロケーション', '库位'), t('在庫数', '库存数'), t('引当済', '已分配'), t('引当可能', '可分配')],
          rows: [
            [PEN.itemName, PEN.code, String(PEN_STOCK), String(PEN_QTY), String(PEN_STOCK - PEN_QTY)],
            [PAPER.itemName, PAPER.code, String(PAPER_STOCK), String(PAPER_QTY), String(PAPER_STOCK - PAPER_QTY)],
          ],
          highlight: [
            [0, 3],
            [0, 4],
            [1, 3],
            [1, 4],
          ],
        },
      ],
      screen: { route: '/outbound', label: t('出荷詳細 →「引当」ボタン', '出货详情 →「引当」按钮') },
      focus: { kind: 'location', code: PEN.code },
      highlight: PEN.code,
      effect: (s) => ({
        ...s,
        outboundWaiting: [order],
        stock: withStock(
          { quantity: PEN_STOCK, allocatedQty: PEN_QTY },
          { quantity: PAPER_STOCK, allocatedQty: PAPER_QTY },
        ),
      }),
      readMs: 9000,
    },

    // ------------------------------------------------------------ 3. ピッキング
    {
      id: 'pick',
      title: t('ピッキング：棚から取り出す', '拣货：从货架取货'),
      caption: t(
        'ピッキングリストの通りに、棚から商品を取り出します',
        '按拣货单的指示，从货架上取出商品',
      ),
      body: [
        t(
          '引当で決まった棚番の通りに、作業者が棚から商品を取り出します。どの棚から何個取るかを書いたものが、ピッキングリストです。',
          '作业员按分配时确定的库位，从货架上取货。写明「从哪个货架取多少」的单子，就是拣货单。',
        ),
        t(
          '一般に、ピッキングは倉庫の作業時間の中で大きな割合を占めます。棚の間を歩く距離が長いほど時間がかかるので、棚番の順に回れるようリストが並んでいます。',
          '一般来说，拣货在仓库的作业时间中占很大比例。在货架之间走的路越长，花的时间越多，所以拣货单按库位号顺序排列，方便顺路取货。',
        ),
      ],
      points: [
        t(
          'ピッキングは、出荷の流れの中で「待ち」ができやすい場所（ボトルネックの候補）の 1 つ',
          '拣货是出货流程中容易出现「排队等待」的环节之一（瓶颈候选）',
        ),
        t('取り間違いを防ぐため、現場ではバーコードで商品と棚番を確認することが多い', '为了防止拿错，现场通常用条码核对商品和库位号'),
      ],
      terms: [
        {
          ja: 'ピッキング',
          zh: '拣货',
          en: 'Picking',
          note: t('注文に合わせて、棚から商品を取り出す作業。', '根据订单，从货架上取出商品的作业。'),
        },
        {
          ja: 'ピッキングリスト',
          zh: '拣货单',
          en: 'Pick list',
          note: t('どの棚から、何を、いくつ取るかを書いた指示書。', '写明从哪个货架取什么、取多少的指示单。'),
        },
      ],
      tables: [
        {
          caption: t('ピッキングリスト（引当済の出荷詳細に表示）', '拣货单（显示在已分配的出货详情中）'),
          columns: [t('棚番', '库位号'), t('商品', '商品'), t('数量', '数量')],
          rows: [
            [PAPER.code, PAPER.itemName, String(PAPER_QTY)],
            [PEN.code, PEN.itemName, String(PEN_QTY)],
          ],
          highlight: [
            [0, 0],
            [1, 0],
          ],
        },
      ],
      screen: { route: '/outbound', label: t('出荷詳細のピッキングリスト', '出货详情中的拣货单') },
      focus: { kind: 'route', dock: 'shipping', code: PAPER.code },
      highlight: PAPER.code,
      readMs: 9000,
    },

    // ------------------------------------------------------------ 4. 出荷確定
    {
      id: 'ship',
      title: t('出荷確定：トラックに積んで出発', '确认出货：装车发出'),
      caption: t(
        '棚から出荷場へ運んで積み込み、出荷確定で在庫が減ります',
        '从货架运到发货区装车，确认出货后库存才减少',
      ),
      body: [
        t(
          'ピッキングした商品を出荷場へ運び、トラックに積みます。そして「出荷確定」を行うと、システムの在庫が減ります。',
          '把拣好的商品运到发货区并装上卡车。然后执行「确认出货」，系统里的库存才会减少。',
        ),
        t(
          '3D では、棚 → フォークリフト → トラックの順に荷物が動き、最後の積み込みが終わるとトラックが出発します。',
          '3D 里，货物依次从货架 → 叉车 → 卡车移动，最后一件装完后卡车离开。',
        ),
      ],
      points: [
        t('在庫数と引当済数の、両方が減る（取り置きが「使われた」ため）', '库存数和已分配数都会减少（因为预留的部分被「用掉」了）'),
        t(
          '棚卸中の棚からは出荷できない（数えている間に在庫が動くと、差異が正しく出なくなるため）',
          '正在盘点的货架不能出货（盘点期间库存变动，会让差异算不准）',
        ),
      ],
      terms: [
        {
          ja: '出荷確定',
          zh: '确认出货',
          en: 'Ship confirm',
          note: t('荷物が倉庫を出たことを、システムに記録する操作。在庫が減るのはここ。', '把「货物已离开仓库」记入系统的操作。库存就是在这里减少的。'),
        },
        {
          ja: '積み込み',
          zh: '装车',
          en: 'Loading',
          note: t('出荷する荷物をトラックの荷台に積むこと。', '把要发的货装到卡车车厢里。'),
        },
      ],
      screen: { route: '/outbound', label: t('出荷詳細 →「出荷確定」ボタン', '出货详情 →「出荷确定」按钮') },
      focus: { kind: 'route', dock: 'shipping', code: PEN.code },
      effect: (s) => ({
        ...s,
        outboundWaiting: [],
        stock: withStock(
          { quantity: PEN_STOCK - PEN_QTY, allocatedQty: 0 },
          { quantity: PAPER_STOCK - PAPER_QTY, allocatedQty: 0 },
        ),
      }),
      events: () => [
        {
          txType: 'OUTBOUND',
          code: PAPER.code,
          itemCode: PAPER.itemCode,
          itemName: PAPER.itemName,
          change: -PAPER_QTY,
          after: PAPER_STOCK - PAPER_QTY,
          refNo: ORDER_NO,
        },
        {
          txType: 'OUTBOUND',
          code: PEN.code,
          itemCode: PEN.itemCode,
          itemName: PEN.itemName,
          change: -PEN_QTY,
          after: PEN_STOCK - PEN_QTY,
          refNo: ORDER_NO,
        },
      ],
      readMs: 6000,
    },

    // ------------------------------------------------------------ 5. 在庫履歴
    {
      id: 'ledger',
      title: t('在庫が減り、履歴が残る', '库存减少，并留下履历'),
      caption: t(
        '出庫の記録が、伝票番号つきで残ります',
        '出库的记录会连同单据编号一起保留下来',
      ),
      body: [
        t(
          `出荷確定の結果、${PEN.itemName} は ${PEN_STOCK} → ${PEN_STOCK - PEN_QTY}、${PAPER.itemName} は ${PAPER_STOCK} → ${PAPER_STOCK - PAPER_QTY} になりました。引当済数は 0 に戻っています。`,
          `确认出货后，${PEN.itemName} 从 ${PEN_STOCK} 变为 ${PEN_STOCK - PEN_QTY}，${PAPER.itemName} 从 ${PAPER_STOCK} 变为 ${PAPER_STOCK - PAPER_QTY}，已分配数回到 0。`,
        ),
        t(
          '在庫履歴には、棚ごとに「出庫」の行が追加されます。入荷のときと同じく、後から「なぜこの数になったか」を追えます。',
          '库存履历里会按货架各追加一行「出库」记录。和入荷时一样，事后可以追溯「为什么是这个数」。',
        ),
      ],
      points: [
        t(
          '※ このデモアプリでは、引当は在庫履歴に残りません（引当済数が変わるだけ）。会社のシステムによっては、引当も記録されます',
          '※ 本演示应用中，分配不会写入库存履历（只是已分配数变化）。有些公司的系统会把分配也记录下来',
        ),
        t('出荷の取消：出荷確定の前なら取消でき、引当済みなら引当が解除されて在庫は元に戻る', '取消出货：确认出货之前可以取消，已分配的会解除分配，库存恢复原状'),
      ],
      tables: [
        {
          caption: t('在庫照会', '库存查询'),
          columns: [t('商品', '商品'), t('ロケーション', '库位'), t('在庫数', '库存数'), t('引当済', '已分配'), t('引当可能', '可分配')],
          rows: [
            [PEN.itemName, PEN.code, String(PEN_STOCK - PEN_QTY), '0', String(PEN_STOCK - PEN_QTY)],
            [PAPER.itemName, PAPER.code, String(PAPER_STOCK - PAPER_QTY), '0', String(PAPER_STOCK - PAPER_QTY)],
          ],
          highlight: [
            [0, 2],
            [1, 2],
          ],
        },
        {
          caption: t('在庫履歴', '库存履历'),
          columns: [t('種別', '类型'), t('ロケーション', '库位'), t('商品', '商品'), t('増減', '增减'), t('変更後', '变更后'), t('伝票', '单据')],
          rows: [
            [t('出庫', '出库'), PAPER.code, PAPER.itemName, `−${PAPER_QTY}`, String(PAPER_STOCK - PAPER_QTY), ORDER_NO],
            [t('出庫', '出库'), PEN.code, PEN.itemName, `−${PEN_QTY}`, String(PEN_STOCK - PEN_QTY), ORDER_NO],
          ],
          highlight: [
            [0, 3],
            [1, 3],
          ],
        },
      ],
      screen: { route: '/inventory', label: t('在庫照会・在庫履歴', '库存查询・库存履历') },
      focus: { kind: 'location', code: PEN.code },
      highlight: PEN.code,
      readMs: 9000,
    },

    // ------------------------------------------------------------ 6. まとめ
    {
      id: 'summary',
      title: t('まとめ', '总结'),
      caption: t(
        '出荷指示 → 引当 → ピッキング → 出荷確定 → 在庫履歴',
        '出货指令 → 分配 → 拣货 → 确认出货 → 库存履历',
      ),
      body: [
        t(
          '入荷と出荷をあわせて見ると、倉庫システムの核心が見えてきます。荷物が動くたびに、システムの在庫が現物と合うように更新され、その理由が履歴に残る、という仕組みです。',
          '把入荷和出货放在一起看，就能看到仓库系统的核心：每搬动一次货物，系统里的库存就跟着更新以便和实物一致，并把原因记入履历。',
        ),
        t(
          '出荷側で特に大切なのは「引当」です。引当があるから、約束した注文は確実に出せますし、同じ在庫を取り合うことがありません。',
          '出货这边最关键的是「引当（分配）」。有了分配，答应了的订单才能确保发出，也不会出现几张订单抢同一批库存。',
        ),
      ],
      points: [
        t('確認：在庫数が実際に減るのは、引当と出荷確定のどちら？ → 出荷確定', '自测：库存数真正减少，是在分配还是确认出货时？→ 确认出货'),
        t('確認：引当済の在庫は、他の注文に使える？ → 使えない', '自测：已分配的库存，其他订单能用吗？→ 不能'),
        t('次のレッスン：棚卸（在庫の数え直し）', '下一课：盘点（重新清点库存）'),
      ],
      screen: { route: '/outbound/new', label: t('デモ環境で実際に操作してみる（要ログイン）', '在演示环境里实际操作一下（需登录）') },
      focus: { kind: 'overview' },
      readMs: 8000,
    },
  ],
}
