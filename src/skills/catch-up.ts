import type { McpSkill } from '@todoist/mcp-core/skills'

export const catchUp: McpSkill = {
    name: 'catch-up',
    files: {
        'SKILL.md': `---
name: catch-up
description: Catch the user up on Comms by gathering unread threads, direct messages, group chats and mentions across their workspaces, reading what is new, sorting it by what needs them, then replying, marking done or marking read as they agree. Use when the user asks what they missed, to catch up, to triage or clear their inbox, or whether anything needs their attention.
---

# Catch up

## 1. Gather what is waiting

1. **user-info** for the user's ID, to tell their own comments apart from everyone else's, and their timezone, to work out dates.
2. **get-workspaces** for the workspaces they belong to. Cover every one unless the user names one: each tool below works on one workspace.
3. **fetch-inbox** with onlyUnread true for each workspace. It returns the unread threads, with their channels, and the unread conversations (direct messages and group chats), with who is in them. Pass limit 100: the default is 50, and there is no cursor or sign that more are waiting. If a call comes back with 100, work through the inbox in date ranges with sinceDate and untilDate.
4. **get-mentions** for each workspace, with dateFrom at the start of the period the user asked about, or 7 days ago when they did not say. A mention is the likeliest sign that someone is waiting on the user.

Once you have the workspace IDs, the fetch-inbox and get-mentions calls do not depend on each other: make them together rather than one at a time.

## 2. Read what is new

Read each unread thread with **load-thread** and each unread conversation with **load-conversation**. The inbox says what is unread but not where the user stopped reading, so for a long one pass newerThanDate to read the recent comments rather than the whole history.

Reading marks nothing as read: the user's unread markers stay until step 4.

Note who wrote the latest comment. When it is the user, the item is waiting on someone else, not on them.

## 3. Sort it and agree what to do

Group what you read:

- Needs the user: they were mentioned or asked something, a direct message, or a decision waiting on them.
- Worth knowing: decisions, announcements and changes, a line each.
- The rest: counted by channel, such as "9 unread threads in #random", not summarised one by one.

For each item give its channel or who is in the conversation, one line on what happened, what it needs from the user, and its link (threadUrl or conversationUrl).

Then propose what to do with each item, and ask before doing any of it. A reply speaks for the user and notifies people, and marking an item done takes it out of their inbox before they have seen it.

## 4. Act on what the user agrees

- Reply with **reply**: targetType "thread" or "conversation", and the thread or conversation ID as targetId. Show the draft first unless the user gave you the words. A thread reply notifies everyone who has taken part; pass recipients with only the people it is for when the rest need not hear it.
- Archive what is dealt with using **mark-done**, which also marks it read: ids with type "thread", and a second call with type "conversation" for conversations. To clear every thread in a noisy channel, pass its channelId and workspaceId with type "thread" instead of ids.
- Clear unread markers but keep items in the inbox using **mark-read**, for anything the user wants to come back to. It takes threadIds and conversationIds together, for one workspace.

Never close a thread to tidy the inbox. A reply with threadAction "close" closes the thread for everyone in it, while mark-done only archives it in the user's own inbox.

## 5. Report

Finish with what is still waiting on the user, and what you replied to, marked done or marked read.
`,
    },
}
