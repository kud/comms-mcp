import type { McpSkill } from '@todoist/mcp-core/skills'

export const findAndSummarise: McpSkill = {
    name: 'find-and-summarise',
    files: {
        'SKILL.md': `---
name: find-and-summarise
description: Find Comms discussions and summarise them, either what happened in a channel or a workspace over a period, or everything said about a topic, with what was decided, what is still open and a link to each thread. Use when the user asks what happened in a channel, for a recap or digest of a period, what was decided about something, or where a topic was discussed.
---

# Find and summarise

## 1. Pin down the scope

1. **user-info** for the user's timezone, to turn "this week" or "since Monday" into dates.
2. **get-workspaces** for the workspace ID. **list-channels**, **list-threads** and **search-content** each work on one workspace and need its ID. When the user is in several and has not said which, ask, or for a topic search run each step below once per workspace.
3. **list-channels** for the ID of a channel the user names.

A recap with no period named covers the last 7 days. A topic search with no period named covers all time.

## 2. Find the discussions

- What happened in a channel or a workspace, with no topic: **list-threads**, with channelId for one channel or without it for every channel the user can see, newerThanDate at the start of the period, and limit 100. Leave olderThanDate out: it filters on a thread's last activity, so a thread discussed in the period and replied to since would be dropped. Threads come most recently active first: follow hasMore with the cursor until you have them all, and skip any whose only activity is after the period once you read them.
- Everything about a topic: **search-content** with a keyword, narrowed with channelIds, dateFrom and dateTo. It matches words, not meaning, so try the other words people would use ("launch", "release", "ship date"), and follow hasMore with the cursor. A hit can be a thread, a comment in one (threadId tells you which thread) or a message in a conversation (conversationId).
- Decisions people pinned: **load-thread** with pinnedOnly true returns only a thread's pinned comments.

Direct messages and group chats are not channel threads, so **list-threads** leaves them out. **search-content** finds them by keyword, and **load-conversation** reads one.

## 3. Read them

Read each thread with **load-thread**, passing newerThanDate at the start of the period and olderThanDate at the day after it ends, so a long thread returns only the comments in the period. The thread's opening post always comes back too, for context. The reads do not depend on each other, so make them together rather than one at a time.

Pass limit 100. It returns the most recent comments first, so when 100 come back the earliest ones in the period may be missing: say that the summary of that thread covers only its later part.

When there are more threads than you can read, start with those that answer the question, judged by title and latest snippet, then those with the most comments, and say which you left unread.

## 4. Summarise

- Lead with the answer. For a topic: what was decided, by whom and when, or that nothing has been decided. For a recap: the three to five things that matter most.
- Then each thread: its title linked to its threadUrl, a line or two on what happened, the outcome, and any open question with who it is waiting on.
- Report only decisions people actually made. A closed thread means someone closed it, not that it was agreed, and a thread that ended without agreement is still open.
- Name who said what, and quote only where the exact words matter.
- End with what you covered: the channels, the dates and how many threads, and anything you did not read.
`,
    },
}
