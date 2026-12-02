import type { CommsApi } from '@todoist/comms-sdk'
import { vi } from 'vitest'
import {
    createMockComment,
    createMockThread,
    createMockUser,
    extractTextContent,
    TEST_IDS,
    usersByIds,
} from '../utils/test-helpers.js'
import { ToolNames } from '../utils/tool-names.js'
import { loadThread } from './load-thread.js'

// Mock the Comms API
const mockCommsApi = vi.mocked(
    {
        threads: {
            getThread: vi.fn(),
        },
        comments: {
            getComments: vi.fn(),
            getPinnedComments: vi.fn(),
        },
        channels: {
            getChannel: vi.fn(),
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

const { LOAD_THREAD } = ToolNames

const makeChannel = () => ({
    id: TEST_IDS.CHANNEL_1,
    name: 'Test Channel',
    workspaceId: TEST_IDS.WORKSPACE_1,
    created: new Date(),
    archived: false,
    public: true,
    color: 0,
    creator: TEST_IDS.USER_1,
    version: 1,
})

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

describe(`${LOAD_THREAD} tool`, () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    describe('loading threads successfully', () => {
        it('should load only the pinned comments with pinnedOnly', async () => {
            mockCommsApi.threads.getThread.mockResolvedValue(createMockThread())
            mockCommsApi.comments.getPinnedComments.mockResolvedValue([
                createMockComment({ id: TEST_IDS.COMMENT_2, creator: TEST_IDS.USER_1 }),
            ])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                {
                    threadId: TEST_IDS.THREAD_1,
                    limit: 50,
                    includeParticipants: false,
                    pinnedOnly: true,
                },
                mockCommsApi,
            )

            expect(mockCommsApi.comments.getPinnedComments).toHaveBeenCalledWith(TEST_IDS.THREAD_1)
            expect(mockCommsApi.comments.getComments).not.toHaveBeenCalled()
            expect(extractTextContent(result)).toContain('## Pinned comments (1)')
        })

        it('should mark which comments are pinned, and by whom', async () => {
            mockCommsApi.threads.getThread.mockResolvedValue(createMockThread())
            mockCommsApi.comments.getComments.mockResolvedValue([
                createMockComment({
                    id: TEST_IDS.COMMENT_1,
                    pinnedDate: new Date('2026-11-27T09:00:00Z'),
                    pinnedBy: TEST_IDS.USER_2,
                }),
                createMockComment({ id: TEST_IDS.COMMENT_2 }),
            ])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_2, 'Test User 2')]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: false },
                mockCommsApi,
            )

            const text = extractTextContent(result)
            expect(text).toContain(
                `**Pinned:** 2026-11-27T09:00:00.000Z by Test User 2 (${TEST_IDS.USER_2})`,
            )
            expect(text.match(/\*\*Pinned:\*\*/g)).toHaveLength(1)
            expect(result.structuredContent.comments).toEqual([
                expect.objectContaining({
                    id: TEST_IDS.COMMENT_1,
                    pinnedDate: '2026-11-27T09:00:00.000Z',
                    pinnedBy: TEST_IDS.USER_2,
                }),
                expect.not.objectContaining({ pinnedDate: expect.anything() }),
            ])
        })

        it('should load thread with comments and participants', async () => {
            const mockThread = createMockThread({
                participants: [TEST_IDS.USER_1, TEST_IDS.USER_2],
            })
            const mockComments = [
                createMockComment({ id: TEST_IDS.COMMENT_1, creator: TEST_IDS.USER_1 }),
                createMockComment({ id: TEST_IDS.COMMENT_2, creator: TEST_IDS.USER_2 }),
            ]

            mockCommsApi.threads.getThread.mockResolvedValue(mockThread)
            mockCommsApi.comments.getComments.mockResolvedValue(mockComments)
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([
                    makeUser(TEST_IDS.USER_1, 'Test User 1'),
                    makeUser(TEST_IDS.USER_2, 'Test User 2'),
                ]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            expect(mockCommsApi.threads.getThread).toHaveBeenCalledWith(TEST_IDS.THREAD_1)
            expect(mockCommsApi.comments.getComments).toHaveBeenCalledWith({
                threadId: TEST_IDS.THREAD_1,
                newerThan: undefined,
                olderThan: undefined,
                limit: 50,
            })

            expect(extractTextContent(result)).toMatchSnapshot()

            const { structuredContent } = result
            expect(structuredContent).toEqual(
                expect.objectContaining({
                    type: 'thread_data',
                    totalComments: mockThread.commentCount,
                }),
            )
            expect(structuredContent?.thread.id).toBe(TEST_IDS.THREAD_1)
            expect(structuredContent?.thread.title).toBe('Test Thread')
            expect(structuredContent?.thread.channelId).toBe(mockThread.channelId)
            expect(structuredContent?.thread.channelName).toBe('Test Channel')
            expect(structuredContent?.thread.workspaceId).toBe(mockThread.workspaceId)
            expect(structuredContent?.thread.creatorName).toBe('Test User 1')
            expect(structuredContent?.thread.posted).toBe('2024-01-01T00:00:00.000Z')
            expect(structuredContent?.comments).toHaveLength(2)
            const { comments } = structuredContent || {}
            if (comments?.[0]) {
                expect(comments[0].id).toBe(TEST_IDS.COMMENT_1)
                expect(comments[0].creatorName).toBe('Test User 1')
                expect(comments[0].posted).toBe('2024-01-01T00:00:00.000Z')
            }
            expect(structuredContent?.thread.participants).toEqual([
                TEST_IDS.USER_1,
                TEST_IDS.USER_2,
            ])
            expect(structuredContent?.thread.participantNames).toEqual([
                'Test User 1',
                'Test User 2',
            ])
        })

        it('should fall back to a placeholder when a user cannot be resolved', async () => {
            const mockThread = createMockThread({
                participants: [TEST_IDS.USER_1, TEST_IDS.USER_2],
                creator: TEST_IDS.USER_1,
            })
            const mockComments = [
                createMockComment({ id: TEST_IDS.COMMENT_1, creator: TEST_IDS.USER_2 }),
            ]

            mockCommsApi.threads.getThread.mockResolvedValue(mockThread)
            mockCommsApi.comments.getComments.mockResolvedValue(mockComments)
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            // The second user has left the workspace and can no longer be read.
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toContain(`**Creator:** Test User 1 (${TEST_IDS.USER_1})`)
            expect(textContent).toContain(`**Creator:** Unknown user (${TEST_IDS.USER_2})`)
            expect(textContent).toContain(`Unknown user (${TEST_IDS.USER_2})`)

            // Only names that actually resolved are reported as participants.
            const { structuredContent } = result
            expect(structuredContent?.thread.participantNames).toEqual(['Test User 1'])
        })

        it('should load thread without participants when includeParticipants is false', async () => {
            const mockThread = createMockThread({
                participants: [TEST_IDS.USER_1, TEST_IDS.USER_2],
            })
            mockCommsApi.threads.getThread.mockResolvedValue(mockThread)
            mockCommsApi.comments.getComments.mockResolvedValue([])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                {
                    threadId: TEST_IDS.THREAD_1,
                    limit: 50,
                    includeParticipants: false,
                },
                mockCommsApi,
            )

            const textContent = extractTextContent(result)
            expect(textContent).toMatchSnapshot()
            expect(textContent).not.toContain('## Participants')
        })

        it('should filter comments by date', async () => {
            const mockThread = createMockThread()
            mockCommsApi.threads.getThread.mockResolvedValue(mockThread)
            mockCommsApi.comments.getComments.mockResolvedValue([])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                {
                    threadId: TEST_IDS.THREAD_1,
                    newerThanDate: '2024-01-01',
                    limit: 50,
                    includeParticipants: true,
                },
                mockCommsApi,
            )

            expect(mockCommsApi.comments.getComments).toHaveBeenCalledWith(
                expect.objectContaining({
                    newerThan: expect.any(Date),
                }),
            )

            expect(extractTextContent(result)).toMatchSnapshot()
        })

        it('should handle thread with no comments', async () => {
            const mockThread = createMockThread()
            mockCommsApi.threads.getThread.mockResolvedValue(mockThread)
            mockCommsApi.comments.getComments.mockResolvedValue([])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            expect(extractTextContent(result)).toMatchSnapshot()
        })
    })

    describe('thread state', () => {
        it.each([
            { closed: true, isClosed: true, line: '**Closed:** Yes' },
            { closed: false, isClosed: false, line: '**Closed:** No' },
            { closed: null, isClosed: false, line: '**Closed:** No' },
        ])('reports closed: $closed as isClosed: $isClosed', async ({ closed, isClosed, line }) => {
            mockCommsApi.threads.getThread.mockResolvedValue(createMockThread({ closed }))
            mockCommsApi.comments.getComments.mockResolvedValue([])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            expect(result.structuredContent?.thread.isClosed).toBe(isClosed)
            expect(extractTextContent(result)).toContain(line)
        })
    })

    describe('attachments', () => {
        const sampleAttachment = {
            attachmentId: 'abc-123',
            fileName: 'ssh-public-key.md',
            fileSize: 580,
            title: 'ssh-public-key.md',
            underlyingType: 'application/octet-stream',
            uploadState: 'uploaded',
            url: 'https://comms.todoist.com/files/abc/as/22222/ssh-public-key.md',
            urlType: 'file',
        }

        it('surfaces comment attachments in structured + text output', async () => {
            const mockThread = createMockThread()
            const mockComment = createMockComment({
                id: TEST_IDS.COMMENT_1,
                creator: TEST_IDS.USER_1,
                attachments: [sampleAttachment],
            })

            mockCommsApi.threads.getThread.mockResolvedValue(mockThread)
            mockCommsApi.comments.getComments.mockResolvedValue([mockComment])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            const { structuredContent } = result
            expect(structuredContent?.comments[0]?.attachments).toHaveLength(1)
            expect(structuredContent?.comments[0]?.attachments?.[0]).toMatchObject({
                fileName: 'ssh-public-key.md',
                url: sampleAttachment.url,
            })

            const text = extractTextContent(result)
            expect(text).toContain('**Attachments (1):**')
            expect(text).toContain('ssh-public-key.md')
            expect(text).toContain(sampleAttachment.url)
        })

        it('surfaces thread-body attachments', async () => {
            const mockThread = createMockThread({ attachments: [sampleAttachment] })
            mockCommsApi.threads.getThread.mockResolvedValue(mockThread)
            mockCommsApi.comments.getComments.mockResolvedValue([])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            const { structuredContent } = result
            expect(structuredContent?.thread.attachments).toHaveLength(1)
            expect(extractTextContent(result)).toContain('**Attachments (1):**')
        })

        it('omits attachments field when there are none', async () => {
            const mockThread = createMockThread()
            const mockComment = createMockComment({ attachments: [] })
            mockCommsApi.threads.getThread.mockResolvedValue(mockThread)
            mockCommsApi.comments.getComments.mockResolvedValue([mockComment])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            const { structuredContent } = result
            expect(structuredContent?.thread.attachments).toBeUndefined()
            expect(structuredContent?.comments[0]?.attachments).toBeUndefined()
            expect(extractTextContent(result)).not.toContain('**Attachments')
        })
    })

    describe('reactions', () => {
        it('lists reactions on the thread and on each comment, marking the session user', async () => {
            mockCommsApi.threads.getThread.mockResolvedValue(
                createMockThread({
                    participants: [TEST_IDS.USER_1],
                    reactions: { '👍': [TEST_IDS.USER_2] },
                }),
            )
            mockCommsApi.comments.getComments.mockResolvedValue([
                createMockComment({
                    content: 'Vote: 1️⃣ Thursday, 2️⃣ Friday',
                    creator: TEST_IDS.USER_1,
                    reactions: { '1️⃣': [TEST_IDS.USER_1, TEST_IDS.USER_3] },
                }),
            ])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([
                    makeUser(TEST_IDS.USER_1, 'Test User 1'),
                    makeUser(TEST_IDS.USER_2, 'Test User 2'),
                    makeUser(TEST_IDS.USER_3, 'Test User 3'),
                ]),
            )
            mockCommsApi.users.getSessionUser.mockResolvedValue(
                createMockUser({ id: TEST_IDS.USER_3 }),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            // Reactors who neither posted nor follow the thread are looked up too.
            expect(mockCommsApi.workspaceUsers.getUsersByIds).toHaveBeenCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2, TEST_IDS.USER_3],
            })
            const { structuredContent } = result
            expect(structuredContent.thread.reactions).toEqual([
                {
                    emoji: '👍',
                    count: 1,
                    users: [{ id: TEST_IDS.USER_2, name: 'Test User 2' }],
                    reactedByMe: false,
                },
            ])
            expect(structuredContent.comments[0]?.reactions).toEqual([
                {
                    emoji: '1️⃣',
                    count: 2,
                    users: [
                        { id: TEST_IDS.USER_1, name: 'Test User 1' },
                        { id: TEST_IDS.USER_3, name: 'Test User 3' },
                    ],
                    reactedByMe: true,
                },
            ])
            expect(extractTextContent(result)).toMatchSnapshot()
        })

        it('reports no reactions as empty lists, without looking up the session user', async () => {
            mockCommsApi.threads.getThread.mockResolvedValue(createMockThread({ reactions: null }))
            mockCommsApi.comments.getComments.mockResolvedValue([
                createMockComment({ reactions: {} }),
            ])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([makeUser(TEST_IDS.USER_1, 'Test User 1')]),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                mockCommsApi,
            )

            expect(result.structuredContent.thread.reactions).toEqual([])
            expect(result.structuredContent.comments[0]?.reactions).toEqual([])
            expect(extractTextContent(result)).not.toContain('**Reactions:**')
            expect(mockCommsApi.users.getSessionUser).not.toHaveBeenCalled()
        })

        it('leaves out an emoji nobody is left on', async () => {
            mockCommsApi.threads.getThread.mockResolvedValue(createMockThread())
            mockCommsApi.comments.getComments.mockResolvedValue([
                createMockComment({
                    reactions: {
                        '👍': [TEST_IDS.USER_1],
                        '🎉': [],
                        '👀': [TEST_IDS.USER_2],
                    },
                }),
            ])
            mockCommsApi.channels.getChannel.mockResolvedValue(makeChannel())
            mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
                usersByIds([
                    makeUser(TEST_IDS.USER_1, 'Test User 1'),
                    makeUser(TEST_IDS.USER_2, 'Test User 2'),
                ]),
            )
            mockCommsApi.users.getSessionUser.mockResolvedValue(
                createMockUser({ id: TEST_IDS.USER_1 }),
            )

            const result = await loadThread.execute(
                { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: false },
                mockCommsApi,
            )

            expect(result.structuredContent.comments[0]?.reactions).toEqual([
                {
                    emoji: '👍',
                    count: 1,
                    users: [{ id: TEST_IDS.USER_1, name: 'Test User 1' }],
                    reactedByMe: true,
                },
                {
                    emoji: '👀',
                    count: 1,
                    users: [{ id: TEST_IDS.USER_2, name: 'Test User 2' }],
                    reactedByMe: false,
                },
            ])
        })
    })

    describe('error handling', () => {
        it('should propagate thread not found error', async () => {
            const apiError = new Error('Thread not found')
            mockCommsApi.threads.getThread.mockRejectedValue(apiError)

            await expect(
                loadThread.execute(
                    { threadId: TEST_IDS.THREAD_1, limit: 50, includeParticipants: true },
                    mockCommsApi,
                ),
            ).rejects.toThrow('Thread not found')
        })
    })
})
