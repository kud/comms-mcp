import { getFullCommsURL } from '@todoist/comms-sdk'
import { z } from 'zod'
import type { CommsTool } from '../comms-tool.js'
import { formatAttachmentsLine, normalizeAttachments } from '../utils/attachments.js'
import { UNKNOWN_USER } from '../utils/constants.js'
import { resolveUsersWithLog } from '../utils/degrade.js'
import {
    LoadThreadOutputSchema,
    type OutputAttachment,
    type OutputReaction,
} from '../utils/output-schemas.js'
import {
    addReactorIds,
    fetchSessionUserId,
    formatReactionsLine,
    normalizeReactions,
    toOutputReactions,
} from '../utils/reactions.js'
import { ToolNames } from '../utils/tool-names.js'

const ArgsSchema = {
    threadId: z.string().describe('The thread ID to load.'),
    newerThanDate: z
        .string()
        .optional()
        .describe('Get comments newer than this date (YYYY-MM-DD format).'),
    olderThanDate: z
        .string()
        .optional()
        .describe('Get comments older than this date (YYYY-MM-DD format).'),
    limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .default(50)
        .describe('Maximum number of comments to return.'),
    includeParticipants: z
        .boolean()
        .optional()
        .default(true)
        .describe('Include participant user IDs in the response.'),
    pinnedOnly: z
        .boolean()
        .optional()
        .describe('Return only the pinned comments. Date filters and limit are ignored.'),
}

type LoadThreadStructured = {
    type: 'thread_data'
    thread: {
        id: string
        title: string
        content: string
        channelId: string
        channelName?: string
        workspaceId: number
        creator: number
        creatorName?: string
        posted: string
        commentCount: number
        isArchived: boolean
        inInbox: boolean
        isClosed: boolean
        participants?: number[]
        participantNames?: string[]
        threadUrl: string
        attachments?: OutputAttachment[]
        reactions: OutputReaction[]
    }
    comments: Array<{
        id: string
        content: string
        creator: number
        creatorName?: string
        threadId: string
        posted: string
        commentUrl: string
        attachments?: OutputAttachment[]
        pinnedDate?: string
        pinnedBy?: number
        reactions: OutputReaction[]
    }>
    totalComments: number
}

