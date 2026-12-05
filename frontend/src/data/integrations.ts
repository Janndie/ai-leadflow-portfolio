import { Building2, Database, Mail, Network, Send, Sparkles } from 'lucide-react'

export const integrations = [
  { id: 'gemini', name: 'Google Gemini', icon: Sparkles, color: 'violet', role: 'Квалификация', detail: 'Gemini классифицирует заявку, формирует эмбеддинги и проверяет достаточность источников для ответа.' },
  { id: 'n8n', name: 'n8n', icon: Network, color: 'coral', role: 'Оркестрация', detail: 'Связывает этапы исходного процесса и принимает события RAG для доставки и обновления карточек Telegram.' },
  { id: 'supabase', name: 'Supabase', icon: Database, color: 'mint', role: 'Хранение и вход', detail: 'PostgreSQL хранит заявки, очереди, документы и телеметрию. pgvector и полнотекстовый поиск используются в RAG; Supabase Auth защищает административный вход.' },
  { id: 'bitrix', name: 'Битрикс24', icon: Building2, color: 'sky', role: 'CRM', detail: 'RAG-воркер синхронизирует тестовые сделки, результаты анализа и решения менеджера; исходный сценарий поддерживает интеграцию через n8n.' },
  { id: 'telegram', name: 'Telegram', icon: Send, color: 'sky', role: 'Согласование', detail: 'Менеджер может подтвердить правку черновика, одобрить или отклонить ответ.' },
  { id: 'resend', name: 'Resend', icon: Mail, color: 'mint', role: 'Тестовая почта', detail: 'Тестовая очередь проверяет доставку синтетического письма после одобрения.' },
] as const
