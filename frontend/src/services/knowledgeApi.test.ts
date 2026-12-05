import { describe, expect, it, vi } from 'vitest'
import { createAdminApi, isAccessDenied, AdminApiError } from './adminApi'
import { knowledgeDocument, knowledgeLabel, isFrozenKnowledge, isKnowledgeBusy } from './knowledgeSchemas'

const token = 'test-token'
const id = 'a1000000-0000-4000-8000-000000000002'
const fixture = { id, title: 'Документ', category: 'test', status: 'ready',
  version: 1, created_at: '2026-12-04T10:00:00+00:00', updated_at: '2026-12-04T10:00:00+00:00',
  chunk_count: '1', job_status: 'completed', attempts: 1, last_error_code: null }
const signal = () => new AbortController().signal

describe('Knowledge administration', () => {
  it('normalizes bigint counts and labels pending jobs', () => {
    const doc = knowledgeDocument.parse(fixture)
    expect(doc.chunk_count).toBe(1)
    expect(knowledgeLabel(doc)).toBe('Готов')
    expect(isFrozenKnowledge(doc.id)).toBe(true)
    const pending = knowledgeDocument.parse({...fixture,status:'draft',job_status:'pending'})
    expect(isKnowledgeBusy(pending)).toBe(true)
    expect(knowledgeLabel(pending)).toBe('В очереди')
  })

  it('uses the existing authenticated same-origin client', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({items:[fixture],limit:20,offset:0}))
    const api = createAdminApi(async () => token, fetcher)
    const page = await api.getKnowledge(token,20,0,signal())
    expect(page.items[0]?.chunk_count).toBe(1)
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/admin/knowledge/documents?limit=20&offset=0')
    const options = fetcher.mock.calls[0]?.[1]
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer test-token')
    expect(options?.cache).toBe('no-store')
    expect(options?.redirect).toBe('error')
  })

  it('validates document identity and rejects malformed results', async () => {
    const api = createAdminApi(async () => token, async () => Response.json({document:{...fixture,content:'test'}}))
    expect((await api.getKnowledgeDocument(token,id,signal())).content).toBe('test')
    await expect(api.getKnowledgeDocument(token,'11111111-1111-4111-8111-111111111111',signal())).rejects.toBeInstanceOf(AdminApiError)
  })

  it('sends versioned edit and stable creation identifier', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_path, init) => Response.json({
      outcome: init?.method === 'POST' ? 'created' : 'updated', id, version: 1, status:'draft',
    }))
    const api = createAdminApi(async () => token, fetcher)
    const fields = {title:'Тест',content:'Синтетический текст',category:'test'}
    await api.createKnowledgeDocument(token,id,fields,signal())
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({id,...fields})
    await api.editKnowledgeDocument(token,id,1,fields,signal())
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('PATCH')
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({expectedVersion:1,...fields})
  })

  it('does not interpret protected documents as lost admin access', async () => {
    const api = createAdminApi(async () => token, async () => Response.json({code:'DOCUMENT_PROTECTED'},{status:403}))
    try {
      await api.archiveKnowledgeDocument(token,id,1,signal())
      throw new Error('Expected rejection')
    } catch (error) {
      expect(error).toBeInstanceOf(AdminApiError)
      expect(isAccessDenied(error as AdminApiError)).toBe(false)
    }
  })

  it('does not send requests after session changes', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({}))
    const api = createAdminApi(async () => 'different-token',fetcher)
    await expect(api.getKnowledge(token,20,0,signal())).rejects.toBeInstanceOf(AdminApiError)
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('Knowledge indexing', () => {
  const requestId = '22222222-2222-4222-8222-222222222222'
  const docId = '11111111-1111-4111-8111-111111111111'
  const queued = {outcome:'queued',id:docId,version:2,job_id:requestId,job_status:'pending'}

  it('sends exact version, idempotency key and explicit approval', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(queued,{status:202}))
    const api = createAdminApi(async () => token,fetcher)
    const result = await api.indexKnowledgeDocument(token,docId,2,requestId,true,signal())
    expect(result.job_id).toBe(requestId)
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/admin/knowledge/documents/'+docId+'/index')
    expect(fetcher.mock.calls[0]?.[1]?.method).toBe('POST')
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({expectedVersion:2,requestId,syntheticApproved:true})
  })

  it('refuses missing approval and invalid versions before network access', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(queued))
    const api = createAdminApi(async () => token,fetcher)
    await expect(api.indexKnowledgeDocument(token,docId,2,requestId,false,signal())).rejects.toBeInstanceOf(AdminApiError)
    await expect(api.indexKnowledgeDocument(token,docId,0,requestId,true,signal())).rejects.toBeInstanceOf(AdminApiError)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects mismatched queue identities and versions', async () => {
    for (const result of [{...queued,id}, {...queued,job_id:id}, {...queued,version:1}]) {
      const api = createAdminApi(async () => token,async () => Response.json(result))
      await expect(api.indexKnowledgeDocument(token,docId,2,requestId,true,signal())).rejects.toBeInstanceOf(AdminApiError)
    }
  })

  it('maps server-disabled indexing without losing the admin session', async () => {
    const api = createAdminApi(async () => token,async () => Response.json({code:'INDEXING_DISABLED'},{status:503}))
    await expect(api.indexKnowledgeDocument(token,docId,2,requestId,true,signal())).rejects.toThrow('Индексация пока отключена.')
  })
})

