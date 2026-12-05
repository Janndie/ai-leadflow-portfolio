import { Link } from 'react-router-dom'
import { Panel } from './ui'
import { summarizeDemoRag, telemetryExample } from '../features/demoRag'
import '../styles/demo-rag.css'

export default function DemoRagMetrics() {
  const metrics = summarizeDemoRag()
  return <div className="rag-demo-stack">
    <Panel title="Качество RAG" description="Результаты 12 фиксированных сценариев симуляции. Это не оценка точности модели на реальных данных." actions={<Link className="button button-outline" to="/demo/knowledge">Открыть RAG</Link>}>
      <div className="rag-demo-kpis">
        <div><strong>{metrics.total}</strong><span>Сценариев</span></div>
        <div><strong>{metrics.supported}</strong><span>С источниками</span></div>
        <div><strong>{metrics.insufficient}</strong><span>Без источника</span></div>
        <div><strong>{metrics.unavailable}</strong><span>Сбой модели</span></div>
      </div>
    </Panel>
    <Panel title="AI Observability" description="Иллюстративный пример телеметрии одного успешного запуска, не живые замеры Gemini или PostgreSQL.">
      <div className="rag-demo-kpis"><div><strong>3</strong><span>Вызова AI (пример)</span></div><div><strong>{metrics.tokens}</strong><span>Учтено токенов</span></div><div><strong>{(metrics.duration / 1000).toFixed(2)} с</strong><span>Время этапов</span></div><div><strong>0</strong><span>Ошибок в примере</span></div></div>
      <div className="rag-demo-table-wrap"><table className="rag-demo-table"><thead><tr><th scope="col">Этап</th><th scope="col">Вход</th><th scope="col">Выход</th><th scope="col">Задержка</th></tr></thead><tbody>{telemetryExample.map(stage => <tr key={stage.stage}><th scope="row">{stage.stage}</th><td>{stage.input ?? '—'}</td><td>{stage.output ?? '—'}</td><td>{stage.ms} мс</td></tr>)}</tbody></table></div>
      <p className="rag-demo-note">Тире означает отсутствие данных о токенах. В подключённом контуре телеметрия собирается на сервере; качество поиска оценивается отдельно на размеченных запросах.</p>
    </Panel>
  </div>
}
