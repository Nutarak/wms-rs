import { App } from 'antd'
import { useEffect, useState } from 'react'
import { EMPTY_PAGE, type Page } from '../api/types'

/**
 * 検索条件・ページ番号を持ち、一覧 API を呼ぶフック。
 * 条件が変わるたびに取り直し、古いリクエストの結果は捨てる（速い連続操作でも表示がずれない）。
 *
 * @param key     取得先を表す文字列（API のパスなど）。変わると取り直す
 * @param fetcher 条件・ページ（0 始まり）・件数を受け取って 1 ページ分を返す
 */
export function usePagedList<T, F extends object>(
  key: string,
  fetcher: (filters: F, page: number, size: number) => Promise<Page<T>>,
  pageSize = 20,
) {
  const { message } = App.useApp()
  const [filters, setFilters] = useState<F>({} as F)
  const [page, setPage] = useState(1)
  const [reloadCount, setReloadCount] = useState(0)

  const requestKey = JSON.stringify({ key, filters, page, reloadCount })
  const [result, setResult] = useState<{ key: string; data: Page<T> }>({ key: '', data: EMPTY_PAGE })

  useEffect(() => {
    let cancelled = false
    fetcher(filters, page - 1, pageSize)
      .then((data) => {
        if (!cancelled) setResult({ key: requestKey, data })
      })
      .catch((e: unknown) => {
        if (cancelled) return
        message.error(e instanceof Error ? e.message : '読み込みに失敗しました')
        setResult((prev) => ({ key: requestKey, data: prev.data }))
      })
    return () => {
      cancelled = true
    }
    // requestKey に key / filters / page / reloadCount がすべて含まれる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey])

  const reload = () => setReloadCount((n) => n + 1)

  return {
    data: result.data,
    loading: result.key !== requestKey,
    /** antd Table の pagination にそのまま渡せる設定 */
    pagination: {
      current: page,
      pageSize,
      total: result.data.total,
      showSizeChanger: false,
      showTotal: (total: number) => `全 ${total} 件`,
      onChange: setPage,
    },
    /** 新しい条件で 1 ページ目から検索（同じ条件でも取り直す） */
    search: (f: F) => {
      setPage(1)
      setFilters(f)
      reload()
    },
    reload,
  }
}
