import { createHttpLeadApi } from './leadApi'
import { createMockLeadApi, type MockScenario } from './mockLeadApi'

export const isDemoMode = import.meta.env.MODE !== 'connected'
export const isMockMode = isDemoMode || import.meta.env.VITE_USE_MOCK_API !== 'false'
const httpClient = isMockMode ? null : createHttpLeadApi(import.meta.env.VITE_API_BASE_URL ?? '')

export const getLeadApi = (scenario: MockScenario) => httpClient ?? createMockLeadApi(scenario)
