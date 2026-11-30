import { type CommsApi, CommsRequestError, type SearchResult } from '@todoist/comms-sdk'
import { vi } from 'vitest'
import {
    createMockConversation,
    createMockUser,
    extractStructuredContent,
    extractTextContent,
    TEST_ERRORS,
    TEST_IDS,
    usersByIds,
} from '../utils/test-helpers.js'
import { ToolNames } from '../utils/tool-names.js'
import { listConversations } from './list-conversations.js'

const mockCommsApi = vi.mocked(
    {
        conversations: {
            getConversations: vi.fn(),
            getConversation: vi.fn(),
        },
        search: {
            search: vi.fn(),
        },
        users: {
            getSessionUser: vi.fn(),
        },
        workspaceUsers: {
            getUsersByIds: vi.fn(),
        },
    } as unknown as CommsApi,
    true,
)

const { LIST_CONVERSATIONS } = ToolNames

function createConversationHit(conversationId: string): SearchResult {
    return {
        id: `conversation_${conversationId}`,
        type: 'conversation',
        title: `Title ${conversationId}`,
        snippet: `Title ${conversationId}`,
        snippetCreatorId: TEST_IDS.USER_1,
        snippetLastUpdated: new Date('2024-01-01T00:00:00Z'),
        conversationId,
        userIds: [TEST_IDS.USER_1],
    }
}

// Queues one search response per page; every page but the last says more follow.
function mockSearchPages(pages: SearchResult[][]) {
    for (const [index, hits] of pages.entries()) {
        const more = index < pages.length - 1
        mockCommsApi.search.search.mockResolvedValueOnce({
            items: hits,
            hasMore: more,
            ...(more ? { nextCursorMark: `page-${index + 2}` } : {}),
            isPlanRestricted: false,
        })
    }
}

function mockSearchHits(hits: SearchResult[], nextCursorMark?: string) {
    mockCommsApi.search.search.mockResolvedValue({
        items: hits,
        hasMore: nextCursorMark !== undefined,
        nextCursorMark,
        isPlanRestricted: false,
    })
}

