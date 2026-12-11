import { App as AntApp, ConfigProvider } from 'antd'
import jaJP from 'antd/locale/ja_JP'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './auth/AuthContext'
import './index.css'
import AppLayout from './layouts/AppLayout'
import DashboardPage from './pages/DashboardPage'
import LoginPage from './pages/LoginPage'
import InboundCreatePage from './pages/inbound/InboundCreatePage'
import InboundDetailPage from './pages/inbound/InboundDetailPage'
import InboundListPage from './pages/inbound/InboundListPage'
import InventoryPage from './pages/inventory/InventoryPage'
import ItemMasterPage from './pages/master/ItemMasterPage'
import LocationMasterPage from './pages/master/LocationMasterPage'
import PartnerMasterPage from './pages/master/PartnerMasterPage'
import OutboundCreatePage from './pages/outbound/OutboundCreatePage'
import OutboundDetailPage from './pages/outbound/OutboundDetailPage'
import OutboundListPage from './pages/outbound/OutboundListPage'
import StocktakeDetailPage from './pages/stocktake/StocktakeDetailPage'
import StocktakeListPage from './pages/stocktake/StocktakeListPage'
import TrainingRoute from './pages/training/TrainingRoute'
import Warehouse3DRoute from './pages/warehouse/Warehouse3DRoute'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* autoInsertSpace: 2 文字のボタン（「登録」など）に空白を入れる中国語向けの既定動作を無効にする */}
    <ConfigProvider locale={jaJP} button={{ autoInsertSpace: false }}>
      <AntApp style={{ height: '100%' }}>
        <AuthProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              {/* 入社前の人も見られるよう、ログイン不要（データベースも使わない） */}
              <Route path="/training" element={<TrainingRoute />} />
              <Route element={<AppLayout />}>
                <Route index element={<DashboardPage />} />
                <Route path="/inbound" element={<InboundListPage />} />
                <Route path="/inbound/new" element={<InboundCreatePage />} />
                <Route path="/inbound/:id" element={<InboundDetailPage />} />
                <Route path="/outbound" element={<OutboundListPage />} />
                <Route path="/outbound/new" element={<OutboundCreatePage />} />
                <Route path="/outbound/:id" element={<OutboundDetailPage />} />
                <Route path="/inventory" element={<InventoryPage />} />
                <Route path="/stocktake" element={<StocktakeListPage />} />
                <Route path="/stocktake/:id" element={<StocktakeDetailPage />} />
                <Route path="/warehouse-3d" element={<Warehouse3DRoute />} />
                <Route path="/master/items" element={<ItemMasterPage />} />
                <Route path="/master/locations" element={<LocationMasterPage />} />
                <Route path="/master/partners" element={<PartnerMasterPage />} />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </AntApp>
    </ConfigProvider>
  </StrictMode>,
)
