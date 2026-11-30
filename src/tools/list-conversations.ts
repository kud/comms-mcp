import { type CommsApi, type Conversation, isNotFound } from '@todoist/comms-sdk'
import { z } from 'zod'
import type { CommsTool } from '../comms-tool.js'
import { limitedAll } from '../utils/concurrency.js'
import { resolveUsersWithLog } from '../utils/degrade.js'
import { ListConversationsOutputSchema } from '../utils/output-schemas.js'
import { ToolNames } from '../utils/tool-names.js'
import { getConversationUrl } from '../utils/url-helpers.js'

const ArgsSchema = {
    workspaceId: z.number().describe('The workspace ID to list conversations from.'),
    includeArchived: z
        .boolean()
        .optional()
        .describe(
            'Whether to include archived conversations. If true, both active and archived conversations are returned. Defaults to false (active conversations only).',
        ),
    participantIds: z
        .array(z.number())
        .optional()
        .describe(
            'Find conversations by who is in them: user IDs of the other participants, from get-users. Returns every conversation whose participants are exactly you plus these users, in one call with no paging. An empty array finds the conversation with only you.',
        ),
    searchText: z
        .string()
        .optional()
        .describe(
            'Optional search text to find group chats by title. Matches whole words in the titles of titled group chats only: direct messages, untitled group chats, and participant names do not match.',
        ),
    limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe(
            'Conversations per page. Defaults to 20. Not used with participantIds or searchText.',
        ),
    cursor: z
        .string()
        .optional()
        .describe(
            'Cursor for the next page, from the previous call. Not used with participantIds or searchText.',
        ),
}

type ConversationData = {
    id: string
    workspaceId: number
    title?: string
    userIds: number[]
    participantNames?: string[]
    archived: boolean
    lastActive: string
    snippet?: string
    conversationUrl: string
}

type ListConversationsStructured = Record<string, unknown> & {
    type: 'list_conversations'
    workspaceId: number
    conversations: ConversationData[]
    totalConversations: number
    hasMore?: boolean
    cursor?: string
}

type ConversationPage = {
    conversations: Conversation[]
    hasMore: boolean
    cursor?: string
}

type ConversationResults = {
    conversations: Conversation[]
    // Absent when the results are complete rather than one page of many.
    page?: { hasMore: boolean; cursor?: string }
    // Shown instead of the list when nothing matched.
    emptyHint?: string
}

// The API's compound `(lastActive, id)` keyset: rows strictly older than this
// boundary, so pages never repeat or skip a row.
type ListBoundary = {
    olderThan: Date
    beforeId: string
}

// Only resolve names for the first few participants of each conversation. A large
// group DM would otherwise produce an unbounded participant string; callers that
// need every participant should load the conversation directly. The full set of
// participant IDs is still returned in `userIds`.
const MAX_DISPLAYED_PARTICIPANTS = 5

const DEFAULT_LIMIT = 20

// The most rows the API returns in one request.
const SCAN_PAGE_SIZE = 500

// A participant search reads every conversation. Past this many it throws
// instead of answering from part of the workspace.
const MAX_SCAN_CONVERSATIONS = 10_000

// The most hits the search API returns in one request.
const SEARCH_PAGE_SIZE = 100

// A title search reads every page of hits. Past this many it throws instead of
// answering from part of them.
const MAX_SEARCH_HITS = 1_000

const ListCursorSchema = z.object({
    olderThan: z.iso.datetime(),
    beforeId: z.string().min(1),
})

const INVALID_CURSOR_MESSAGE =
    '`cursor` is not a list-conversations cursor. Pass the cursor from the previous page unchanged.'

// Omitting `archived` makes the API return active and archived conversations
// together, so active-only listings have to ask for `archived: false`.
function archivedFilter(includeArchived: boolean): { archived?: false } {
    return includeArchived ? {} : { archived: false }
}

function boundaryAfter(conversation: Conversation): ListBoundary {
    return { olderThan: conversation.lastActive, beforeId: conversation.id }
}

