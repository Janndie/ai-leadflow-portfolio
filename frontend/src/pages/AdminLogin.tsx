import { useState, type FormEvent } from 'react'
import { ArrowLeft, Eye, EyeOff, LockKeyhole, LogIn } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Brand } from '../components/ui'
import { legalLinks } from '../privacy/legalConfig'
import { supabaseAuth } from '../services/supabaseAuth'

export default function AdminLogin() {
  const [showPassword, setShowPassword] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabaseAuth || pending) return

    const fields = new FormData(event.currentTarget)
    setPending(true)
    setError('')
    try {
      const { error, data } = await supabaseAuth.signInWithPassword({
        email: String(fields.get('email') ?? '').trim(),
        password: String(fields.get('password') ?? ''),
      })
      if (error?.code === 'invalid_credentials') {
        setError('Неверный email или пароль.')
      } else if (error?.code === 'email_not_confirmed') {
        setError('Подтвердите email и повторите вход.')
      } else if (error?.status === 429) {
        setError('Слишком много попыток входа. Попробуйте позже.')
      } else if (error || !data.session) {
        setError('Войти не удалось. Повторите попытку.')
      }
    } catch {
      setError('Не удалось связаться со службой входа. Проверьте соединение.')
    } finally {
      setPending(false)
    }
  }

  return <main className="admin-login">
    <div className="admin-login-side">
      <Brand inverse />
      <div><p>Рабочая панель команды</p><span>Открывайте заявки, проверяйте анализ Gemini и отслеживайте работу автоматизации.</span></div>
      <Link to="/"><ArrowLeft size={17} aria-hidden="true" />На главную</Link>
    </div>
    <div className="admin-login-body">
      <section className="admin-login-card" aria-labelledby="admin-login-title">
        <span className="icon-tile"><LockKeyhole size={21} aria-hidden="true" /></span>
        <h1 id="admin-login-title">Вход для администратора</h1>
        <p>Введите email и пароль администратора. <Link to={legalLinks.policy.path} target="_blank" rel="noopener noreferrer">Политика обработки данных</Link>.</p>
        {supabaseAuth ? <form method="post" className="admin-login-form" onSubmit={signIn}>
          <div className="form-field">
            <label htmlFor="admin-email">Email</label>
            <input id="admin-email" name="email" type="email" autoComplete="username" required readOnly={pending} />
          </div>
          <div className="form-field">
            <label htmlFor="admin-password">Пароль</label>
            <div className="admin-password">
              <input id="admin-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required readOnly={pending} />
              <button type="button" className="icon-button" aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                aria-controls="admin-password" onClick={() => setShowPassword(value => !value)}>
                {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
          </div>
          {error && <p className="admin-inline-error" role="alert">{error}</p>}
          <button className="button button-primary" type="submit" disabled={pending}>
            <LogIn size={17} aria-hidden="true" />{pending ? 'Вход…' : 'Войти'}
          </button>
        </form> : <p className="admin-inline-error" role="alert">Вход недоступен в этом окружении.</p>}
      </section>
    </div>
  </main>
}
