import { describe, expect, it } from 'vitest'
import { simulateRag, simulateDecision, demoKnowledge, demoRagCases, summarizeDemoRag, type DemoRagCase } from './demoRag'

describe('offline RAG demonstration', () => {
  it('uses only fixed source text for a supported answer', () => {
    const result = simulateRag('consultation')
    expect(result.status).toBe('supported')
    expect(result.evidence).toHaveLength(1)
    expect(result.draft).toContain(result.evidence[0]!.text)
    expect(result.autoSend).toBe(false)
  })
  it('does not fabricate evidence for unknown questions or a provider outage', () => {
    for (const scenario of ['unknown', 'unavailable'] as const) {
      const result = simulateRag(scenario)
      expect(result.evidence).toEqual([])
      expect(result.draft).toContain('уточнить')
      expect(result.autoSend).toBe(false)
    }
  })
  it('requires review and never marks unavailable or empty output approved', () => {
    const result = simulateRag('crm')
    expect(simulateDecision(result, 'approved', ' ')).toBeNull()
    expect(simulateDecision(simulateRag('unavailable'), 'approved', 'ответ')).toBeNull()
    expect(simulateDecision(result, 'approved', 'Новый черновик')).toMatchObject({ edited: true, autoSend: false })
    expect(simulateDecision(result, 'rejected', result.draft)).toMatchObject({ decision: 'rejected', autoSend: false })
  })
})


it('exposes ten unique synthetic documents and covers every source', () => {
  expect(demoKnowledge).toHaveLength(10)
  expect(new Set(demoKnowledge.map(d => d.id)).size).toBe(10)
  const results = (Object.keys(demoRagCases) as DemoRagCase[]).map(simulateRag)
  expect(new Set(results.flatMap(r => r.evidence.map(d => d.id))).size).toBe(10)
  expect(summarizeDemoRag()).toMatchObject({ total: 12, supported: 10, insufficient: 1, unavailable: 1, tokens: 798, duration: 1495 })
})
