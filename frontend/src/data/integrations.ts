import { Building2, Database, Mail, Network, Send, Sparkles } from 'lucide-react'

export const integrations = [
  { id: 'gemini', name: 'Google Gemini', icon: Sparkles, color: 'violet', role: 'Квалификация', detail: 'Рабочий сценарий использует Gemini для категории, оценки и черновика ответа.' },
  { id: 'n8n', name: 'n8n', icon: Network, color: 'coral', role: 'Оркестрация', detail: 'Запускает обработку новых заявок и связывает её этапы.' },
  { id: 'supabase', name: 'Supabase', icon: Database, color: 'mint', role: 'Хранение и вход', detail: 'Хранит заявки и историю. Supabase Auth используется для входа в админку.' },
  { id: 'bitrix', name: 'Битрикс24', icon: Building2, color: 'sky', role: 'CRM', detail: 'Запись в CRM выполняется внешним сценарием n8n. В демо используются синтетические статусы.' },
  { id: 'telegram', name: 'Telegram', icon: Send, color: 'sky', role: 'Согласование', detail: 'Менеджер может подтвердить правку черновика, одобрить или отклонить ответ.' },
  { id: 'resend', name: 'Resend', icon: Mail, color: 'mint', role: 'Тестовая почта', detail: 'Тестовая очередь проверяет доставку синтетического письма после одобрения.' },
] as const
