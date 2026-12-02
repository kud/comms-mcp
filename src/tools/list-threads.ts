import type { Channel, CommsApi, Thread } from '@todoist/comms-sdk'
import { getFullCommsURL } from '@todoist/comms-sdk'
import { z } from 'zod'
import type { CommsTool } from '../comms-tool.js'
import { limitedAll } from '../utils/concurrency.js'
import { degradeAllWithLog, resolveUsersWithLog } from '../utils/degrade.js'
import { ListThreadsOutputSchema } from '../utils/output-schemas.js'
import { ToolNames } from '../utils/tool-names.js'

const ArgsSchema = {
    workspaceId: z.number().describe('The workspace ID to list threads from.'),
    channelId: z
        .string()
        .optional()
        .describe(
            "Only this channel's threads, from list-channels. Leave it out to list threads from every channel you can see in the workspace: the ones you have joined, plus public ones.",
        ),
    newerThanDate: z
        .string()
        .optional()
        .describe('Only threads last active on or after this date (YYYY-MM-DD).'),
    olderThanDate: z
        .string()
        .optional()
        .describe('Only threads last active before this date (YYYY-MM-DD).'),
    limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Threads per page. Defaults to 20.'),
    cursor: z
        .string()
        .optional()
        .describe(
            'Cursor for the next page, from the previous call. Pass the same other arguments with it.',
        ),
}

type ThreadData = {
    id: string
    title: string
    channelId: string
    channelName?: string
    creator: number
    creatorName?: string
    posted: string
    lastUpdated: string
    commentCount: number
    closed: boolean
    snippet?: string
    threadUrl: string
}

type ListThreadsStructured = Record<string, unknown> & {
    type: 'list_threads'
    workspaceId: number
    channelId?: string
    threads: ThreadData[]
    totalThreads: number
    hasMore: boolean
    cursor?: string
}

const DEFAULT_LIMIT = 20

// The most threads the API returns in one request.
const MAX_PAGE_SIZE = 500

/**
 * Where the next page starts. The API pages threads by last activity, to the
 * second and inclusive of the bound, and will not combine a date bound with an
 * ID one. So the next page asks again from the oldest second this one reached,
 * and drops the threads already returned at that second.
 */
type ListBoundary = {
    olderThan: Date
    seenIds: string[]
}

const ListCursorSchema = z.object({
    olderThan: z.iso.datetime(),
    seenIds: z.array(z.string().min(1)).min(1),
})

const INVALID_CURSOR_MESSAGE =
    '`cursor` is not a list-threads cursor. Pass the cursor from the previous page unchanged.'

function toSecond(date: Date): number {
    return Math.floor(date.getTime() / 1000)
}

function encodeCursor({ olderThan, seenIds }: ListBoundary): string {
    return Buffer.from(JSON.stringify({ olderThan: olderThan.toISOString(), seenIds })).toString(
        'base64url',
    )
}

function decodeCursor(cursor: string): ListBoundary {
    let decoded: unknown
    try {
        decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    } catch {
        throw new Error(INVALID_CURSOR_MESSAGE)
    }
    const parsed = ListCursorSchema.safeParse(decoded)
    if (!parsed.success) {
        throw new Error(INVALID_CURSOR_MESSAGE)
    }
    return { olderThan: new Date(parsed.data.olderThan), seenIds: parsed.data.seenIds }
}

/**
 * The boundary after a page: its oldest second, and every thread returned at
 * that second. When the page did not move past the previous boundary's second,
 * the threads seen there before are carried over too.
 */
function boundaryAfter(threads: Thread[], previous: ListBoundary | undefined): ListBoundary {
    const last = threads.at(-1)
    if (!last) {
        throw new Error('A page with more to follow returned no threads.')
    }
    const second = toSecond(last.lastUpdated)
    const atSecond = threads.filter((thread) => toSecond(thread.lastUpdated) === second)
    const carried =
        previous && toSecond(previous.olderThan) === second ? previous.seenIds : ([] as string[])
    return {
        olderThan: new Date(second * 1000),
        seenIds: [...new Set([...carried, ...atSecond.map((thread) => thread.id)])],
    }
}

async function listThreadsPage(
    client: CommsApi,
    {
        workspaceId,
        channelId,
        newerThanDate,
        olderThanDate,
        limit,
        boundary,
    }: {
        workspaceId: number
        channelId?: string
        newerThanDate?: string
        olderThanDate?: string
        limit: number
        boundary?: ListBoundary
    },
): Promise<{ threads: Thread[]; hasMore: boolean; cursor?: string }> {
    const seen = new Set(boundary?.seenIds)
    // Ask for the threads already returned at the boundary second as well, and
    // one past the page, which says whether another page exists.
    const requested = limit + 1 + seen.size
    if (requested > MAX_PAGE_SIZE) {
        throw new Error(
            'Too many threads share one last-active second to page past. Narrow the list with olderThanDate instead.',
        )
    }
    const rows = await client.threads.getThreads({
        workspaceId,
        ...(channelId ? { channelId } : {}),
        ...(newerThanDate ? { newerThan: new Date(newerThanDate) } : {}),
        ...(boundary
            ? { olderThan: boundary.olderThan }
            : olderThanDate
              ? { olderThan: new Date(olderThanDate) }
              : {}),
        limit: requested,
    })
    const fresh = rows.filter((thread) => !seen.has(thread.id))
    const threads = fresh.slice(0, limit)
    const hasMore = fresh.length > limit
    return {
        threads,
        hasMore,
        ...(hasMore ? { cursor: encodeCursor(boundaryAfter(threads, boundary)) } : {}),
    }
}

