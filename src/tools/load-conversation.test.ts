import type { CommsApi } from '@todoist/comms-sdk'
import { vi } from 'vitest'
import {
    createMockConversation,
    createMockConversationMessage,
    createMockUser,
    extractTextContent,
    TEST_IDS,
    usersByIds,
} from '../utils/test-helpers.js'
import { ToolNames } from '../utils/tool-names.js'
import { loadConversation } from './load-conversation.js'

// Mock the Comms API
const mockCommsApi = vi.mocked(
    {
        conversations: {
            getConversation: vi.fn(),
        },
        conversationMessages: {
            getMessages: vi.fn(),
            getPinnedMessages: vi.fn(),
        },
        workspaceUsers: {
            getUsersByIds: vi.fn(),
        },
        users: {
            getSessionUser: vi.fn(),
        },
    } as unknown as CommsApi,
    true,
)

const { LOAD_CONVERSATION } = ToolNames

const makeUser = (id: number, name: string) => ({
    id,
    fullName: name,
    shortName: name.split(' ')[0] ?? name,
    email: `${name.toLowerCase().replace(/\s/g, '')}@test.com`,
    userType: 'USER' as const,
    removed: false,
    timezone: 'UTC',
    version: 1,
})

describe(`${LOAD_CONVERSATION} tool`, () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    describe('loading conversations successfully', () => {
        it('should load only the pinned messages with pinnedOnly', async () => {
            mockCommsApi.conversations.getConversation.mockResolvedValue(createMockConversation())
            mockCommsApi.conversationMessages.getPinnedMessages.mockResolvedValue([
                createMockConversationMessage({ id: TEST_IDS.MESSAGE_2 }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(usersByIds([]))

            const result = await loadConversation.execute(
                {
                    conversationId: TEST_IDS.CONVERSATION_1,
                    limit: 50,
                    includeParticipants: false,
                    pinnedOnly: true,
                },
                mockCommsApi,
            )

            expect(mockCommsApi.conversationMessages.getPinnedMessages).toHaveBeenCalledWith(
                TEST_IDS.CONVERSATION_1,
            )
            expect(mockCommsApi.conversationMessages.getMessages).not.toHaveBeenCalled()
            expect(extractTextContent(result)).toContain('## Pinned messages (1)')
        })

        it('should mark which messages are pinned, and by whom, even if they left', async () => {
            mockCommsApi.conversations.getConversation.mockResolvedValue(
                createMockConversation({ userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2] }),
            )
            mockCommsApi.conversationMessages.getMessages.mockResolvedValue([
                createMockConversationMessage({
                    id: TEST_IDS.MESSAGE_1,
                    pinnedDate: new Date('2026-11-27T09:00:00Z'),
                    pinnedBy: TEST_IDS.USER_3,
                }),
                createMockConversationMessage({ id: TEST_IDS.MESSAGE_2 }),
            ])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([{ id: TEST_IDS.USER_3, fullName: 'Former Member' }]),
            )

            const result = await loadConversation.execute(
                { conversationId: TEST_IDS.CONVERSATION_1, limit: 50, includeParticipants: false },
                mockCommsApi,
            )

            const text = extractTextContent(result)
            expect(text).toContain('**Pinned:** 2026-11-27T09:00:00.000Z by Former Member')
            expect(text.match(/\*\*Pinned:\*\*/g)).toHaveLength(1)
            expect(result.structuredContent.messages).toEqual([
                expect.objectContaining({
                    id: TEST_IDS.MESSAGE_1,
                    pinnedDate: '2026-11-27T09:00:00.000Z',
                    pinnedBy: TEST_IDS.USER_3,
                }),
                expect.not.objectContaining({ pinnedDate: expect.anything() }),
            ])
        })

        it('should load conversation with messages and participants', async () => {
            const mockConversation = createMockConversation({
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
            })
            const mockMessages = [
                createMockConversationMessage({ id: TEST_IDS.MESSAGE_1 }),
                createMockConversationMessage({ id: TEST_IDS.MESSAGE_2 }),
            ]

            mockCommsApi.conversations.getConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.getMessages.mockResolvedValue(mockMessages)
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([
                    makeUser(TEST_IDS.USER_1, 'Test User 1'),
                    makeUser(TEST_IDS.USER_2, 'Test User 2'),
                ]),
            )

            const result = await loadConversation.execute(
                { conversationId: TEST_IDS.CONVERSATION_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getConversation).toHaveBeenCalledWith(
                TEST_IDS.CONVERSATION_1,
            )
            expect(mockCommsApi.conversationMessages.getMessages).toHaveBeenCalledWith({
                conversationId: TEST_IDS.CONVERSATION_1,
                newerThan: undefined,
                olderThan: undefined,
                limit: 50,
            })
            expect(mockCommsApi.workspaceUsers.getUsersByIds).toHaveBeenCalledWith({
                workspaceId: mockConversation.workspaceId,
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
            })

            expect(extractTextContent(result)).toMatchSnapshot()

            const { structuredContent } = result
            expect(structuredContent).toEqual(
                expect.objectContaining({
                    type: 'conversation_data',
                    totalMessages: mockConversation.messageCount,
                }),
            )
            expect(structuredContent?.conversation.id).toBe(TEST_IDS.CONVERSATION_1)
            expect(structuredContent?.conversation.workspaceId).toBe(mockConversation.workspaceId)
            expect(structuredContent?.conversation.lastActive).toBe('2024-01-01T00:00:00.000Z')
            expect(structuredContent?.conversation.userIds).toEqual([
                TEST_IDS.USER_1,
                TEST_IDS.USER_2,
            ])
            expect(structuredContent?.messages).toHaveLength(2)
            const { messages } = structuredContent || {}
            if (messages?.[0]) {
                expect(messages[0].id).toBe(TEST_IDS.MESSAGE_1)
                expect(messages[0].posted).toBe('2024-01-01T00:00:00.000Z')
                expect(messages[0].creatorName).toBe('Test User 1')
            }
        })

        it('should load conversation without participants when includeParticipants is false', async () => {
            const mockConversation = createMockConversation({
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
            })
            mockCommsApi.conversations.getConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.getMessages.mockResolvedValue([])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadConversation.execute(
                {
                    conversationId: TEST_IDS.CONVERSATION_1,
                    limit: 50,
                    includeParticipants: false,
                },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toMatchSnapshot()
            expect(textContent).not.toContain('## Participants')
        })

        it('should filter messages by date range', async () => {
            const mockConversation = createMockConversation()
            mockCommsApi.conversations.getConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.getMessages.mockResolvedValue([])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadConversation.execute(
                {
                    conversationId: TEST_IDS.CONVERSATION_1,
                    newerThanDate: '2024-01-01',
                    olderThanDate: '2024-01-31',
                    limit: 50,
                    includeParticipants: true,
                },
                mockCommsApi,
            )

            expect(mockCommsApi.conversationMessages.getMessages).toHaveBeenCalledWith(
                expect.objectContaining({
                    newerThan: expect.any(Date),
                    olderThan: expect.any(Date),
                }),
            )

            expect(extractTextContent(result)).toMatchSnapshot()
        })

        it('should handle conversation with no messages', async () => {
            const mockConversation = createMockConversation()
            mockCommsApi.conversations.getConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.getMessages.mockResolvedValue([])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadConversation.execute(
                { conversationId: TEST_IDS.CONVERSATION_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            expect(extractTextContent(result)).toMatchSnapshot()
        })
    })

    describe('attachments', () => {
        it('surfaces message attachments in structured + text output', async () => {
            const mockConversation = createMockConversation({
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
            })
            const sampleAttachment = {
                attachmentId: 'abc-123',
                fileName: 'report.pdf',
                fileSize: 4096,
                title: 'report.pdf',
                underlyingType: 'application/pdf',
                uploadState: 'uploaded',
                url: 'https://comms.todoist.com/files/abc/as/22222/report.pdf',
                urlType: 'file',
            }
            const mockMessage = createMockConversationMessage({
                id: TEST_IDS.MESSAGE_1,
                attachments: [sampleAttachment],
            })

            mockCommsApi.conversations.getConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.getMessages.mockResolvedValue([mockMessage])
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadConversation.execute(
                {
                    conversationId: TEST_IDS.CONVERSATION_1,
                    limit: 50,
                    includeParticipants: true,
                },
                mockCommsApi,
            )

            const { structuredContent } = result
            expect(structuredContent?.messages[0]?.attachments).toHaveLength(1)
            expect(structuredContent?.messages[0]?.attachments?.[0]).toMatchObject({
                fileName: 'report.pdf',
                url: sampleAttachment.url,
            })

            const text = extractTextContent(result)
            expect(text).toContain('**Attachments (1):**')
            expect(text).toContain('report.pdf')
            expect(text).toContain(sampleAttachment.url)
        })
    })

    describe('reactions', () => {
        function loadWithMessages(messages: ReturnType<typeof createMockConversationMessage>[]) {
            mockCommsApi.conversations.getConversation.mockResolvedValue(
                createMockConversation({ userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2] }),
            )
            mockCommsApi.conversationMessages.getMessages.mockResolvedValue(messages)
            return loadConversation.execute(
                { conversationId: TEST_IDS.CONVERSATION_1, limit: 50, includeParticipants: false },
                mockCommsApi,
            )
        }

        it('lists who reacted with each emoji, and whether the session user did', async () => {
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([
                    makeUser(TEST_IDS.USER_1, 'Test User 1'),
                    makeUser(TEST_IDS.USER_2, 'Test User 2'),
                    makeUser(TEST_IDS.USER_3, 'Former Member'),
                ]),
            )
            mockCommsApi.users.getSessionUser.mockResolvedValue(
                createMockUser({ id: TEST_IDS.USER_1 }),
            )

            const result = await loadWithMessages([
                createMockConversationMessage({
                    reactions: {
                        '1️⃣': [TEST_IDS.USER_1, TEST_IDS.USER_2],
                        '2️⃣': [TEST_IDS.USER_3],
                    },
                }),
            ])

            // A reactor who has since left the conversation is looked up too.
            expect(mockCommsApi.workspaceUsers.getUsersByIds).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2, TEST_IDS.USER_3],
            })
            expect(result.structuredContent.messages[0]?.reactions).toEqual([
                {
                    emoji: '1️⃣',
                    count: 2,
                    users: [
                        { id: TEST_IDS.USER_1, name: 'Test User 1' },
                        { id: TEST_IDS.USER_2, name: 'Test User 2' },
                    ],
                    reactedByMe: true,
                },
                {
                    emoji: '2️⃣',
                    count: 1,
                    users: [{ id: TEST_IDS.USER_3, name: 'Former Member' }],
                    reactedByMe: false,
                },
            ])
            expect(extractTextContent(result)).toContain(
                '**Reactions:** 1️⃣ 2 (Test User 1 (you), Test User 2); 2️⃣ 1 (Former Member)',
            )
        })

        it('reports no reactions as an empty list, without looking up the session user', async () => {
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(usersByIds([]))

            const result = await loadWithMessages([
                createMockConversationMessage({ id: TEST_IDS.MESSAGE_1, reactions: {} }),
                createMockConversationMessage({ id: TEST_IDS.MESSAGE_2, reactions: null }),
            ])

            expect(result.structuredContent.messages.map((m) => m.reactions)).toEqual([[], []])
            expect(extractTextContent(result)).not.toContain('**Reactions:**')
            expect(mockCommsApi.users.getSessionUser).not.toHaveBeenCalled()
        })

        it('names a reactor who cannot be resolved as an unknown user', async () => {
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(usersByIds([]))
            mockCommsApi.users.getSessionUser.mockResolvedValue(
                createMockUser({ id: TEST_IDS.USER_1 }),
            )

            const result = await loadWithMessages([
                createMockConversationMessage({ reactions: { '👍': [TEST_IDS.USER_3] } }),
            ])

            expect(result.structuredContent.messages[0]?.reactions).toEqual([
                { emoji: '👍', count: 1, users: [{ id: TEST_IDS.USER_3 }], reactedByMe: false },
            ])
            expect(extractTextContent(result)).toContain('**Reactions:** 👍 1 (Unknown user)')
        })

        it('still lists reactions when the session user cannot be read', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )
            mockCommsApi.users.getSessionUser.mockRejectedValue(new Error('Service unavailable'))

            const result = await loadWithMessages([
                createMockConversationMessage({ reactions: { '👍': [TEST_IDS.USER_1] } }),
            ])

            expect(result.structuredContent.messages[0]?.reactions).toEqual([
                { emoji: '👍', count: 1, users: [{ id: TEST_IDS.USER_1, name: 'Test User 1' }] },
            ])
            expect(extractTextContent(result)).toContain('**Reactions:** 👍 1 (Test User 1)\n')
            expect(consoleError).toHaveBeenCalledWith(
                `${LOAD_CONVERSATION}: failed to resolve session user`,
                { error: { name: 'Error', message: 'Service unavailable' } },
            )
            consoleError.mockRestore()
        })
    })

    describe('error handling', () => {
        it('should propagate conversation not found error', async () => {
            const apiError = new Error('Conversation not found')
            mockCommsApi.conversations.getConversation.mockRejectedValue(apiError)

            await expect(
                loadConversation.execute(
                    {
                        conversationId: TEST_IDS.CONVERSATION_1,
                        limit: 50,
                        includeParticipants: true,
                    },
                    mockCommsApi,
                ),
            ).rejects.toThrow('Conversation not found')
        })
    })
})
