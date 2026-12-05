import { Link } from 'react-router-dom'
import { EmptyState } from '../components/ui'

export function NotFound({ demo = false }: { demo?: boolean }) {
  return <div className={demo ? 'panel' : 'site-container info-page'}><EmptyState title="Страница не найдена" description="Проверьте адрес или вернитесь к началу.">
    <Link className="button button-primary" to={demo ? '/demo' : '/'}>{demo ? 'К обзору' : 'На главную'}</Link>
  </EmptyState></div>
}
