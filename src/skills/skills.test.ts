import { describeServedSkills } from '@todoist/mcp-core/testing'
import { getMcpServer } from '../mcp-server.js'
import { registeredSkills } from './skills.js'

describeServedSkills({
    createServer: () => getMcpServer({ token: 'test-token' }),
    skills: registeredSkills,
})
