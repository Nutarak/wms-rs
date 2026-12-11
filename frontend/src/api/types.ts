/** 一覧 API の結果（1 ページ分のデータと全件数） */
export interface Page<T> {
  content: T[]
  total: number
}

export const EMPTY_PAGE = { content: [], total: 0 }
