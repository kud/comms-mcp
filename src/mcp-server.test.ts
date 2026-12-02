import { readFileSync } from 'node:fs'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { ChannelsClient, ThreadsClient } from '@todoist/comms-sdk'
import { afterEach, vi } from 'vitest'
import { getMcpServer, instructions } from './mcp-server.js'
import { createMockChannel, createMockThread, TEST_IDS } from './utils/test-helpers.js'

const packageVersion = (
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
        version: string
    }
).version

describe('instructions', () => {
    // Claude Code keeps only the first 4,096 characters of a server's instructions and drops the
    // rest without saying so.
    it('fit within the 4,096 characters Claude Code keeps', () => {
        expect(instructions.length).toBeLessThanOrEqual(4096)
    })

    // A wrong mention reaches the wrong person, so the syntax comes before the tool guidance and
    // survives any shorter limit.
    it('give the mention syntax and its rules before the tool guidance', () => {
        const lastRule = instructions.indexOf("3. Mentions render; they don't notify.")

        expect(lastRule).toBeGreaterThan(-1)
        expect(lastRule).toBeLessThan(instructions.indexOf('### Tools'))
    })

    // A model with only this server connected otherwise tells the user the other apps have no MCP
    // support.
    it('point to the MCP servers of the other Todoist apps', () => {
        expect(instructions.match(/https:\/\/ai\.todoist\.net\/mcp[\w/]*/g)).toEqual([
            'https://ai.todoist.net/mcp',
            'https://ai.todoist.net/mcp/automations',
        ])
    })
})

describe('getMcpServer', () => {
    it('reports the package version to clients', async () => {
        const server = getMcpServer({ token: 'test-token' })
        const client = new Client({ name: 'test-client', version: '1.0.0' })
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

        try {
            expect(client.getServerVersion()).toMatchObject({
                name: 'comms-mcp-server',
                version: packageVersion,
            })
        } finally {
            await client.close()
            await server.close()
        }
    })
})

// Clients that declare form elicitation don't reliably put the question to the user: headless and
// SDK-hosted Claude Code answers `cancel` at once, other clients never answer, and an unattended run
// has nobody to ask. So no tool asks, and a write goes through as it does for a client that cannot
// ask: https://github.com/todoist/todoist-mcp/issues/822
describe('confirmations over MCP', () => {
    afterEach(() => {
        vi.restoreAllMocks()
    })

    /**
     * Calls a tool over MCP with a client that cancels every question it is asked, as headless
     * Claude Code does, or that declares no elicitation at all. Returns the questions it was asked.
     */
    async function callAnswering(
        answer: 'cancel' | 'cannot ask',
        name: string,
        args: Record<string, unknown>,
    ) {
        const questions: string[] = []
        const server = getMcpServer({ token: 'test-token' })
        const client = new Client(
            { name: 'test-client', version: '1.0.0' },
            answer === 'cannot ask' ? {} : { capabilities: { elicitation: {} } },
        )
        if (answer === 'cancel') {
            client.setRequestHandler('elicitation/create', async (request) => {
                questions.push(request.params.message)
                return { action: 'cancel' }
            })
        }
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
        try {
            const result = await client.callTool({ name, arguments: args })
            return { questions, result }
        } finally {
            await client.close()
            await server.close()
        }
    }

    it.each(['cancel', 'cannot ask'] as const)(
        'should delete without asking when the client answers %s',
        async (answer) => {
            // Only the question names the thread, so nothing should look it up.
            const getThread = vi
                .spyOn(ThreadsClient.prototype, 'getThread')
                .mockResolvedValue(createMockThread({ title: 'Q3 planning' }))
            const deleteThread = vi
                .spyOn(ThreadsClient.prototype, 'deleteThread')
                .mockResolvedValue(undefined as never)

            const { questions, result } = await callAnswering(answer, 'delete-object', {
                targetType: 'thread',
                targetId: TEST_IDS.THREAD_1,
            })

            expect(questions).toEqual([])
            expect(getThread).not.toHaveBeenCalled()
            expect(deleteThread).toHaveBeenCalledWith(TEST_IDS.THREAD_1)
            expect(result.structuredContent).toEqual({
                type: 'delete_thread_result',
                success: true,
                targetType: 'thread',
                threadId: TEST_IDS.THREAD_1,
            })
        },
    )

    it('should notify everyone in a large channel without asking when the client cancels every question', async () => {
        // The channel is only looked up to decide whether to ask, so nothing should look it up.
        const getChannel = vi.spyOn(ChannelsClient.prototype, 'getChannel').mockResolvedValue(
            createMockChannel({
                name: 'Design',
                userIds: Array.from({ length: 11 }, (_, index) => index + 1),
            }),
        )
        const createThread = vi
            .spyOn(ThreadsClient.prototype, 'createThread')
            .mockResolvedValue(createMockThread())

        const { questions, result } = await callAnswering('cancel', 'create-thread', {
            channelId: TEST_IDS.CHANNEL_1,
            title: 'Q3 kickoff',
            content: 'Agenda inside',
            notifyAudience: 'channel',
        })

        expect(questions).toEqual([])
        expect(getChannel).not.toHaveBeenCalled()
        expect(createThread).toHaveBeenCalledWith({
            channelId: TEST_IDS.CHANNEL_1,
            title: 'Q3 kickoff',
            content: 'Agenda inside',
            recipients: undefined,
            groups: undefined,
            notifyAudience: 'channel',
        })
        expect(result.isError).toBeUndefined()
    })
})
