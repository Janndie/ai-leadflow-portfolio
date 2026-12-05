import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { BookOpen, Check, CheckCheck, CircleAlert, ClipboardCheck, Database, Files, Inbox, Play, RotateCcw, Send, Sparkles, Workflow } from 'lucide-react'
import { PageHeading, Panel } from '../components/ui'

const pipeline = [
  { title: 'Получение заявки', detail: 'Тестовое обращение поступает в очередь обработки.', icon: Inbox },
  { title: 'Валидация', detail: 'Сценарий проверяет обязательные поля и формат email.', icon: ClipboardCheck },
  { title: 'Проверка дубликатов', detail: 'Рабочий поток ищет совпадения с ранее полученными заявками.', icon: Files },
  { title: 'AI-анализ Gemini', detail: 'Пример классификации обращения и расчёта оценки.', icon: Sparkles },
  { title: 'Гибридный поиск RAG', detail: 'Имитация векторного и полнотекстового поиска по базе знаний.', icon: BookOpen },
  { title: 'Проверка источников', detail: 'Черновик опирается на подтверждённые фрагменты; при отсутствии сведений запрашивается уточнение.', icon: ClipboardCheck },
  { title: 'Сохранение результата', detail: 'Симуляция сохранения анализа, источников и телеметрии.', icon: Database },
  { title: 'Telegram-согласование', detail: 'Симулируется решение менеджера. Реального сообщения нет.', icon: Send },
  { title: 'Синхронизация CRM', detail: 'Имитация создания или обновления тестовой сделки с решением менеджера.', icon: Workflow },
  { title: 'Завершение обработки', detail: 'Конвейер фиксирует итоговый статус обращения.', icon: CheckCheck },
]

type State = { kind: 'idle' | 'done' | 'failed' } | { kind: 'running'; index: number }

export default function Automation() {
  const [state, setState] = useState<State>({ kind: 'idle' })
  const [invalid, setInvalid] = useState(false)
  const running = state.kind === 'running'
  useEffect(() => {
    if (state.kind !== 'running') return
    const index = state.index
    const timer = window.setTimeout(() => {
      if (invalid && index === 1) setState({ kind: 'failed' })
      else if (index + 1 === pipeline.length) setState({ kind: 'done' })
      else setState({ kind: 'running', index: index + 1 })
    }, 575)
    return () => window.clearTimeout(timer)
  }, [invalid, state])

  const runStatus = state.kind === 'done' ? 'Тестовая заявка прошла все этапы.'
    : state.kind === 'failed' ? 'Симуляция остановлена: тестовая заявка не прошла валидацию.'
    : state.kind === 'running' ? `Выполняется: ${pipeline[state.index].title}`
    : 'Симуляция готова к запуску.'

  return <>
    <PageHeading title="Автоматизация" description="Запустите симуляцию обработки заявки на синтетических данных." />
    <div className="automation-layout">
      <Panel title="Конвейер обработки" description="Сценарий RAG, согласования и синхронизации">
        <ol className="workflow">{pipeline.map(({ title, detail, icon: Icon }, index) => {
          const done = state.kind === 'done' || (state.kind === 'failed' && index < 1) || (state.kind === 'running' && index < state.index)
          const active = state.kind === 'running' && index === state.index
          const failed = state.kind === 'failed' && index === 1
          const skipped = state.kind === 'failed' && index > 1
          const stage = done ? 'complete' : active ? 'active' : failed ? 'failed' : 'queued'
          return <li key={title} className={`workflow-${stage}`} aria-current={active ? 'step' : undefined}>
            <span className="workflow-icon"><Icon size={20} aria-hidden="true" /></span>
            <div><h3>{title}</h3><p>{detail}</p></div>
            <span className="workflow-state">{done ? <><Check size={14} aria-hidden="true" />Готово</> : active ? 'В работе' : failed ? <><CircleAlert size={14} aria-hidden="true" />Ошибка</> : skipped ? 'Пропущен' : 'Ожидание'}</span>
          </li>
        })}</ol>
      </Panel>
      <Panel title="Тестовый запуск" description="События симулируются локально в браузере.">
        <div className="simulation-controls">
          <label>Сценарий<select disabled={running} value={invalid ? 'error' : 'success'} onChange={event => {
            setInvalid(event.target.value === 'error')
            setState({ kind: 'idle' })
          }}><option value="success">Успешная обработка</option><option value="error">Ошибка валидации</option></select></label>
          <div className="simulation-actions">
            <button type="button" className="button button-primary" disabled={running} onClick={() => setState({ kind: 'running', index: 0 })}><Play size={16} aria-hidden="true" />Запустить</button>
            {state.kind !== 'idle' && <button type="button" className="button button-outline" onClick={() => setState({ kind: 'idle' })}><RotateCcw size={16} aria-hidden="true" />Сбросить</button>}
          </div>
          <div className={`simulation-feedback simulation-${state.kind}`} role="status">{runStatus}</div>
          <p>Для самостоятельной правки и согласования ответа откройте <Link to="/demo/knowledge">База знаний и RAG</Link>.</p>
        </div>
      </Panel>
    </div>
  </>
}
