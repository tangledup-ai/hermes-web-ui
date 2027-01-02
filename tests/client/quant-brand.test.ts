import { expect, it } from 'vitest'
import { AGENT_OPTIONS, GROUP_AGENT_OPTIONS } from '../../packages/client/src/utils/agent-options'
import { agentMetadata } from '../../packages/client/src/utils/agent-catalog'

it('shows Quant with the original protocol IDs in both chat pickers and the catalog', () => {
  expect(AGENT_OPTIONS.find(agent => agent.value === 'ekko-agent')?.label).toBe('Quant')
  expect(GROUP_AGENT_OPTIONS.find(agent => agent.value === 'ekko')?.label).toBe('Quant')
  expect(agentMetadata('ekko-agent')).toMatchObject({ name: 'Quant', icon: '/quanta.png' })
})
