import {
  AppstoreOutlined,
  AuditOutlined,
  CarOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  GatewayOutlined,
  InboxOutlined,
  LogoutOutlined,
  ReadOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { Button, Layout, Menu, Space, Spin, Tag, theme, type MenuProps } from 'antd'
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'

const { Header, Sider, Content } = Layout

const ROLE_LABEL = { ADMIN: '管理者', OPERATOR: '作業者' } as const

/** /inbound/12 のような詳細画面でも、メニューの「入荷管理」を選択状態にする */
function selectedMenuKey(pathname: string): string {
  if (pathname.startsWith('/master/')) return pathname
  const first = '/' + (pathname.split('/')[1] ?? '')
  return first
}

export default function AppLayout() {
  const { user, loading, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const { token } = theme.useToken()

  if (loading) {
    return <Spin fullscreen />
  }
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />
  }

  const items: MenuProps['items'] = [
    { key: '/', icon: <DashboardOutlined />, label: 'ダッシュボード' },
    { key: '/inbound', icon: <InboxOutlined />, label: '入荷管理' },
    { key: '/outbound', icon: <CarOutlined />, label: '出荷管理' },
    { key: '/inventory', icon: <DatabaseOutlined />, label: '在庫照会' },
    { key: '/stocktake', icon: <AuditOutlined />, label: '棚卸' },
    { key: '/warehouse-3d', icon: <GatewayOutlined />, label: '3D 倉庫ビュー' },
    { key: '/training', icon: <ReadOutlined />, label: '入職前トレーニング' },
    ...(user.role === 'ADMIN'
      ? [
          {
            key: 'master',
            icon: <AppstoreOutlined />,
            label: 'マスタ管理',
            children: [
              { key: '/master/items', label: '商品マスタ' },
              { key: '/master/locations', label: 'ロケーションマスタ' },
              { key: '/master/partners', label: '取引先マスタ' },
            ],
          },
        ]
      : []),
  ]

  return (
    <Layout style={{ minHeight: '100%' }}>
      <Sider breakpoint="lg" collapsedWidth={0} width={220}>
        <div style={{ color: '#fff', fontSize: 18, fontWeight: 600, padding: '16px 24px' }}>WMS</div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[selectedMenuKey(location.pathname)]}
          defaultOpenKeys={['master']}
          items={items}
          onClick={({ key }) => navigate(key)}
        />
      </Sider>
      <Layout>
        <Header
          style={{
            background: token.colorBgContainer,
            padding: '0 24px',
            display: 'flex',
            justifyContent: 'flex-end',
          }}
        >
          <Space>
            <UserOutlined />
            {user.displayName}
            <Tag color={user.role === 'ADMIN' ? 'red' : 'blue'}>{ROLE_LABEL[user.role]}</Tag>
            <Button icon={<LogoutOutlined />} onClick={logout}>
              ログアウト
            </Button>
          </Space>
        </Header>
        <Content style={{ margin: 24 }}>
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  )
}
