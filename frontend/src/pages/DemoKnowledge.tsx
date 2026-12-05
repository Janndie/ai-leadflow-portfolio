import { useState } from 'react'
import { BookOpen, Check, FlaskConical, RotateCcw, Search, Send, X } from 'lucide-react'
import { PageHeading, Panel } from '../components/ui'
import { demoKnowledge, demoRagCases, simulateDecision, simulateRag, type DemoRagCase } from '../features/demoRag'

import '../styles/demo-rag.css'

const statusLabels = { supported: 'Подтверждён источниками', insufficient: 'Недостаточно информации', unavailable: 'Проверка недоступна' }
export default function DemoKnowledge() {
  const [query, setQuery] = useState('')
  const visible = demoKnowledge.filter(doc => `${doc.title} ${doc.category} ${doc.text}`.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')))
  const [scenario, setScenario] = useState<DemoRagCase>('consultation')
  const [result, setResult] = useState<ReturnType<typeof simulateRag> | null>(null)
  const [draft, setDraft] = useState('')
  const [decision, setDecision] = useState<ReturnType<typeof simulateDecision>>(null)
  const reset = () => { setResult(null); setDraft(''); setDecision(null) }
  const start = () => { const next = simulateRag(scenario); setResult(next); setDraft(next.draft); setDecision(null) }
  return <>
    <PageHeading title="База знаний и RAG" description="Как система находит сведения, формирует черновик и передаёт его на согласование менеджеру." />
    <div className="rag-demo-flow" aria-label="Этапы обработки"><span>1 · Классификация</span><span>2 · Поиск источников</span><span>3 · Черновик</span><span>4 · Решение менеджера</span><span>5 · CRM</span></div>
    <div className="automation-layout">
      <Panel title="Демонстрационная база знаний" description="10 синтетических документов. В подключённом контуре поиск использует pgvector и полнотекстовое ранжирование.">
        <label className="rag-demo-search"><Search size={18} aria-hidden="true"/><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Поиск по документам" aria-label="Фильтр документов" /></label>
        <p className="rag-demo-note">Показано {visible.length} из {demoKnowledge.length} · Нажмите на документ для просмотра</p>
        <div className="rag-demo-list">{visible.map(doc => <details key={doc.id}>
          <summary><BookOpen size={18} aria-hidden="true"/><span><strong>{doc.title}</strong><small>{doc.category}</small></span><small>Готов</small></summary>
          <p>{doc.text}</p>
        </details>)}</div>
        {!visible.length && <p className="rag-demo-note">Документы не найдены.</p>}
      </Panel>
      <Panel title="Проверка ответа" description="Локальная симуляция на фиксированных примерах: без обращения к Gemini, базе данных и внешним сервисам.">
        <div className="simulation-controls">
          <label>Сценарий<select value={scenario} onChange={event => { if (Object.hasOwn(demoRagCases, event.target.value)) { setScenario(event.target.value as DemoRagCase); reset() } }}>
            {Object.entries(demoRagCases).map(([id, item]) => <option value={id} key={id}>{item.title}</option>)}
          </select></label>
          <p>{demoRagCases[scenario].question}</p>
          <div className="simulation-actions">
            <button type="button" className="button button-primary" onClick={start}><FlaskConical size={16} aria-hidden="true" />Запустить сценарий</button>
            {result && <button type="button" className="button button-outline" onClick={reset}><RotateCcw size={16} aria-hidden="true" />Сбросить</button>}
          </div>
          {result && <div role="status" className="simulation-feedback"><strong>{statusLabels[result.status]}</strong><p>AI-оценка: {result.score === null ? '—' : `${result.score}/100`} · Приоритет: {result.priority ?? '—'}</p><p>Демонстрационная оценка, не результат реального вызова модели.</p></div>}
        </div>
      </Panel>
    </div>
    {result && <div className="automation-layout">
      <Panel title="Источники ответа" description="Фрагменты фиксированного корпуса, на которых основан демонстрационный черновик.">
        {result.evidence.length ? <ol className="workflow">{result.evidence.map(doc => <li key={doc.id} className="workflow-complete"><span className="workflow-icon"><BookOpen size={18} aria-hidden="true" /></span><div><h3>{doc.title}</h3><p>{doc.text}</p></div></li>)}</ol> : <p>Подтверждённые источники отсутствуют. Вместо выдуманного ответа — запрос на уточнение.</p>}
      </Panel>
      <Panel title="Согласование менеджером" description="Имитация карточки Telegram и обновления сделки. Клиенту ничего не отправляется.">
        <div className="simulation-controls">
          <label htmlFor="demo-rag-draft">Черновик ответа</label><textarea id="demo-rag-draft" rows={5} value={draft} maxLength={3000} disabled={decision !== null} onChange={event => setDraft(event.target.value)} />
          {draft.trim() !== result.draft && <p>Ручная редакция. Источники относятся к исходному ответу.</p>}
          <div className="simulation-actions">
            <button type="button" className="button button-primary" disabled={decision !== null || !draft.trim() || result.status === 'unavailable'} onClick={() => setDecision(simulateDecision(result, 'approved', draft))}><Check size={16} aria-hidden="true" />Одобрить</button>
            <button type="button" className="button button-outline" disabled={decision !== null} onClick={() => setDecision(simulateDecision(result, 'rejected', draft))}><X size={16} aria-hidden="true" />Отклонить</button>
          </div>
          {decision && <div className="simulation-feedback" role="status"><p><Send size={16} aria-hidden="true" /> Telegram: решение зафиксировано (симуляция).</p><p>Bitrix24: {decision.crm} (симуляция).</p><p>Автоматической отправки клиенту нет.</p></div>}
        </div>
      </Panel>
    </div>}
  </>
}
