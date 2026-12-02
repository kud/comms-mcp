import type { CommsApi, GetThreadsArgs, Thread } from '@todoist/comms-sdk'
import { vi } from 'vitest'
import {
    createMockChannel,
    createMockThread,
    extractStructuredContent,
    extractTextContent,
    TEST_IDS,
    usersByIds,
} from '../utils/test-helpers.js'
import { ToolNames } from '../utils/tool-names.js'
import { listThreads } from './list-threads.js'

const mockCommsApi = vi.mocked(
    {
        threads: {
            getThreads: vi.fn(),
        },
        channels: {
            getChannel: vi.fn(),
        },
        workspaceUsers: {
            getUsersByIds: vi.fn(),
        },
    } as unknown as CommsApi,
    true,
)

const { LIST_THREADS } = ToolNames

const CHANNEL_2 = 'channel-id-2'

function toSecond(date: Date): number {
    return Math.floor(date.getTime() / 1000)
}

/**
 * Serves `threads` the way the API does: most recently active first (ID breaks
 * ties), date bounds compared to the second and inclusive, then the limit.
 */
function serveThreads(threads: Thread[]) {
    mockCommsApi.threads.getThreads.mockImplementation(
        async ({ olderThan, newerThan, limit }: GetThreadsArgs) =>
            [...threads]
                .sort(
                    (a, b) =>
                        b.lastUpdated.getTime() - a.lastUpdated.getTime() ||
                        a.id.localeCompare(b.id),
                )
                .filter((t) => !olderThan || toSecond(t.lastUpdated) <= toSecond(olderThan))
                .filter((t) => !newerThan || toSecond(t.lastUpdated) >= toSecond(newerThan))
                .slice(0, limit ?? 20),
    )
}

// A cursor that never moves past a second would page forever, so a few times
// more pages than any test needs fails instead.
const MAX_TEST_PAGES = 20

async function pageThroughAll(limit: number): Promise<{ ids: string[]; pages: number }> {
    const ids: string[] = []
    let cursor: string | undefined
    let pages = 0
    for (;;) {
        if (pages === MAX_TEST_PAGES) {
            throw new Error(`Still paging after ${MAX_TEST_PAGES} pages: ${ids.join(', ')}`)
        }
        const result = await listThreads.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1, limit, ...(cursor ? { cursor } : {}) },
            mockCommsApi,
        )
        pages++
        const structured = extractStructuredContent(result) as {
            threads: Array<{ id: string }>
            hasMore: boolean
            cursor?: string
        }
        ids.push(...structured.threads.map((thread) => thread.id))
        if (!structured.hasMore) {
            return { ids, pages }
        }
        cursor = structured.cursor
    }
}

function threadAt(id: string, lastUpdated: string): Thread {
    return createMockThread({ id, title: id, lastUpdated: new Date(lastUpdated) })
}