const loadThread = {
    name: ToolNames.LOAD_THREAD,
    description:
        'Load a thread with its metadata and comments, including emoji reactions on the thread and each comment. Supports filtering by timestamp and pagination.',
    parameters: ArgsSchema,
    outputSchema: LoadThreadOutputSchema.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async execute(args, client) {
        const { threadId, newerThanDate, olderThanDate, limit, includeParticipants, pinnedOnly } =
            args

        // Fetch thread metadata and comments in parallel
        const [thread, comments] = await Promise.all([
            client.threads.getThread(threadId),
            pinnedOnly
                ? client.comments.getPinnedComments(threadId)
                : client.comments.getComments({
                      threadId,
                      newerThan: newerThanDate ? new Date(newerThanDate) : undefined,
                      olderThan: olderThanDate ? new Date(olderThanDate) : undefined,
                      limit,
                  }),
        ])

        const threadReactions = normalizeReactions(thread.reactions)
        const reactionsByComment = new Map(
            comments.map((c) => [c.id, normalizeReactions(c.reactions)]),
        )

        // Collect all unique user IDs
        const userIds = new Set<number>([thread.creator])
        addReactorIds(threadReactions, userIds)
        for (const comment of comments) {
            userIds.add(comment.creator)
            if (comment.pinnedBy) userIds.add(comment.pinnedBy)
            addReactorIds(reactionsByComment.get(comment.id) ?? [], userIds)
        }
        if (includeParticipants && thread.participants) {
            for (const participantId of thread.participants) {
                userIds.add(participantId)
            }
        }
        const hasReactions =
            threadReactions.length > 0 || [...reactionsByComment.values()].some((r) => r.length > 0)

        // Fetch channel and all user info in parallel
        const [channel, users, sessionUserId] = await Promise.all([
            client.channels.getChannel(thread.channelId),
            // IDs that can't be resolved are simply absent from the lookup, so a
            // single inaccessible user doesn't fail the whole thread.
            resolveUsersWithLog(
                client,
                ToolNames.LOAD_THREAD,
                'failed to resolve thread participant',
                thread.workspaceId,
                Array.from(userIds),
            ),
            hasReactions
                ? fetchSessionUserId(client, ToolNames.LOAD_THREAD)
                : Promise.resolve(undefined),
        ])

        const userLookup: Record<number, string> = {}
        for (const [id, user] of users) {
            userLookup[id] = user.fullName
        }

        // Build text content
        const creatorName = userLookup[thread.creator]
        const lines: string[] = [
            `# Thread: ${thread.title}`,
            '',
            `**Thread ID:** ${thread.id}`,
            `**Channel:** ${channel.name}`,
            `**Workspace ID:** ${thread.workspaceId}`,
            `**Creator:** ${creatorName ?? UNKNOWN_USER} (${thread.creator})`,
            `**Posted:** ${thread.posted.toISOString()}`,
            `**Comments:** ${thread.commentCount}`,
            `**Archived:** ${thread.isArchived ? 'Yes' : 'No'}`,
            `**In Inbox:** ${thread.inInbox ? 'Yes' : 'No'}`,
            `**Closed:** ${thread.closed ? 'Yes' : 'No'}`,
            '',
            '## Content',
            '',
            thread.content,
            '',
        ]

        // Normalised once per thread and comment, for both the text and the structured content.
        const threadAttachments = normalizeAttachments(thread.attachments)
        const attachmentsByComment = new Map(
            comments.map((c) => [c.id, normalizeAttachments(c.attachments)]),
        )
        function nameOf(id: number) {
            return userLookup[id]
        }
        const threadOutputReactions = toOutputReactions(threadReactions, nameOf, sessionUserId)
        const outputReactionsByComment = new Map(
            comments.map((c) => [
                c.id,
                toOutputReactions(reactionsByComment.get(c.id) ?? [], nameOf, sessionUserId),
            ]),
        )

        const threadAttachmentsLine = formatAttachmentsLine(threadAttachments)
        if (threadAttachmentsLine) {
            lines.push(threadAttachmentsLine)
            lines.push('')
        }
        const threadReactionsLine = formatReactionsLine(threadOutputReactions, sessionUserId)
        if (threadReactionsLine) {
            lines.push(threadReactionsLine)
            lines.push('')
        }

        lines.push(`## ${pinnedOnly ? 'Pinned comments' : 'Comments'} (${comments.length})`)
        lines.push('')

        for (const comment of comments) {
            const commentDate = comment.posted.toISOString()
            const commentCreatorName = userLookup[comment.creator]
            const pinned =
                comment.pinnedDate && comment.pinnedBy
                    ? ` | **Pinned:** ${comment.pinnedDate.toISOString()} by ${userLookup[comment.pinnedBy] ?? UNKNOWN_USER} (${comment.pinnedBy})`
                    : ''
            lines.push(`### Comment ${comment.id}`)
            lines.push(
                `**Creator:** ${commentCreatorName ?? UNKNOWN_USER} (${comment.creator}) | **Posted:** ${commentDate}${pinned}`,
            )
            lines.push('')
            lines.push(comment.content)
            const commentAttachmentsLine = formatAttachmentsLine(
                attachmentsByComment.get(comment.id),
            )
            if (commentAttachmentsLine) {
                lines.push('')
                lines.push(commentAttachmentsLine)
            }
            const commentReactionsLine = formatReactionsLine(
                outputReactionsByComment.get(comment.id) ?? [],
                sessionUserId,
            )
            if (commentReactionsLine) {
                lines.push('')
                lines.push(commentReactionsLine)
            }
            lines.push('')
        }

        if (includeParticipants && thread.participants) {
            lines.push('## Participants')
            lines.push('')
            const participantList = thread.participants
                .map((id) => `${userLookup[id] ?? UNKNOWN_USER} (${id})`)
                .join(', ')
            lines.push(participantList)
        }

        const structuredContent: LoadThreadStructured = {
            type: 'thread_data',
            thread: {
                id: thread.id,
                title: thread.title,
                content: thread.content,
                channelId: thread.channelId,
                channelName: channel.name,
                workspaceId: thread.workspaceId,
                creator: thread.creator,
                creatorName,
                posted: thread.posted.toISOString(),
                commentCount: thread.commentCount,
                isArchived: thread.isArchived,
                inInbox: thread.inInbox ?? false,
                isClosed: thread.closed ?? false,
                participants: includeParticipants ? (thread.participants ?? undefined) : undefined,
                participantNames:
                    includeParticipants && thread.participants
                        ? thread.participants
                              .map((id) => userLookup[id])
                              .filter((name): name is string => name !== undefined)
                        : undefined,
                threadUrl:
                    thread.url ??
                    getFullCommsURL({
                        workspaceId: thread.workspaceId,
                        channelId: thread.channelId,
                        threadId: thread.id,
                    }),
                attachments: threadAttachments,
                reactions: threadOutputReactions,
            },
            comments: comments.map((c) => ({
                id: c.id,
                content: c.content,
                creator: c.creator,
                creatorName: userLookup[c.creator],
                threadId: c.threadId,
                posted: c.posted.toISOString(),
                commentUrl:
                    c.url ??
                    getFullCommsURL({
                        workspaceId: c.workspaceId,
                        channelId: c.channelId,
                        threadId: c.threadId,
                        commentId: c.id,
                    }),
                attachments: attachmentsByComment.get(c.id),
                pinnedDate: c.pinnedDate?.toISOString(),
                pinnedBy: c.pinnedBy ?? undefined,
                reactions: outputReactionsByComment.get(c.id) ?? [],
            })),
            totalComments: thread.commentCount,
        }

        return {
            textContent: lines.join('\n'),
            structuredContent,
        }
    },
} satisfies CommsTool<typeof ArgsSchema, typeof LoadThreadOutputSchema.shape>

export { loadThread, type LoadThreadStructured }
