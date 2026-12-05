import { describe, expect, it } from 'vitest'
import { demoLeads } from '../data/demoLeads'
import { categoryStats, dailyStats, getMetrics, priorityStats, reviewLead, scoreStats, statusStats } from './leads'

describe('Демонстрационные заявки', () => {
  it('сохраняют уникальные ID, синтетические адреса и текущее событие истории', () => {
    expect(demoLeads).toHaveLength(15)
    expect(new Set(demoLeads.map(lead => lead.id)).size).toBe(demoLeads.length)
    for (const lead of demoLeads) {
      expect(lead.email).toMatch(/@leadflow\.example$/)
      expect(lead.history.at(-1)?.status).toBe(lead.status)
      expect(lead.history[0].at).toBe(lead.createdAt)
    }
  })

  it('считает все заявки в датах и статусах, а в AI-метриках только проанализированные', () => {
    const total = demoLeads.length
    const analyzed = demoLeads.filter(lead => lead.analysis).length
    const sum = (rows: { count: number }[]) => rows.reduce((value, row) => value + row.count, 0)
    expect(sum(dailyStats(demoLeads))).toBe(total)
    expect(sum(statusStats(demoLeads))).toBe(total)
    for (const rows of [categoryStats(demoLeads), priorityStats(demoLeads), scoreStats(demoLeads)]) {
      expect(sum(rows)).toBe(analyzed)
    }
    expect(getMetrics(demoLeads)).toEqual({ total, high: 5, review: 3, success: 6, errors: 1, reviewed: 5 })
  })

  it('включает нулевые дни в динамику', () => {
    const dates = dailyStats(demoLeads.filter(lead => /2026-11-(21|23)/.test(lead.createdAt)))
    expect(dates.map(date => date.count)).toEqual([2, 0, 1])
    expect(dailyStats([])).toEqual([])
  })

  it('после ручной проверки обновляет историю и показатели, включая время при отстающих часах', () => {
    const pending = demoLeads.find(lead => lead.status === 'needs_review')!
    const updated = reviewLead(pending, 'qualified', pending.createdAt)
    expect(updated.status).toBe('qualified')
    expect(updated.history.slice(0, -1)).toEqual(pending.history)
    expect(updated.history.at(-1)?.status).toBe('qualified')
    expect(Date.parse(updated.history.at(-1)!.at)).toBeGreaterThan(Date.parse(pending.history.at(-1)!.at))
    expect(reviewLead(updated, 'rejected', pending.createdAt)).toBe(updated)
    expect(reviewLead(pending, 'rejected', pending.createdAt).history.at(-1)?.status).toBe('rejected')
    const metrics = getMetrics(demoLeads.map(lead => lead === pending ? updated : lead))
    expect(metrics).toMatchObject({ review: 2, success: 7, reviewed: 5 })
  })
})
