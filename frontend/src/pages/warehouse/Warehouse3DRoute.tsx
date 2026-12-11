import { Spin } from 'antd'
import { lazy, Suspense } from 'react'

// three.js は大きい（数百 KB）ので、3D 画面を開いたときだけ読み込む（コード分割）
const Warehouse3DPage = lazy(() => import('./Warehouse3DPage'))

export default function Warehouse3DRoute() {
  return (
    <Suspense fallback={<Spin />}>
      <Warehouse3DPage />
    </Suspense>
  )
}
