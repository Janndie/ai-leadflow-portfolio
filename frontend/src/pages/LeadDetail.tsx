import { ArrowLeft, Check, Clock3, FlaskConical, Sparkles, X } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useDemo } from '../app/DemoLayout'
import { EmptyState, PageHeading, Panel, PriorityBadge, StatusBadge } from '../components/ui'
import { statusLabel, timeLabel, type Lead } from '../features/leads'

function LeadRecord({ lead }: { lead: Lead }) {
  const { review, editDraft } = useDemo()
  const [feedback, setFeedback] = useState('')
  const [draft, setDraft] = useState<string>()
  const { analysis } = lead
  const metadata = [
    ['Имя', lead.name], ['Компания', lead.company], ['Email', lead.email], ['Телефон', lead.phone ?? 'Не указан'],
    ['Источник', lead.source], ['Дата создания (UTC)', timeLabel(lead.createdAt)],
  ]
  function decide(decision: 'qualified' | 'rejected') {
    setDraft(undefined)
    review(lead.id, decision)
    setFeedback(`Статус изменён в демо. ${statusLabel[decision]}.`)
  }

  return <>
    <Link className="back-link" to="/demo/leads"><ArrowLeft size={17} aria-hidden="true" />К списку заявок</Link>
    <PageHeading reference={lead.id} title={lead.name} description={lead.company}>
      <StatusBadge status={lead.status} />
    </PageHeading>
    {lead.status === 'needs_review' && <section className="review-box">
      <div><h2>Заявка на ручной проверке</h2><p>Решение применяется к демоданным до перезагрузки страницы.</p></div>
      <div><button className="button button-outline" type="button" onClick={() => decide('rejected')}><X size={16} aria-hidden="true" />Отклонить</button>
        <button className="button button-primary" type="button" onClick={() => decide('qualified')}><Check size={16} aria-hidden="true" />Подтвердить</button></div>
    </section>}
    <div className="detail-feedback" role="status">{feedback}</div>
    <div className="detail-grid">
      <div>
        <Panel title="Данные заявки">
          <dl className="lead-metadata">{metadata.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          <div className="plain-block"><h3>Оригинал обращения</h3><p>{lead.message}</p></div>
        </Panel>
        <Panel title="AI-анализ" description="Синтетический пример результата Gemini" actions={<span className="icon-tile violet"><Sparkles size={18} aria-hidden="true" /></span>}>
          {analysis ? <>
            <div className="analysis-summary">
              <div><span>Оценка</span><strong>{analysis.score}<small> / 100</small></strong></div>
              <div><span>Приоритет</span><PriorityBadge priority={analysis.priority} /></div>
              <div><span>Категория</span><strong>{analysis.category}</strong></div>
              {analysis.confidence !== undefined && <div><span>Уверенность</span><strong>{Math.round(analysis.confidence * 100)}%</strong></div>}
            </div>
            <div className="plain-block"><h3>Резюме</h3><p>{analysis.summary}</p></div>
            <div className="plain-block"><h3>Потребности</h3><ul>{analysis.needs.map(need => <li key={need}>{need}</li>)}</ul></div>
            <div className="plain-block"><h3>Ключевые теги</h3><div className="tag-row">{analysis.tags.map(tag => <span className="tag" key={tag}>{tag}</span>)}</div></div>
            <div className="plain-block action-block"><h3>Рекомендуемое действие</h3><p>{analysis.action}</p></div>
          </> : <div className="inline-empty"><FlaskConical size={18} aria-hidden="true" />AI-оценка для этой заявки пока недоступна.</div>}
        </Panel>
        {analysis?.draftResponse && <Panel title="Черновик ответа" description="Синтетический текст для проверки менеджером">
          {draft === undefined ? <>
            <div className="plain-block"><p>{lead.reviewedDraft ?? analysis.draftResponse}</p></div>
            {lead.status === 'needs_review' && <button className="button button-outline" type="button"
              onClick={() => setDraft(lead.reviewedDraft ?? analysis.draftResponse)}>Изменить черновик</button>}
          </> : <form onSubmit={event => {
            event.preventDefault()
            editDraft(lead.id, draft)
            setDraft(undefined)
            setFeedback('Черновик сохранён. Заявка остаётся на проверке.')
          }}>
            <label className="form-field">Текст ответа
              <textarea rows={5} value={draft} required maxLength={2000}
                onChange={event => setDraft(event.target.value)} />
            </label>
            <div className="tag-row">
              <button className="button button-primary" type="submit" disabled={!draft.trim()}>Сохранить правку</button>
              <button className="button button-outline" type="button" onClick={() => setDraft(undefined)}>Отменить правку</button>
            </div>
          </form>}
        </Panel>}
      </div>
      <Panel title="История обработки" description="Время событий указано в UTC">
        <ol className="timeline">{lead.history.map(({ status, at }) => <li key={status} aria-current={status === lead.status ? 'step' : undefined}>
          <span className="timeline-icon"><Clock3 size={15} aria-hidden="true" /></span>
          <div><strong>{statusLabel[status]}</strong><time dateTime={at}>{timeLabel(at)}</time></div>
        </li>)}</ol>
      </Panel>
    </div>
  </>
}

export default function LeadDetail() {
  const { leadId } = useParams()
  const { leads } = useDemo()
  const lead = leads.find(item => item.id === leadId)
  if (lead) return <LeadRecord key={lead.id} lead={lead} />
  return <section className="panel"><EmptyState title="Заявка не найдена" description="Выберите обращение из демонстрационного списка.">
    <Link className="button button-primary" to="/demo/leads">К списку заявок</Link>
  </EmptyState></section>
}