describe(`${LIST_CONVERSATIONS} tool`, () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    describe('listing conversations', () => {
        it('should list all conversations in a workspace', async () => {
            const mockConversations = [
                createMockConversation({
                    id: TEST_IDS.CONVERSATION_1,
                    title: 'Project Discussion',
                    userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
                }),
                createMockConversation({
                    id: TEST_IDS.CONVERSATION_2,
                    title: 'Design Review',
                    userIds: [TEST_IDS.USER_1, TEST_IDS.USER_3],
                }),
            ]

            mockCommsApi.conversations.getConversations.mockResolvedValue(mockConversations)
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([
                    { id: TEST_IDS.USER_1, fullName: 'Alice Johnson' },
                    { id: TEST_IDS.USER_2, fullName: 'Bob Smith' },
                    { id: TEST_IDS.USER_3, fullName: 'Carol Davis' },
                ]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                archived: false,
                limit: 21,
            })

            const textContent = extractTextContent(result)
            expect(textContent).toContain('Found 2 conversations')
            expect(textContent).toContain('## [Project Discussion]')
            expect(textContent).toContain('## [Design Review]')
            expect(textContent).toContain('Alice Johnson')
            expect(textContent).toContain('Bob Smith')
            expect(textContent).toContain('Carol Davis')

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent).toEqual({
                type: 'list_conversations',
                workspaceId: TEST_IDS.WORKSPACE_1,
                totalConversations: 2,
                hasMore: false,
                conversations: expect.arrayContaining([
                    expect.objectContaining({
                        id: TEST_IDS.CONVERSATION_1,
                        title: 'Project Discussion',
                        userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
                        participantNames: ['Alice Johnson', 'Bob Smith'],
                        archived: false,
                    }),
                    expect.objectContaining({
                        id: TEST_IDS.CONVERSATION_2,
                        title: 'Design Review',
                        userIds: [TEST_IDS.USER_1, TEST_IDS.USER_3],
                        participantNames: ['Alice Johnson', 'Carol Davis'],
                    }),
                ]),
            })
        })

        it('should handle empty conversation list', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([])

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain('No conversations found.')

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent).toEqual({
                type: 'list_conversations',
                workspaceId: TEST_IDS.WORKSPACE_1,
                conversations: [],
                totalConversations: 0,
                hasMore: false,
            })
        })

        it('should handle single conversation', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation(),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain('Found 1 conversation in')

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.totalConversations).toBe(1)
        })
    })

    describe('conversation details', () => {
        it('should fall back to "Conversation <id>" heading when title is missing', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ title: undefined }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain(`## [Conversation ${TEST_IDS.CONVERSATION_1}]`)

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversations[0]).not.toHaveProperty('title')
        })

        it('should include snippet when present', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ snippet: 'Last message preview' }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain('**Snippet:** Last message preview')

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversations[0]).toHaveProperty(
                'snippet',
                'Last message preview',
            )
        })

        it('should omit snippet when empty', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ snippet: '' }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).not.toContain('**Snippet:**')

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversations[0]).not.toHaveProperty('snippet')
        })

        it('should show archived status', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ archived: true }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain('**Archived:** Yes')

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversations[0].archived).toBe(true)
        })

        it('should generate a conversation URL when the SDK does not provide one', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ url: undefined }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            const conversation = structuredContent.conversations[0] as { conversationUrl: string }
            expect(conversation.conversationUrl).toContain(`/msg/${TEST_IDS.CONVERSATION_1}`)
        })

        it('should use the SDK-provided URL when present', async () => {
            const sdkUrl = 'https://comms.todoist.com/11111/msg/conv-id-99/'
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ url: sdkUrl }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversations[0]).toHaveProperty('conversationUrl', sdkUrl)
        })
    })

    describe('participant resolution', () => {
        it('should fall back to participant ID when name lookup fails, preserving alignment', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2] }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_2, fullName: 'Bob' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain(`**Participants:** ${TEST_IDS.USER_1}, Bob`)

            // participantNames stays positionally aligned with userIds: the unresolved
            // first user falls back to its stringified ID, the second resolves to a name.
            const structuredContent = extractStructuredContent(result)
            const conversation = structuredContent.conversations[0] as {
                userIds: number[]
                participantNames: string[]
            }
            expect(conversation.userIds).toEqual([TEST_IDS.USER_1, TEST_IDS.USER_2])
            expect(conversation.participantNames).toEqual([String(TEST_IDS.USER_1), 'Bob'])
        })

        it('should cap displayed participants at five and summarize the rest', async () => {
            const userIds = [101, 102, 103, 104, 105, 106, 107]
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ id: TEST_IDS.CONVERSATION_1, userIds }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds(userIds.map((id) => ({ id, fullName: `User ${id}` }))),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1 },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain(
                '**Participants:** User 101, User 102, User 103, User 104, User 105, and 2 more',
            )
            expect(textContent).not.toContain('User 106')

            const structuredContent = extractStructuredContent(result)
            const conversation = structuredContent.conversations[0] as {
                userIds: number[]
                participantNames: string[]
            }
            // Full participant set is retained so the true count isn't ambiguous...
            expect(conversation.userIds).toEqual([101, 102, 103, 104, 105, 106, 107])
            // ...but only the first five are resolved to names.
            expect(conversation.participantNames).toEqual([
                'User 101',
                'User 102',
                'User 103',
                'User 104',
                'User 105',
            ])

            // Only the five displayed participants are resolved, not all seven
            expect(mockCommsApi.workspaceUsers.getUsersByIds).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                userIds: [101, 102, 103, 104, 105],
            })
        })

        it('should resolve participants across conversations in one request', async () => {
            const conversations = Array.from({ length: 25 }, (_, i) =>
                createMockConversation({ id: `conv-${i}`, userIds: [1000 + i] }),
            )
            mockCommsApi.conversations.getConversations.mockResolvedValue(conversations)
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds(
                    Array.from({ length: 25 }, (_, i) => ({
                        id: 1000 + i,
                        fullName: `User ${1000 + i}`,
                    })),
                ),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 25 },
                mockCommsApi,
            )

            expect(mockCommsApi.workspaceUsers.getUsersByIds).toHaveBeenCalledTimes(1)

            const textContent = extractTextContent(result)
            expect(textContent).toContain('User 1000')
            expect(textContent).toContain('User 1024')
        })
    })

    describe('includeArchived', () => {
        it('should ask the API for active conversations only by default', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation(),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            await listConversations.execute({ workspaceId: TEST_IDS.WORKSPACE_1 }, mockCommsApi)

            // Omitting `archived` makes the API return archived conversations too.
            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledTimes(1)
            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                archived: false,
                limit: 21,
            })
        })

        it('should fetch active and archived conversations in one request when includeArchived is true', async () => {
            const activeConversation = createMockConversation({
                id: TEST_IDS.CONVERSATION_1,
                title: 'Active Chat',
            })
            const archivedConversation = createMockConversation({
                id: TEST_IDS.CONVERSATION_2,
                title: 'Archived Chat',
                archived: true,
            })

            mockCommsApi.conversations.getConversations.mockResolvedValue([
                activeConversation,
                archivedConversation,
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, includeArchived: true },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledTimes(1)
            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                limit: 21,
            })

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.totalConversations).toBe(2)
            expect(structuredContent.conversations).toEqual([
                expect.objectContaining({ title: 'Active Chat', archived: false }),
                expect.objectContaining({ title: 'Archived Chat', archived: true }),
            ])
        })
    })

    describe('paging', () => {
        // Ordered newest first, as the API returns them.
        const pageRows = [
            createMockConversation({
                id: '01900000-0000-7000-8000-000000000003',
                lastActive: new Date('2024-03-03T10:00:00Z'),
            }),
            createMockConversation({
                id: '01900000-0000-7000-8000-000000000002',
                lastActive: new Date('2024-03-02T10:00:00Z'),
            }),
            createMockConversation({
                id: '01900000-0000-7000-8000-000000000001',
                lastActive: new Date('2024-03-01T10:00:00Z'),
            }),
        ]

        beforeEach(() => {
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_1, fullName: 'Alice' }]),
            )
        })

        it('should ask for one more row than limit', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([])

            await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 2 },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                archived: false,
                limit: 3,
            })
        })

        it('should return limit rows and a cursor when the API has more', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue(pageRows)

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 2 },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversations.map((c) => c.id)).toEqual([
                '01900000-0000-7000-8000-000000000003',
                '01900000-0000-7000-8000-000000000002',
            ])
            expect(structuredContent.totalConversations).toBe(2)
            expect(structuredContent.hasMore).toBe(true)
            expect(structuredContent.cursor).toEqual(expect.any(String))
            expect(extractTextContent(result)).toContain(
                'More results available. Use the cursor to fetch the next page.',
            )
        })

        it('should report no more pages when the API returns limit rows or fewer', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue(pageRows.slice(0, 2))

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 2 },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.totalConversations).toBe(2)
            expect(structuredContent.hasMore).toBe(false)
            expect(structuredContent).not.toHaveProperty('cursor')
            expect(extractTextContent(result)).not.toContain('More results available')
        })

        it('should continue after the last row of the previous page', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValueOnce(pageRows)
            const first = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 2 },
                mockCommsApi,
            )
            const { cursor } = extractStructuredContent(first)

            mockCommsApi.conversations.getConversations.mockResolvedValueOnce([])
            await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 2, cursor },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).toHaveBeenLastCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                archived: false,
                limit: 3,
                olderThan: new Date('2024-03-02T10:00:00Z'),
                beforeId: '01900000-0000-7000-8000-000000000002',
            })
        })

        it.each([
            ['not base64 JSON', 'next-page'],
            [
                'missing beforeId',
                Buffer.from('{"olderThan":"2024-03-02T10:00:00.000Z"}').toString('base64url'),
            ],
            [
                'an invalid date',
                Buffer.from('{"olderThan":"soon","beforeId":"x"}').toString('base64url'),
            ],
        ])('should reject a cursor that is %s before calling the API', async (_name, cursor) => {
            await expect(
                listConversations.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, cursor },
                    mockCommsApi,
                ),
            ).rejects.toThrow(
                '`cursor` is not a list-conversations cursor. Pass the cursor from the previous page unchanged.',
            )
            expect(mockCommsApi.conversations.getConversations).not.toHaveBeenCalled()
        })
    })

    describe('participantIds', () => {
        const ME = TEST_IDS.USER_1
        const ALICE = TEST_IDS.USER_2
        const BOB = TEST_IDS.USER_3

        const selfChat = createMockConversation({ id: 'conv-self', userIds: [ME] })
        const dmWithAlice = createMockConversation({ id: 'conv-alice', userIds: [ME, ALICE] })
        const groupWithAliceAndBob = createMockConversation({
            id: 'conv-alice-bob',
            title: 'Alice and Bob',
            userIds: [BOB, ME, ALICE],
        })
        const secondGroupWithAliceAndBob = createMockConversation({
            id: 'conv-alice-bob-2',
            userIds: [ALICE, BOB, ME],
        })
        const dmWithBob = createMockConversation({ id: 'conv-bob', userIds: [ME, BOB] })

        function scanRow(index: number) {
            return createMockConversation({
                id: `conv-scan-${index}`,
                userIds: [ME, 90000 + index],
                lastActive: new Date(Date.UTC(2024, 0, 1, 0, 0, 0) - index * 1000),
            })
        }

        beforeEach(() => {
            mockCommsApi.users.getSessionUser.mockResolvedValue(createMockUser({ id: ME }))
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([
                    { id: ME, fullName: 'Me' },
                    { id: ALICE, fullName: 'Alice' },
                    { id: BOB, fullName: 'Bob' },
                ]),
            )
        })

        it('should return every conversation with exactly these participants plus you', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                selfChat,
                dmWithAlice,
                groupWithAliceAndBob,
                dmWithBob,
                secondGroupWithAliceAndBob,
            ])

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [ALICE, BOB] },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversations.map((c) => c.id)).toEqual([
                'conv-alice-bob',
                'conv-alice-bob-2',
            ])
            expect(structuredContent.totalConversations).toBe(2)
            expect(structuredContent).not.toHaveProperty('hasMore')
            expect(structuredContent).not.toHaveProperty('cursor')
            expect(extractTextContent(result)).toMatchSnapshot()
        })

        it('should find the conversation with only you for an empty array', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([dmWithAlice, selfChat])

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [] },
                mockCommsApi,
            )

            expect(extractStructuredContent(result).conversations.map((c) => c.id)).toEqual([
                'conv-self',
            ])
        })

        it('should treat your own ID in participantIds as already included', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([selfChat, dmWithAlice])

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [ME, ALICE] },
                mockCommsApi,
            )

            expect(extractStructuredContent(result).conversations.map((c) => c.id)).toEqual([
                'conv-alice',
            ])
        })

        it('should scan with the largest page the API allows, active only by default', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([dmWithAlice])

            await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [ALICE] },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledTimes(1)
            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                archived: false,
                limit: 500,
            })
        })

        it('should include archived conversations in the scan when includeArchived is true', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ id: 'conv-alice', userIds: [ME, ALICE], archived: true }),
            ])

            const result = await listConversations.execute(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    participantIds: [ALICE],
                    includeArchived: true,
                },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                limit: 500,
            })
            expect(extractStructuredContent(result).conversations).toEqual([
                expect.objectContaining({ id: 'conv-alice', archived: true }),
            ])
        })

        it('should walk every page and find a match past the first', async () => {
            const firstPage = Array.from({ length: 500 }, (_, index) => scanRow(index))
            mockCommsApi.conversations.getConversations
                .mockResolvedValueOnce(firstPage)
                .mockResolvedValueOnce([dmWithAlice])

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [ALICE] },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledTimes(2)
            expect(mockCommsApi.conversations.getConversations).toHaveBeenNthCalledWith(2, {
                workspaceId: TEST_IDS.WORKSPACE_1,
                archived: false,
                limit: 500,
                olderThan: new Date(Date.UTC(2024, 0, 1, 0, 0, 0) - 499 * 1000),
                beforeId: 'conv-scan-499',
            })
            expect(extractStructuredContent(result).conversations.map((c) => c.id)).toEqual([
                'conv-alice',
            ])
        })

        it('should throw rather than return a partial result when the workspace is too large to scan', async () => {
            let page = 0
            mockCommsApi.conversations.getConversations.mockImplementation(async () => {
                const offset = page++ * 500
                return Array.from({ length: 500 }, (_, index) => scanRow(offset + index))
            })

            await expect(
                listConversations.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [ALICE] },
                    mockCommsApi,
                ),
            ).rejects.toThrow(
                `Workspace ${TEST_IDS.WORKSPACE_1} has more than 10000 conversations, too many to search by participant.`,
            )
            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledTimes(21)
        })

        it('should answer from a workspace with exactly as many conversations as the scan reads', async () => {
            let page = 0
            mockCommsApi.conversations.getConversations.mockImplementation(async () => {
                if (page === 20) {
                    return []
                }
                const offset = page++ * 500
                return Array.from({ length: 500 }, (_, index) => scanRow(offset + index))
            })

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [90000 + 9999] },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledTimes(21)
            expect(extractStructuredContent(result).conversations.map((c) => c.id)).toEqual([
                'conv-scan-9999',
            ])
        })

        it('should suggest includeArchived when no active conversation matches', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([dmWithBob])

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [ALICE] },
                mockCommsApi,
            )

            expect(extractStructuredContent(result)).toEqual({
                type: 'list_conversations',
                workspaceId: TEST_IDS.WORKSPACE_1,
                conversations: [],
                totalConversations: 0,
            })
            expect(extractTextContent(result)).toMatchSnapshot()
        })

        it('should not suggest includeArchived when archived conversations were searched', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([dmWithBob])

            const result = await listConversations.execute(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    participantIds: [ALICE],
                    includeArchived: true,
                },
                mockCommsApi,
            )

            expect(extractTextContent(result)).not.toContain('includeArchived')
        })

        it.each([
            ['limit', { limit: 5 }],
            ['cursor', { cursor: 'next-page' }],
        ])('should reject %s with participantIds', async (_name, paging) => {
            await expect(
                listConversations.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, participantIds: [ALICE], ...paging },
                    mockCommsApi,
                ),
            ).rejects.toThrow(
                '`limit` and `cursor` do not apply with `participantIds`: it returns every match in one call.',
            )
            expect(mockCommsApi.conversations.getConversations).not.toHaveBeenCalled()
        })

        it('should reject participantIds with searchText', async () => {
            await expect(
                listConversations.execute(
                    {
                        workspaceId: TEST_IDS.WORKSPACE_1,
                        participantIds: [ALICE],
                        searchText: 'Outcasts',
                    },
                    mockCommsApi,
                ),
            ).rejects.toThrow('Pass either `participantIds` or `searchText`, not both.')
            expect(mockCommsApi.search.search).not.toHaveBeenCalled()
            expect(mockCommsApi.conversations.getConversations).not.toHaveBeenCalled()
        })
    })

    describe('searchText', () => {
        beforeEach(() => {
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([
                    { id: TEST_IDS.USER_1, fullName: 'Alice' },
                    { id: TEST_IDS.USER_2, fullName: 'Bob' },
                ]),
            )
        })

        it('should search conversations by title with the largest page the API allows', async () => {
            mockSearchHits([])

            await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(mockCommsApi.search.search).toHaveBeenCalledTimes(1)
            expect(mockCommsApi.search.search).toHaveBeenCalledWith({
                type: 'conversations',
                query: 'Outcasts',
                workspaceId: TEST_IDS.WORKSPACE_1,
                limit: 100,
            })
        })

        it('should return a hit that is not on the first list page', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation({ id: TEST_IDS.CONVERSATION_1, title: 'First page chat' }),
            ])
            mockSearchHits([createConversationHit(TEST_IDS.CONVERSATION_2)])
            mockCommsApi.conversations.getConversation.mockResolvedValue(
                createMockConversation({
                    id: TEST_IDS.CONVERSATION_2,
                    title: 'Outcasts',
                    userIds: [TEST_IDS.USER_1],
                    url: undefined,
                }),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversations).not.toHaveBeenCalled()
            expect(mockCommsApi.conversations.getConversation).toHaveBeenCalledWith(
                TEST_IDS.CONVERSATION_2,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain('Found 1 conversation in')
            expect(textContent).toContain('## [Outcasts]')
            expect(textContent).toContain('**Participants:** Alice')
            expect(textContent).not.toContain('First page chat')

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent).toEqual({
                type: 'list_conversations',
                workspaceId: TEST_IDS.WORKSPACE_1,
                totalConversations: 1,
                conversations: [
                    {
                        id: TEST_IDS.CONVERSATION_2,
                        workspaceId: TEST_IDS.WORKSPACE_1,
                        title: 'Outcasts',
                        userIds: [TEST_IDS.USER_1],
                        participantNames: ['Alice'],
                        archived: false,
                        lastActive: '2024-01-01T00:00:00.000Z',
                        conversationUrl: expect.stringContaining(`/msg/${TEST_IDS.CONVERSATION_2}`),
                    },
                ],
            })
        })

        it('should load a conversation once when several hits share it', async () => {
            mockSearchHits([
                createConversationHit(TEST_IDS.CONVERSATION_1),
                createConversationHit(TEST_IDS.CONVERSATION_1),
            ])
            mockCommsApi.conversations.getConversation.mockResolvedValue(
                createMockConversation({ id: TEST_IDS.CONVERSATION_1 }),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversation).toHaveBeenCalledTimes(1)
            expect(extractStructuredContent(result).totalConversations).toBe(1)
        })

        it('should drop archived hits by default', async () => {
            mockSearchHits([
                createConversationHit(TEST_IDS.CONVERSATION_1),
                createConversationHit(TEST_IDS.CONVERSATION_2),
            ])
            mockCommsApi.conversations.getConversation.mockImplementation(async (id) =>
                createMockConversation({ id, archived: id === TEST_IDS.CONVERSATION_2 }),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.totalConversations).toBe(1)
            expect(structuredContent.conversations).toEqual([
                expect.objectContaining({ id: TEST_IDS.CONVERSATION_1, archived: false }),
            ])
        })

        it('should keep archived hits when includeArchived is true', async () => {
            mockSearchHits([
                createConversationHit(TEST_IDS.CONVERSATION_1),
                createConversationHit(TEST_IDS.CONVERSATION_2),
            ])
            mockCommsApi.conversations.getConversation.mockImplementation(async (id) =>
                createMockConversation({ id, archived: id === TEST_IDS.CONVERSATION_2 }),
            )

            const result = await listConversations.execute(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    searchText: 'Outcasts',
                    includeArchived: true,
                },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.totalConversations).toBe(2)
            expect(structuredContent.conversations).toEqual([
                expect.objectContaining({ id: TEST_IDS.CONVERSATION_1, archived: false }),
                expect.objectContaining({ id: TEST_IDS.CONVERSATION_2, archived: true }),
            ])
        })

        it('should drop a hit whose conversation no longer exists and log it', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
            mockSearchHits([
                createConversationHit(TEST_IDS.CONVERSATION_1),
                createConversationHit(TEST_IDS.CONVERSATION_2),
            ])
            mockCommsApi.conversations.getConversation.mockImplementation(async (id) => {
                if (id === TEST_IDS.CONVERSATION_1) {
                    throw new CommsRequestError('Not found', 404)
                }
                return createMockConversation({ id })
            })

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.totalConversations).toBe(1)
            expect(structuredContent.conversations).toEqual([
                expect.objectContaining({ id: TEST_IDS.CONVERSATION_2 }),
            ])
            expect(consoleError).toHaveBeenCalledWith(
                `${LIST_CONVERSATIONS}: dropped search hits for missing conversations`,
                { dropped: 1, of: 2 },
            )

            consoleError.mockRestore()
        })

        it('should report no conversations when every hit no longer exists', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
            mockSearchHits([createConversationHit(TEST_IDS.CONVERSATION_1)])
            mockCommsApi.conversations.getConversation.mockRejectedValue(
                new CommsRequestError('Not found', 404),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(extractTextContent(result)).toContain('No conversations found.')
            consoleError.mockRestore()
        })

        it.each([
            ['a forbidden request', new CommsRequestError('Forbidden', 403)],
            ['a network failure', new Error('socket hang up')],
        ])('should surface %s from a lookup', async (_name, lookupError) => {
            mockSearchHits([createConversationHit(TEST_IDS.CONVERSATION_1)])
            mockCommsApi.conversations.getConversation.mockRejectedValue(lookupError)

            await expect(
                listConversations.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                    mockCommsApi,
                ),
            ).rejects.toThrow(lookupError.message)
        })

        it('should report no conversations when search has no hits', async () => {
            mockSearchHits([])

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Nothing' },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversation).not.toHaveBeenCalled()
            expect(extractTextContent(result)).toContain('No conversations found.')
            expect(extractStructuredContent(result)).toEqual({
                type: 'list_conversations',
                workspaceId: TEST_IDS.WORKSPACE_1,
                conversations: [],
                totalConversations: 0,
            })
        })

        it('should not call search when searchText is absent', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation(),
            ])

            await listConversations.execute({ workspaceId: TEST_IDS.WORKSPACE_1 }, mockCommsApi)

            expect(mockCommsApi.search.search).not.toHaveBeenCalled()
            expect(mockCommsApi.conversations.getConversation).not.toHaveBeenCalled()
            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                archived: false,
                limit: 21,
            })
        })

        it('should list conversations when searchText is empty', async () => {
            mockCommsApi.conversations.getConversations.mockResolvedValue([
                createMockConversation(),
            ])

            await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: '' },
                mockCommsApi,
            )

            expect(mockCommsApi.search.search).not.toHaveBeenCalled()
            expect(mockCommsApi.conversations.getConversations).toHaveBeenCalledTimes(1)
        })

        it('should skip a hit with no conversation id', async () => {
            const hitWithoutConversationId = {
                ...createConversationHit(TEST_IDS.CONVERSATION_1),
                conversationId: null,
            } as unknown as SearchResult
            mockSearchHits([hitWithoutConversationId])

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversation).not.toHaveBeenCalled()
            expect(extractStructuredContent(result).totalConversations).toBe(0)
        })

        it.each([
            ['limit', { limit: 5 }],
            ['cursor', { cursor: 'next-page' }],
        ])('should reject %s with searchText', async (_name, paging) => {
            await expect(
                listConversations.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts', ...paging },
                    mockCommsApi,
                ),
            ).rejects.toThrow(
                '`limit` and `cursor` do not apply with `searchText`: it returns every match in one call.',
            )
            expect(mockCommsApi.search.search).not.toHaveBeenCalled()
        })

        it('should walk every page of hits and return them all in one result', async () => {
            mockSearchPages([
                [createConversationHit(TEST_IDS.CONVERSATION_1)],
                [createConversationHit(TEST_IDS.CONVERSATION_2)],
            ])
            mockCommsApi.conversations.getConversation.mockImplementation(async (id) =>
                createMockConversation({ id }),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(mockCommsApi.search.search).toHaveBeenCalledTimes(2)
            expect(mockCommsApi.search.search).toHaveBeenLastCalledWith({
                type: 'conversations',
                query: 'Outcasts',
                workspaceId: TEST_IDS.WORKSPACE_1,
                limit: 100,
                cursor: 'page-2',
            })
            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversations.map((c) => c.id)).toEqual([
                TEST_IDS.CONVERSATION_1,
                TEST_IDS.CONVERSATION_2,
            ])
            expect(structuredContent).not.toHaveProperty('hasMore')
            expect(structuredContent).not.toHaveProperty('cursor')
            expect(extractTextContent(result)).not.toContain('More results available')
        })

        it('should keep walking past a page whose hits are all archived', async () => {
            mockSearchPages([
                [createConversationHit(TEST_IDS.CONVERSATION_1)],
                [createConversationHit(TEST_IDS.CONVERSATION_2)],
            ])
            mockCommsApi.conversations.getConversation.mockImplementation(async (id) =>
                createMockConversation({ id, archived: id === TEST_IDS.CONVERSATION_1 }),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(extractStructuredContent(result).conversations).toEqual([
                expect.objectContaining({ id: TEST_IDS.CONVERSATION_2, archived: false }),
            ])
        })

        it('should load a conversation once when hits on different pages share it', async () => {
            mockSearchPages([
                [createConversationHit(TEST_IDS.CONVERSATION_1)],
                [createConversationHit(TEST_IDS.CONVERSATION_1)],
            ])
            mockCommsApi.conversations.getConversation.mockResolvedValue(
                createMockConversation({ id: TEST_IDS.CONVERSATION_1 }),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(mockCommsApi.search.search).toHaveBeenCalledTimes(2)
            expect(mockCommsApi.conversations.getConversation).toHaveBeenCalledTimes(1)
            expect(extractStructuredContent(result).totalConversations).toBe(1)
        })

        it('should throw rather than return a partial result when the search matches too much', async () => {
            let page = 0
            mockCommsApi.search.search.mockImplementation(async () => {
                const offset = page++ * 100
                return {
                    items: Array.from({ length: 100 }, (_, index) =>
                        createConversationHit(`conv-${offset + index}`),
                    ),
                    hasMore: true,
                    nextCursorMark: `page-${page + 1}`,
                    isPlanRestricted: false,
                }
            })

            await expect(
                listConversations.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                    mockCommsApi,
                ),
            ).rejects.toThrow(
                '`searchText` "Outcasts" matched more than 1000 results, too many to return. Use more specific words.',
            )
            expect(mockCommsApi.search.search).toHaveBeenCalledTimes(11)
            expect(mockCommsApi.conversations.getConversation).not.toHaveBeenCalled()
        })

        it('should return every match when the search has exactly as many hits as it reads', async () => {
            const fullPages = Array.from({ length: 10 }, (_, page) =>
                Array.from({ length: 100 }, (_, index) =>
                    createConversationHit(`conv-${page * 100 + index}`),
                ),
            )
            // A full last page still says more may follow; the next one is empty.
            mockSearchPages([...fullPages, []])
            mockCommsApi.conversations.getConversation.mockImplementation(async (id) =>
                createMockConversation({ id }),
            )

            const result = await listConversations.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                mockCommsApi,
            )

            expect(mockCommsApi.search.search).toHaveBeenCalledTimes(11)
            expect(extractStructuredContent(result).totalConversations).toBe(1000)
        })

        it('should throw rather than stop when the search says more follow but sends no cursor', async () => {
            mockCommsApi.search.search.mockResolvedValueOnce({
                items: [createConversationHit(TEST_IDS.CONVERSATION_1)],
                hasMore: true,
                isPlanRestricted: false,
            })

            await expect(
                listConversations.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                    mockCommsApi,
                ),
            ).rejects.toThrow('The search said more results follow but sent no cursor for them.')
            expect(mockCommsApi.conversations.getConversation).not.toHaveBeenCalled()
        })

        it('should propagate search errors', async () => {
            mockCommsApi.search.search.mockRejectedValue(new Error(TEST_ERRORS.API_UNAUTHORIZED))

            await expect(
                listConversations.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, searchText: 'Outcasts' },
                    mockCommsApi,
                ),
            ).rejects.toThrow(TEST_ERRORS.API_UNAUTHORIZED)
        })
    })

    describe('error handling', () => {
        it('should propagate API errors', async () => {
            const apiError = new Error(TEST_ERRORS.API_UNAUTHORIZED)
            mockCommsApi.conversations.getConversations.mockRejectedValue(apiError)

            await expect(
                listConversations.execute({ workspaceId: TEST_IDS.WORKSPACE_1 }, mockCommsApi),
            ).rejects.toThrow(TEST_ERRORS.API_UNAUTHORIZED)
        })
    })
})
