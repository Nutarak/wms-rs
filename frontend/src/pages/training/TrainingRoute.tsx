import { Spin } from 'antd'
import { lazy, Suspense } from 'react'

// three.js は大きいので、トレーニング画面を開いたときだけ読み込む
const TrainingPage = lazy(() => import('./TrainingPage'))

export default function TrainingRoute() {
  return (
    <Suspense fallback={<Spin fullscreen />}>
      <TrainingPage />
    </Suspense>
  )
}