function encodeCursor({ olderThan, beforeId }: ListBoundary): string {
    return Buffer.from(JSON.stringify({ olderThan: olderThan.toISOString(), beforeId })).toString(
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
    return { olderThan: new Date(parsed.data.olderThan), beforeId: parsed.data.beforeId }
}

// Resolve user IDs to names. IDs that can't be resolved are simply absent from
// the returned map.
async function resolveParticipantNames(
    client: CommsApi,
    workspaceId: number,
    userIds: number[],
): Promise<Record<number, string>> {
    const users = await resolveUsersWithLog(
        client,
        ToolNames.LIST_CONVERSATIONS,
        'failed to resolve conversation participant',
        workspaceId,
        userIds,
    )
    const lookup: Record<number, string> = {}
    for (const [id, user] of users) {
        lookup[id] = user.fullName
    }
    return lookup
}

async function collectSearchHits(
    client: CommsApi,
    workspaceId: number,
    searchText: string,
): Promise<Set<string>> {
    const conversationIds = new Set<string>()
    let hits = 0
    let cursor: string | undefined
    // One request past the cap shows whether the hits go beyond it, and bounds
    // the loop if the API keeps saying more follow.
    for (let request = 0; request <= MAX_SEARCH_HITS / SEARCH_PAGE_SIZE; request++) {
        const { items, hasMore, nextCursorMark } = await client.search.search({
            type: 'conversations',
            query: searchText,
            workspaceId,
            limit: SEARCH_PAGE_SIZE,
            ...(cursor ? { cursor } : {}),
        })
        hits += items.length
        if (hits > MAX_SEARCH_HITS) {
            break
        }
        for (const hit of items) {
            if (hit.type === 'conversation' && hit.conversationId) {
                conversationIds.add(hit.conversationId)
            }
        }
        if (!hasMore) {
            return conversationIds
        }
        if (!nextCursorMark) {
            throw new Error('The search said more results follow but sent no cursor for them.')
        }
        cursor = nextCursorMark
    }
    throw new Error(
        `\`searchText\` "${searchText}" matched more than ${MAX_SEARCH_HITS} results, too many to return. Use more specific words.`,
    )
}

async function searchConversations(
    client: CommsApi,
    workspaceId: number,
    includeArchived: boolean,
    searchText: string,
): Promise<ConversationResults> {
    const conversationIds = await collectSearchHits(client, workspaceId, searchText)
    const conversations = await limitedAll([...conversationIds], async (id) => {
        try {
            return await client.conversations.getConversation(id)
        } catch (error) {
            if (isNotFound(error)) {
                return null
            }
            throw error
        }
    })
    const dropped = conversations.filter((conversation) => conversation === null).length
    if (dropped > 0) {
        console.error(
            `${ToolNames.LIST_CONVERSATIONS}: dropped search hits for missing conversations`,
            { dropped, of: conversations.length },
        )
    }
    return {
        conversations: conversations.filter(
            (conversation): conversation is Conversation =>
                conversation !== null && (includeArchived || !conversation.archived),
        ),
    }
}

function getConversationRows(
    client: CommsApi,
    workspaceId: number,
    includeArchived: boolean,
    limit: number,
    boundary: ListBoundary | undefined,
): Promise<Conversation[]> {
    return client.conversations.getConversations({
        workspaceId,
        ...archivedFilter(includeArchived),
        limit,
        ...boundary,
    })
}

async function listConversationsPage(
    client: CommsApi,
    workspaceId: number,
    includeArchived: boolean,
    limit: number,
    boundary: ListBoundary | undefined,
): Promise<ConversationPage> {
    // One row past the page says whether another page exists, so a short page
    // is never mistaken for the last one.
    const rows = await getConversationRows(
        client,
        workspaceId,
        includeArchived,
        limit + 1,
        boundary,
    )
    const conversations = rows.slice(0, limit)
    const last = conversations.at(-1)
    const hasMore = rows.length > limit
    return {
        conversations,
        hasMore,
        ...(hasMore && last ? { cursor: encodeCursor(boundaryAfter(last)) } : {}),
    }
}

async function scanConversations(
    client: CommsApi,
    workspaceId: number,
    includeArchived: boolean,
): Promise<Conversation[]> {
    const conversations: Conversation[] = []
    let boundary: ListBoundary | undefined
    for (;;) {
        const rows = await getConversationRows(
            client,
            workspaceId,
            includeArchived,
            SCAN_PAGE_SIZE,
            boundary,
        )
        // Every full page adds rows, so this also ends a scan that never sees
        // a short page.
        if (conversations.length + rows.length > MAX_SCAN_CONVERSATIONS) {
            throw new Error(
                `Workspace ${workspaceId} has more than ${MAX_SCAN_CONVERSATIONS} conversations, too many to search by participant.`,
            )
        }
        conversations.push(...rows)
        const last = rows.at(-1)
        if (rows.length < SCAN_PAGE_SIZE || !last) {
            return conversations
        }
        boundary = boundaryAfter(last)
    }
}

async function findConversationsByParticipants(
    client: CommsApi,
    workspaceId: number,
    includeArchived: boolean,
    participantIds: number[],
): Promise<ConversationResults> {
    const [sessionUser, conversations] = await Promise.all([
        client.users.getSessionUser(),
        scanConversations(client, workspaceId, includeArchived),
    ])
    // The API adds you to every conversation, so you are always a participant.
    const wanted = new Set([...participantIds, sessionUser.id])
    return {
        conversations: conversations.filter((conversation) => {
            const members = new Set(conversation.userIds)
            return members.size === wanted.size && [...wanted].every((id) => members.has(id))
        }),
        ...(includeArchived
            ? {}
            : {
                  emptyHint:
                      'No active conversation has exactly these participants. Set includeArchived to true to also search archived conversations.',
              }),
    }
}

function getPageOutput(page: ConversationResults['page']): {
    lines: string[]
    fields: { hasMore?: boolean; cursor?: string }
} {
    if (!page) {
        return { lines: [], fields: {} }
    }
    const { hasMore, cursor } = page
    return {
        lines: hasMore
            ? [
                  '## Next Steps',
                  '',
                  'More results available. Use the cursor to fetch the next page.',
              ]
            : [],
        fields: { hasMore, ...(cursor ? { cursor } : {}) },
    }
}

function toResults({ conversations, ...page }: ConversationPage): ConversationResults {
    return { conversations, page }
}

async function generateConversationsList(
    client: CommsApi,
    workspaceId: number,
    { conversations, page, emptyHint }: ConversationResults,
): Promise<{ textContent: string; structuredContent: ListConversationsStructured }> {
    const pageOutput = getPageOutput(page)

    if (conversations.length === 0) {
        return {
            textContent: [
                '# Conversations',
                '',
                'No conversations found.',
                ...(emptyHint ? ['', emptyHint] : []),
                ...(pageOutput.lines.length > 0 ? ['', ...pageOutput.lines] : []),
            ].join('\n'),
            structuredContent: {
                type: 'list_conversations',
                workspaceId,
                conversations: [],
                totalConversations: 0,
                ...pageOutput.fields,
            },
        }
    }

    // Only the first few participants of each conversation are displayed, so only
    // those names need resolving. Collect them into a deduplicated set.
    const displayUserIdsByConversation = new Map<string, number[]>()
    const idsToResolve = new Set<number>()
    for (const conversation of conversations) {
        const displayIds = conversation.userIds.slice(0, MAX_DISPLAYED_PARTICIPANTS)
        displayUserIdsByConversation.set(conversation.id, displayIds)
        for (const userId of displayIds) {
            idsToResolve.add(userId)
        }
    }

    const participantLookup = await resolveParticipantNames(
        client,
        workspaceId,
        Array.from(idsToResolve),
    )

    // Names for the displayed participants, positionally aligned with the first
    // entries of the conversation's `userIds`. An ID that couldn't be resolved to a
    // name falls back to its stringified ID so alignment is preserved.
    function displayNamesFor(displayIds: number[]): string[] {
        return displayIds.map((id) => participantLookup[id] ?? String(id))
    }

    const lines: string[] = ['# Conversations', '']
    lines.push(
        `Found ${conversations.length} conversation${conversations.length === 1 ? '' : 's'} in workspace ${workspaceId}:`,
        '',
    )

    for (const conversation of conversations) {
        const conversationUrl = conversation.url ?? getConversationUrl(workspaceId, conversation.id)
        const heading = conversation.title?.trim()
            ? conversation.title
            : `Conversation ${conversation.id}`

        lines.push(`## [${heading}](${conversationUrl})`)
        lines.push(`**ID:** ${conversation.id}`)
        lines.push(`**Archived:** ${conversation.archived ? 'Yes' : 'No'}`)
        lines.push(`**Last Active:** ${conversation.lastActive.toISOString()}`)

        const displayIds = displayUserIdsByConversation.get(conversation.id) ?? []
        const displayNames = displayNamesFor(displayIds)
        const remaining = conversation.userIds.length - displayIds.length
        const participantsSummary =
            remaining > 0
                ? `${displayNames.join(', ')}, and ${remaining} more`
                : displayNames.join(', ')
        lines.push(`**Participants:** ${participantsSummary}`)

        if (conversation.snippet) {
            lines.push(`**Snippet:** ${conversation.snippet}`)
        }

        lines.push('')
    }

    lines.push(...pageOutput.lines)

    const textContent = lines.join('\n')

    const structuredContent: ListConversationsStructured = {
        type: 'list_conversations',
        workspaceId,
        conversations: conversations.map((conversation) => {
            const displayIds = displayUserIdsByConversation.get(conversation.id) ?? []
            const displayNames = displayNamesFor(displayIds)

            return {
                id: conversation.id,
                workspaceId: conversation.workspaceId,
                ...(conversation.title && { title: conversation.title }),
                userIds: conversation.userIds,
                ...(displayNames.length > 0 && { participantNames: displayNames }),
                archived: conversation.archived,
                lastActive: conversation.lastActive.toISOString(),
                ...(conversation.snippet && { snippet: conversation.snippet }),
                conversationUrl:
                    conversation.url ?? getConversationUrl(workspaceId, conversation.id),
            }
        }),
        totalConversations: conversations.length,
        ...pageOutput.fields,
    }

    return { textContent, structuredContent }
}

const listConversations = {
    name: ToolNames.LIST_CONVERSATIONS,
    description:
        'List conversations (direct messages and group chats) in a workspace, most recently active first, paged with limit and cursor: follow hasMore. To find a conversation by who is in it, such as your direct message with someone, pass participantIds instead of paging. searchText returns every group chat whose title has those whole words, in one call (titled group chats only, not direct messages, untitled group chats or participant names). By default returns only active conversations; set includeArchived to true to also include archived ones. Returns conversation IDs, titles, participant user IDs (with names for the first few), archive status, last-active timestamps, snippets, and URLs.',
    parameters: ArgsSchema,
    outputSchema: ListConversationsOutputSchema.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async execute(args, client) {
        const {
            workspaceId,
            includeArchived = false,
            participantIds,
            searchText,
            limit,
            cursor,
        } = args
        if (participantIds && searchText) {
            throw new Error('Pass either `participantIds` or `searchText`, not both.')
        }
        const filter = participantIds ? 'participantIds' : searchText ? 'searchText' : undefined
        if (filter && (limit !== undefined || cursor !== undefined)) {
            throw new Error(
                `\`limit\` and \`cursor\` do not apply with \`${filter}\`: it returns every match in one call.`,
            )
        }

        let results: ConversationResults
        if (participantIds) {
            results = await findConversationsByParticipants(
                client,
                workspaceId,
                includeArchived,
                participantIds,
            )
        } else if (searchText) {
            results = await searchConversations(client, workspaceId, includeArchived, searchText)
        } else {
            results = toResults(
                await listConversationsPage(
                    client,
                    workspaceId,
                    includeArchived,
                    limit ?? DEFAULT_LIMIT,
                    cursor === undefined ? undefined : decodeCursor(cursor),
                ),
            )
        }

        const result = await generateConversationsList(client, workspaceId, results)

        return {
            textContent: result.textContent,
            structuredContent: result.structuredContent,
        }
    },
} satisfies CommsTool<typeof ArgsSchema, typeof ListConversationsOutputSchema.shape>

export { listConversations, type ListConversationsStructured }
