import { PageHeading } from '../components/ui'
import { integrations } from '../data/integrations'

export default function Integrations() {
  return <>
    <PageHeading title="Интеграции" description="Сервисы рабочего сценария. Демопанель показывает примеры без подключения к внешним системам." />
    <div className="integration-grid">{integrations.map(({ name, icon: Icon, color, role, detail }) => (
      <section className="panel integration-card" key={name}>
        <div className="integration-card-top"><span className={`icon-tile ${color}`}><Icon size={23} strokeWidth={1.8} aria-hidden="true" /></span></div>
        <h2>{name}</h2><p className="integration-role">{role}</p><p>{detail}</p>
      </section>
    ))}</div>
  </>
}
