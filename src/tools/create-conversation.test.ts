import type { CommsApi } from '@todoist/comms-sdk'
import { vi } from 'vitest'
import { z } from 'zod'
import {
    createMockConversation,
    createMockConversationMessage,
    extractStructuredContent,
    extractTextContent,
    TEST_IDS,
} from '../utils/test-helpers.js'
import { ToolNames } from '../utils/tool-names.js'
import { createConversation } from './create-conversation.js'

const mockCommsApi = vi.mocked(
    {
        conversations: {
            getOrCreateConversation: vi.fn(),
        },
        conversationMessages: {
            createMessage: vi.fn(),
        },
    } as unknown as CommsApi,
    true,
)

const { CREATE_CONVERSATION } = ToolNames

describe(`${CREATE_CONVERSATION} tool`, () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    describe('creating conversations', () => {
        it('should start a conversation and post the initial message', async () => {
            const mockConversation = createMockConversation({
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
            })
            const mockMessage = createMockConversationMessage({
                content: 'Hello there',
            })
            mockCommsApi.conversations.getOrCreateConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.createMessage.mockResolvedValue(mockMessage)

            const result = await createConversation.execute(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    recipients: [TEST_IDS.USER_2],
                    content: 'Hello there',
                },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getOrCreateConversation).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                userIds: [TEST_IDS.USER_2],
            })
            expect(mockCommsApi.conversationMessages.createMessage).toHaveBeenCalledWith({
                conversationId: mockConversation.id,
                content: 'Hello there',
            })

            expect(extractTextContent(result)).toMatchSnapshot()

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent).toEqual(
                expect.objectContaining({
                    type: 'create_conversation_result',
                    success: true,
                    conversationId: mockConversation.id,
                    messageId: mockMessage.id,
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    content: 'Hello there',
                    recipients: [TEST_IDS.USER_2],
                    participants: [TEST_IDS.USER_1, TEST_IDS.USER_2],
                    conversationUrl: expect.stringContaining('comms.todoist.com'),
                    messageUrl: expect.stringContaining('comms.todoist.com'),
                }),
            )
        })

        it('should start a group conversation with multiple recipients', async () => {
            const mockConversation = createMockConversation({
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2, TEST_IDS.USER_3],
            })
            const mockMessage = createMockConversationMessage({ content: 'Group hello' })
            mockCommsApi.conversations.getOrCreateConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.createMessage.mockResolvedValue(mockMessage)

            const result = await createConversation.execute(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    recipients: [TEST_IDS.USER_2, TEST_IDS.USER_3],
                    content: 'Group hello',
                },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getOrCreateConversation).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                userIds: [TEST_IDS.USER_2, TEST_IDS.USER_3],
            })

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.participants).toEqual([
                TEST_IDS.USER_1,
                TEST_IDS.USER_2,
                TEST_IDS.USER_3,
            ])
            expect(structuredContent.recipients).toEqual([TEST_IDS.USER_2, TEST_IDS.USER_3])
        })

        it('should accept no recipients, to message yourself', () => {
            const schema = z.object(createConversation.parameters)

            expect(
                schema.safeParse({
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    recipients: [],
                    content: 'Note to self',
                }).success,
            ).toBe(true)
        })

        it('should post to your own conversation when there are no recipients', async () => {
            const selfConversation = createMockConversation({ userIds: [TEST_IDS.USER_1] })
            mockCommsApi.conversations.getOrCreateConversation.mockResolvedValue(selfConversation)
            mockCommsApi.conversationMessages.createMessage.mockResolvedValue(
                createMockConversationMessage({ content: 'Note to self' }),
            )

            const result = await createConversation.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, recipients: [], content: 'Note to self' },
                mockCommsApi,
            )

            expect(mockCommsApi.conversations.getOrCreateConversation).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                userIds: [],
            })
            expect(mockCommsApi.conversationMessages.createMessage).toHaveBeenCalledWith({
                conversationId: selfConversation.id,
                content: 'Note to self',
            })
            expect(extractStructuredContent(result)).toEqual(
                expect.objectContaining({
                    recipients: [],
                    participants: [TEST_IDS.USER_1],
                }),
            )
        })

        it('should fall back to a generated URL when the SDK omits one', async () => {
            const mockConversation = createMockConversation({ url: undefined })
            const mockMessage = createMockConversationMessage({ url: undefined })
            mockCommsApi.conversations.getOrCreateConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.createMessage.mockResolvedValue(mockMessage)

            const result = await createConversation.execute(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    recipients: [TEST_IDS.USER_2],
                    content: 'No URLs from SDK',
                },
                mockCommsApi,
            )

            const structuredContent = extractStructuredContent(result)
            expect(structuredContent.conversationUrl).toContain('comms.todoist.com')
            expect(structuredContent.messageUrl).toContain('comms.todoist.com')
        })
    })

    describe('error handling', () => {
        it('should propagate errors from getOrCreateConversation', async () => {
            mockCommsApi.conversations.getOrCreateConversation.mockRejectedValue(
                new Error('Workspace not found'),
            )

            await expect(
                createConversation.execute(
                    {
                        workspaceId: TEST_IDS.WORKSPACE_1,
                        recipients: [TEST_IDS.USER_2],
                        content: 'Test content',
                    },
                    mockCommsApi,
                ),
            ).rejects.toThrow('Workspace not found')

            expect(mockCommsApi.conversationMessages.createMessage).not.toHaveBeenCalled()
        })

        it('should propagate errors from createMessage', async () => {
            const mockConversation = createMockConversation()
            mockCommsApi.conversations.getOrCreateConversation.mockResolvedValue(mockConversation)
            mockCommsApi.conversationMessages.createMessage.mockRejectedValue(
                new Error('Message rejected'),
            )

            await expect(
                createConversation.execute(
                    {
                        workspaceId: TEST_IDS.WORKSPACE_1,
                        recipients: [TEST_IDS.USER_2],
                        content: 'Test content',
                    },
                    mockCommsApi,
                ),
            ).rejects.toThrow('Message rejected')
        })
    })
})