describe(`${LIST_THREADS} tool`, () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mockCommsApi.channels.getChannel.mockImplementation(async (id: string) =>
            createMockChannel({ id, name: id === CHANNEL_2 ? 'Design' : 'General' }),
        )
        mockCommsApi.workspaceUsers.getUsersByIds.mockImplementation(
            usersByIds([
                { id: TEST_IDS.USER_1, fullName: 'Alice Johnson' },
                { id: TEST_IDS.USER_2, fullName: 'Bob Smith' },
            ]),
        )
    })

    it("lists a channel's threads with what a summary needs", async () => {
        mockCommsApi.threads.getThreads.mockResolvedValue([
            createMockThread({
                id: TEST_IDS.THREAD_1,
                title: 'Q3 launch date',
                creator: TEST_IDS.USER_2,
                posted: new Date('2026-11-20T09:00:00Z'),
                lastUpdated: new Date('2026-11-25T16:30:00Z'),
                commentCount: 12,
                closed: true,
                snippet: 'Agreed: 14 October',
            }),
        ])

        const result = await listThreads.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1, channelId: TEST_IDS.CHANNEL_1 },
            mockCommsApi,
        )

        expect(mockCommsApi.threads.getThreads).toHaveBeenCalledWith({
            workspaceId: TEST_IDS.WORKSPACE_1,
            channelId: TEST_IDS.CHANNEL_1,
            limit: 21,
        })
        expect(extractStructuredContent(result)).toEqual({
            type: 'list_threads',
            workspaceId: TEST_IDS.WORKSPACE_1,
            channelId: TEST_IDS.CHANNEL_1,
            threads: [
                {
                    id: TEST_IDS.THREAD_1,
                    title: 'Q3 launch date',
                    channelId: TEST_IDS.CHANNEL_1,
                    channelName: 'General',
                    creator: TEST_IDS.USER_2,
                    creatorName: 'Bob Smith',
                    posted: '2026-11-20T09:00:00.000Z',
                    lastUpdated: '2026-11-25T16:30:00.000Z',
                    commentCount: 12,
                    closed: true,
                    snippet: 'Agreed: 14 October',
                    threadUrl: `https://comms.todoist.com/${TEST_IDS.WORKSPACE_1}/ch/${TEST_IDS.CHANNEL_1}/t/${TEST_IDS.THREAD_1}/`,
                },
            ],
            totalThreads: 1,
            hasMore: false,
        })
        const text = extractTextContent(result)
        expect(text).toContain('Found 1 thread in channel General, most recently active first:')
        expect(text).toContain('**Closed:** Yes')
        expect(text).toContain('**Latest:** Agreed: 14 October')
        expect(text).not.toContain('Next Steps')
    })

    it('lists threads across the workspace, naming each channel', async () => {
        mockCommsApi.threads.getThreads.mockResolvedValue([
            createMockThread({ id: TEST_IDS.THREAD_1, channelId: TEST_IDS.CHANNEL_1 }),
            createMockThread({ id: TEST_IDS.THREAD_2, channelId: CHANNEL_2 }),
            createMockThread({ id: TEST_IDS.THREAD_3, channelId: CHANNEL_2 }),
        ])

        const result = await listThreads.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1 },
            mockCommsApi,
        )

        expect(mockCommsApi.threads.getThreads).toHaveBeenCalledWith({
            workspaceId: TEST_IDS.WORKSPACE_1,
            limit: 21,
        })
        // One lookup per channel, not per thread.
        expect(mockCommsApi.channels.getChannel).toHaveBeenCalledTimes(2)
        const structured = extractStructuredContent(result) as {
            threads: Array<{ id: string; channelName?: string }>
        }
        expect(structured.threads.map((t) => [t.id, t.channelName])).toEqual([
            [TEST_IDS.THREAD_1, 'General'],
            [TEST_IDS.THREAD_2, 'Design'],
            [TEST_IDS.THREAD_3, 'Design'],
        ])
        expect(extractTextContent(result)).toContain(`in workspace ${TEST_IDS.WORKSPACE_1}`)
    })

    it("uses the API's creator name, and looks up only the creators it lacks", async () => {
        mockCommsApi.threads.getThreads.mockResolvedValue([
            createMockThread({
                id: TEST_IDS.THREAD_1,
                creator: TEST_IDS.USER_1,
                creatorName: 'Alice J.',
            }),
            createMockThread({ id: TEST_IDS.THREAD_2, creator: TEST_IDS.USER_2 }),
        ])

        const result = await listThreads.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1 },
            mockCommsApi,
        )

        expect(mockCommsApi.workspaceUsers.getUsersByIds).toHaveBeenCalledWith({
            workspaceId: TEST_IDS.WORKSPACE_1,
            userIds: [TEST_IDS.USER_2],
        })
        const structured = extractStructuredContent(result) as {
            threads: Array<{ creatorName?: string }>
        }
        expect(structured.threads.map((t) => t.creatorName)).toEqual(['Alice J.', 'Bob Smith'])
    })

    it('still lists the threads when a channel or creator cannot be resolved', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        mockCommsApi.threads.getThreads.mockResolvedValue([
            createMockThread({ id: TEST_IDS.THREAD_1, creator: 99999 }),
        ])
        mockCommsApi.channels.getChannel.mockRejectedValue(new Error('Forbidden'))

        const result = await listThreads.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1 },
            mockCommsApi,
        )

        const [thread] = (extractStructuredContent(result) as { threads: object[] }).threads
        expect(thread).not.toHaveProperty('channelName')
        expect(thread).not.toHaveProperty('creatorName')
        expect(extractTextContent(result)).toContain(`**Channel:** ${TEST_IDS.CHANNEL_1}`)
        expect(consoleError).toHaveBeenCalledWith(
            `${LIST_THREADS}: failed to resolve channel`,
            expect.objectContaining({ failed: 1 }),
        )
        consoleError.mockRestore()
    })

    it('filters by last activity with newerThanDate and olderThanDate', async () => {
        mockCommsApi.threads.getThreads.mockResolvedValue([])

        const result = await listThreads.execute(
            {
                workspaceId: TEST_IDS.WORKSPACE_1,
                channelId: TEST_IDS.CHANNEL_1,
                newerThanDate: '2026-11-23',
                olderThanDate: '2026-11-30',
                limit: 5,
            },
            mockCommsApi,
        )

        expect(mockCommsApi.threads.getThreads).toHaveBeenCalledWith({
            workspaceId: TEST_IDS.WORKSPACE_1,
            channelId: TEST_IDS.CHANNEL_1,
            newerThan: new Date('2026-11-23'),
            olderThan: new Date('2026-11-30'),
            limit: 6,
        })
        expect(extractTextContent(result)).toContain('No threads found in channel General.')
        expect(extractStructuredContent(result)).toMatchObject({
            threads: [],
            totalThreads: 0,
            hasMore: false,
        })
    })

    describe('paging', () => {
        it('returns limit threads and a cursor when more follow', async () => {
            serveThreads([
                threadAt('a', '2026-11-25T10:00:03Z'),
                threadAt('b', '2026-11-25T10:00:02Z'),
                threadAt('c', '2026-11-25T10:00:01Z'),
            ])

            const result = await listThreads.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 2 },
                mockCommsApi,
            )

            const structured = extractStructuredContent(result)
            expect(structured).toMatchObject({ totalThreads: 2, hasMore: true })
            expect(structured.cursor).toEqual(expect.any(String))
            expect(extractTextContent(result)).toContain(
                'More results available. Use the cursor to fetch the next page.',
            )
        })

        it('returns every thread once when threads share the second a page ends on', async () => {
            const threads = [
                threadAt('a', '2026-11-25T10:00:05Z'),
                threadAt('b', '2026-11-25T10:00:04Z'),
                threadAt('c', '2026-11-25T10:00:03Z'),
                threadAt('d', '2026-11-25T10:00:03Z'),
                threadAt('e', '2026-11-25T10:00:03Z'),
                threadAt('f', '2026-11-25T10:00:02Z'),
                threadAt('g', '2026-11-25T10:00:01Z'),
            ]
            serveThreads(threads)

            const { ids } = await pageThroughAll(2)

            expect(ids).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
        })

        it('keeps paging when a whole page shares one second', async () => {
            serveThreads(
                ['a', 'b', 'c', 'd', 'e'].map((id) => threadAt(id, '2026-11-25T10:00:00Z')),
            )

            const { ids, pages } = await pageThroughAll(2)

            expect(ids).toEqual(['a', 'b', 'c', 'd', 'e'])
            expect(pages).toBe(3)
        })

        it('asks again from the second the last page ended on, keeping the filters', async () => {
            serveThreads([
                threadAt('a', '2026-11-25T10:00:05Z'),
                threadAt('b', '2026-11-25T10:00:04Z'),
                threadAt('c', '2026-11-25T10:00:04Z'),
                threadAt('d', '2026-11-25T10:00:01Z'),
            ])
            const args = {
                workspaceId: TEST_IDS.WORKSPACE_1,
                channelId: TEST_IDS.CHANNEL_1,
                newerThanDate: '2026-11-23',
                olderThanDate: '2026-11-30',
                limit: 2,
            }
            const first = await listThreads.execute(args, mockCommsApi)
            const { cursor } = extractStructuredContent(first) as { cursor: string }

            await listThreads.execute({ ...args, cursor }, mockCommsApi)

            // The channel and the period carry over, the cursor's second replaces
            // olderThanDate, and the one thread already returned at 10:00:04 is
            // asked for again, then dropped.
            expect(mockCommsApi.threads.getThreads).toHaveBeenLastCalledWith({
                workspaceId: TEST_IDS.WORKSPACE_1,
                channelId: TEST_IDS.CHANNEL_1,
                newerThan: new Date('2026-11-23'),
                olderThan: new Date('2026-11-25T10:00:04Z'),
                limit: 4,
            })
        })

        it.each([
            ['not base64 JSON', '%%%'],
            [
                'missing seenIds',
                Buffer.from('{"olderThan":"2026-11-25T10:00:00.000Z"}').toString('base64url'),
            ],
        ])('rejects a cursor that is %s before calling the API', async (_name, cursor) => {
            await expect(
                listThreads.execute({ workspaceId: TEST_IDS.WORKSPACE_1, cursor }, mockCommsApi),
            ).rejects.toThrow(
                '`cursor` is not a list-threads cursor. Pass the cursor from the previous page unchanged.',
            )
            expect(mockCommsApi.threads.getThreads).not.toHaveBeenCalled()
        })

        it('refuses to page when too many threads share one second', async () => {
            const cursor = Buffer.from(
                JSON.stringify({
                    olderThan: '2026-11-25T10:00:00.000Z',
                    seenIds: Array.from({ length: 450 }, (_, i) => `t${i}`),
                }),
            ).toString('base64url')

            await expect(
                listThreads.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, limit: 100, cursor },
                    mockCommsApi,
                ),
            ).rejects.toThrow('Too many threads share one last-active second to page past.')
            expect(mockCommsApi.threads.getThreads).not.toHaveBeenCalled()
        })
    })
})