// The requested channel is named even when it has no threads to list.
async function resolveChannelNames(
    client: CommsApi,
    threads: Thread[],
    channelId: string | undefined,
): Promise<Map<string, string>> {
    const channelIds = [
        ...new Set([
            ...(channelId ? [channelId] : []),
            ...threads.map((thread) => thread.channelId),
        ]),
    ]
    const channels = await degradeAllWithLog(
        ToolNames.LIST_THREADS,
        'failed to resolve channel',
        channelIds,
        (id) => client.channels.getChannel(id),
        { runner: limitedAll },
    )
    return new Map(
        channels
            .filter((channel): channel is Channel => channel !== null)
            .map((channel) => [channel.id, channel.name]),
    )
}

async function resolveCreatorNames(
    client: CommsApi,
    workspaceId: number,
    threads: Thread[],
): Promise<Map<number, string>> {
    const names = new Map<number, string>()
    for (const thread of threads) {
        if (thread.creatorName) {
            names.set(thread.creator, thread.creatorName)
        }
    }
    const unnamed = threads.map((thread) => thread.creator).filter((creator) => !names.has(creator))
    const users = await resolveUsersWithLog(
        client,
        ToolNames.LIST_THREADS,
        'failed to resolve thread creator',
        workspaceId,
        unnamed,
    )
    for (const [id, user] of users) {
        names.set(id, user.fullName)
    }
    return names
}

const listThreads = {
    name: ToolNames.LIST_THREADS,
    description:
        "List the threads in a channel, or across every channel you can see in a workspace, most recently active first, paged with limit and cursor: follow hasMore. Use it to see what has been happening in a channel or over a period, since search-content needs a keyword and fetch-inbox shows only your inbox. newerThanDate and olderThanDate filter by last activity. Returns each thread's ID, title, channel, creator, when it was posted and last active, comment count, whether it is closed, a snippet of its latest comment, and URL.",
    parameters: ArgsSchema,
    outputSchema: ListThreadsOutputSchema.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async execute(args, client) {
        const { workspaceId, channelId, newerThanDate, olderThanDate, limit, cursor } = args

        const page = await listThreadsPage(client, {
            workspaceId,
            channelId,
            newerThanDate,
            olderThanDate,
            limit: limit ?? DEFAULT_LIMIT,
            boundary: cursor === undefined ? undefined : decodeCursor(cursor),
        })

        const [channelNames, creatorNames] = await Promise.all([
            resolveChannelNames(client, page.threads, channelId),
            resolveCreatorNames(client, workspaceId, page.threads),
        ])

        const threads: ThreadData[] = page.threads.map((thread) => {
            const channelName = channelNames.get(thread.channelId)
            const creatorName = creatorNames.get(thread.creator)
            return {
                id: thread.id,
                title: thread.title,
                channelId: thread.channelId,
                ...(channelName ? { channelName } : {}),
                creator: thread.creator,
                ...(creatorName ? { creatorName } : {}),
                posted: thread.posted.toISOString(),
                lastUpdated: thread.lastUpdated.toISOString(),
                commentCount: thread.commentCount,
                closed: Boolean(thread.closed),
                ...(thread.snippet ? { snippet: thread.snippet } : {}),
                threadUrl:
                    thread.url ??
                    getFullCommsURL({
                        workspaceId: thread.workspaceId,
                        channelId: thread.channelId,
                        threadId: thread.id,
                    }),
            }
        })

        const scope = channelId
            ? `channel ${channelNames.get(channelId) ?? channelId}`
            : `workspace ${workspaceId}`
        const lines: string[] = ['# Threads', '']
        if (threads.length === 0) {
            lines.push(`No threads found in ${scope}.`)
        } else {
            lines.push(
                `Found ${threads.length} thread${threads.length === 1 ? '' : 's'} in ${scope}, most recently active first:`,
                '',
            )
            for (const thread of threads) {
                lines.push(`## [${thread.title}](${thread.threadUrl})`)
                lines.push(`**ID:** ${thread.id}`)
                lines.push(`**Channel:** ${thread.channelName ?? thread.channelId}`)
                lines.push(`**Creator:** ${thread.creatorName ?? thread.creator}`)
                lines.push(`**Posted:** ${thread.posted}`)
                lines.push(`**Last Active:** ${thread.lastUpdated}`)
                lines.push(`**Comments:** ${thread.commentCount}`)
                if (thread.closed) {
                    lines.push('**Closed:** Yes')
                }
                if (thread.snippet) {
                    lines.push(`**Latest:** ${thread.snippet}`)
                }
                lines.push('')
            }
        }
        if (page.hasMore) {
            lines.push(
                '## Next Steps',
                '',
                'More results available. Use the cursor to fetch the next page.',
            )
        }

        const structuredContent: ListThreadsStructured = {
            type: 'list_threads',
            workspaceId,
            ...(channelId ? { channelId } : {}),
            threads,
            totalThreads: threads.length,
            hasMore: page.hasMore,
            ...(page.cursor ? { cursor: page.cursor } : {}),
        }

        return { textContent: lines.join('\n'), structuredContent }
    },
} satisfies CommsTool<typeof ArgsSchema, typeof ListThreadsOutputSchema.shape>

export { listThreads, type ListThreadsStructured }
