import { LockOutlined, UserOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Divider, Form, Input, Space, Spin, Typography } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth, type Role } from '../auth/AuthContext'

interface LoginForm {
  username: string
  password: string
}

interface DemoAccount {
  username: string
  password: string
  displayName: string
  role: Role
}

const ROLE_LABEL: Record<Role, string> = { ADMIN: '管理者', OPERATOR: '作業者' }

/**
 * ログイン画面。
 * デモ環境ではアカウントごとの「ワンクリックログイン」ボタンを出す。
 * /login?demo=admin のように開くと、そのデモアカウントで自動ログインする。
 */
export default function LoginPage() {
  const { user, login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const autoUser = searchParams.get('demo')

  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([])
  const autoLoginTried = useRef(false)

  const from = (location.state as { from?: string } | null)?.from ?? '/'

  const doLogin = async (username: string, password: string) => {
    setSubmitting(true)
    setError(null)
    try {
      await login(username, password)
      navigate(from, { replace: true })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ログインに失敗しました')
    } finally {
      setSubmitting(false)
    }
  }

  useEffect(() => {
    api<DemoAccount[]>('/auth/demo-accounts')
      .then((accounts) => {
        setDemoAccounts(accounts)
        // ?demo=xxx の自動ログイン（StrictMode で 2 回呼ばれても 1 回だけ実行）
        const account = accounts.find((a) => a.username === autoUser)
        if (account && !autoLoginTried.current) {
          autoLoginTried.current = true
          doLogin(account.username, account.password)
        }
      })
      .catch(() => setDemoAccounts([]))
    // 初回表示時だけ実行する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (user) return <Navigate to={from} replace />

  if (autoUser && submitting) {
    return <Spin fullscreen tip="ログイン中..." />
  }

  return (
    <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', background: '#f0f2f5' }}>
      <Card style={{ width: 380 }}>
        <Typography.Title level={3} style={{ textAlign: 'center' }}>
          倉庫管理システム
        </Typography.Title>
        {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
        <Form<LoginForm> onFinish={({ username, password }) => doLogin(username, password)} size="large" autoComplete="off">
          <Form.Item name="username" rules={[{ required: true, message: 'ユーザー名を入力してください' }]}>
            <Input prefix={<UserOutlined />} placeholder="ユーザー名" />
          </Form.Item>
          <Form.Item name="password" rules={[{ required: true, message: 'パスワードを入力してください' }]}>
            <Input.Password prefix={<LockOutlined />} placeholder="パスワード" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={submitting}>
            ログイン
          </Button>
        </Form>

        {demoAccounts.length > 0 && (
          <>
            <Divider plain>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                デモアカウントでログイン
              </Typography.Text>
            </Divider>
            <Space orientation="vertical" style={{ width: '100%' }}>
              {demoAccounts.map((a) => (
                <Button key={a.username} block disabled={submitting} onClick={() => doLogin(a.username, a.password)}>
                  {ROLE_LABEL[a.role]}（{a.displayName}）としてログイン
                </Button>
              ))}
            </Space>
          </>
        )}
      </Card>
    </div>
  )
}
