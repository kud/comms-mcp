import type { CommsApi } from '@todoist/comms-sdk'
import { UNKNOWN_USER } from './constants.js'
import { degradeWithLog } from './degrade.js'
import type { OutputReaction } from './output-schemas.js'

/** An emoji and the users who reacted with it. */
export type Reaction = { emoji: string; userIds: number[] }

/**
 * Turns the API's `{ emoji: [userId, ...] }` map into a list in the API's order,
 * which is the order each emoji was first used, leaving out an emoji nobody is
 * left on.
 */
export function normalizeReactions(value: Record<string, number[]> | null | undefined): Reaction[] {
    return Object.entries(value ?? {})
        .filter(([, userIds]) => userIds.length > 0)
        .map(([emoji, userIds]) => ({ emoji, userIds }))
}

/** Adds every user who reacted to `into`, so their names are looked up with the rest. */
export function addReactorIds(reactions: readonly Reaction[], into: Set<number>): void {
    for (const reaction of reactions) {
        for (const id of reaction.userIds) {
            into.add(id)
        }
    }
}

/**
 * Reads the session user's ID, which is needed only to say which reactions are
 * the user's own. A failure is logged and resolves to `undefined`, so the load
 * still returns its reactions, without `reactedByMe`.
 */
export function fetchSessionUserId(
    client: CommsApi,
    toolName: string,
): Promise<number | undefined> {
    return client.users
        .getSessionUser()
        .then((user) => user.id)
        .catch(degradeWithLog(toolName, 'failed to resolve session user', {}, undefined))
}

/**
 * Shapes reactions for structured output, naming each user with `nameOf` and
 * marking the session user's own when its ID is known.
 */
export function toOutputReactions(
    reactions: readonly Reaction[],
    nameOf: (id: number) => string | undefined,
    sessionUserId: number | undefined,
): OutputReaction[] {
    return reactions.map(({ emoji, userIds }) => ({
        emoji,
        count: userIds.length,
        users: userIds.map((id) => ({ id, name: nameOf(id) })),
        reactedByMe: sessionUserId === undefined ? undefined : userIds.includes(sessionUserId),
    }))
}

/**
 * Render a one-line `**Reactions:** 1️⃣ 2 (Ana, Bo (you)); 2️⃣ 1 (Cy)` summary, or
 * `undefined` when there are none, so an item without reactions costs no line.
 */
export function formatReactionsLine(
    reactions: readonly OutputReaction[],
    sessionUserId: number | undefined,
): string | undefined {
    if (reactions.length === 0) {
        return undefined
    }
    const items = reactions.map(({ emoji, count, users }) => {
        const names = users.map(({ id, name }) => {
            const label = name ?? UNKNOWN_USER
            return id === sessionUserId ? `${label} (you)` : label
        })
        return `${emoji} ${count} (${names.join(', ')})`
    })
    return `**Reactions:** ${items.join('; ')}`
}