describe('RAG playground', () => {
  const chunkId='22222222-2222-4222-8222-222222222222'
  const quote='Стоимость составляет 3000 рублей.'
  const source={document_id:id,chunk_id:chunkId,document_title:'Консультация'}
  const candidate={...source,category:'test',chunk_index:0,similarity:0.87,lexical_match:true,semantic_match:true,rrf_score:0.03}
  const result={status:'supported',answer:quote,requires_review:true,candidates:[candidate],evidence:[{...source,quote}],timing:{embedding_ms:100,search_ms:50,grounding_ms:500,total_ms:650}}
  it('uses the authorized playground route and validates evidence', async () => {
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json(result))
    const api=createAdminApi(async()=>token,fetcher)
    expect((await api.testKnowledge(token,'Сколько стоит консультация?',true,signal())).answer).toBe(quote)
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/admin/knowledge/playground')
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({question:'Сколько стоит консультация?',syntheticApproved:true})
  })
  it('rejects mismatched answer text and evidence identities',async()=>{
    for(const invalid of [{...result,answer:'Стоимость 5000 рублей.'},{...result,evidence:[{...source,document_id:chunkId,quote}]},{...result,status:'insufficient'}]){
      const api=createAdminApi(async()=>token,async()=>Response.json(invalid))
      await expect(api.testKnowledge(token,'Тестовый вопрос',true,signal())).rejects.toBeInstanceOf(AdminApiError)
    }
  })
  it('requires explicit approval before network access',async()=>{
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json(result))
    const api=createAdminApi(async()=>token,fetcher)
    await expect(api.testKnowledge(token,'Тестовый вопрос',false,signal())).rejects.toBeInstanceOf(AdminApiError)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('accepts a refusal without a draft',async()=>{
    const api=createAdminApi(async()=>token,async()=>Response.json({...result,status:'insufficient',answer:null,evidence:[]}))
    expect((await api.testKnowledge(token,'Тестовый вопрос',true,signal())).answer).toBeNull()
  })
})

describe('RAG test lead',()=>{
  const quote='Стоимость консультации составляет 3000 рублей.'
  const source={document_id:id,chunk_id:'22222222-2222-4222-8222-222222222222',document_title:'Консультация'}
  const result={version:1,mode:'synthetic-lead-v1',run_id:'33333333-3333-4333-8333-333333333333',
    scenario:'consultation',message:'Сколько стоит консультация?',
    classification:{category:'ai',score:60,priority:'medium'},classification_ms:200,
    rag:{status:'supported',answer:quote,requires_review:true,candidates:[{...source,category:'test',chunk_index:0,similarity:0.87,lexical_match:true,semantic_match:true,rrf_score:0.03}],evidence:[{...source,quote}],timing:{embedding_ms:100,search_ms:50,grounding_ms:500,total_ms:650}},
    draft_response:'Здравствуйте!\n\n'+quote,requires_review:true,auto_send:false,decision:'pending',delivery:'preview_only',total_ms:850}
  it('sends only a selected synthetic scenario',async()=>{
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json(result))
    const api=createAdminApi(async()=>token,fetcher)
    const actual=await api.testLead(token,'consultation',signal())
    expect(actual.draft_response).toBe(result.draft_response)
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/admin/knowledge/test-lead')
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({scenario:'consultation'})
  })
  it('rejects unsafe delivery and fabricated draft fields',async()=>{
    for(const invalid of [{...result,auto_send:true},{...result,draft_response:'Выдуманная цена'},{...result,scenario:'crm'},{...result,decision:'approved'}]){
      const api=createAdminApi(async()=>token,async()=>Response.json(invalid))
      await expect(api.testLead(token,'consultation',signal())).rejects.toBeInstanceOf(AdminApiError)
    }
  })
  it('accepts classification failure without pretending success',async()=>{
    const api=createAdminApi(async()=>token,async()=>Response.json({...result,classification:null}))
    expect((await api.testLead(token,'consultation',signal())).classification).toBeNull()
  })
})
