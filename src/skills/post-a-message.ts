import type { McpSkill } from '@todoist/mcp-core/skills'

export const postAMessage: McpSkill = {
    name: 'post-a-message',
    files: {
        'SKILL.md': `---
name: post-a-message
description: Post to Comms in the right place and notify exactly the right people. Covers choosing between a reply in an existing thread, a new channel thread, a direct message or a group chat, resolving people, groups and channels to IDs, writing mentions that render, and deciding who is notified. Use when the user asks to post, announce, share an update, reply, or tell or message a person, group or team in Comms.
---

# Post a message

## 1. Choose where it goes

- An existing discussion: reply in that thread. Find it with **search-content**, which needs a keyword and can be narrowed with channelIds or dates, or in **fetch-inbox**, then post with **reply**, targetType "thread".
- A new topic for a channel: a new thread with **create-thread**, in a channel found with **list-channels**.
- One person: a direct message with **create-conversation**, their user ID as the only recipient. It reuses the direct conversation you already have with them.
- A few people outside a channel: a group chat. **create-conversation** with two or more recipients always starts a new group, so first look for one with exactly those people using **list-conversations** with participantIds, and reply in it with **reply**, targetType "conversation".

When the request fits more than one place ("let the design team know" could be their channel, a group mention or a group chat), ask which.

If the user is in several workspaces (**get-workspaces**) and has not said which, ask.

## 2. Resolve every name to an ID

- People: **get-users** with searchText.
- Groups: **get-groups** with searchText. Pass includeMembers only when you need to know who is in one.
- Channels: **list-channels**.
- Threads to link to: **search-content**.

When a name matches more than one person or nobody, ask. Never guess an ID: the client shows whoever the ID belongs to, so a wrong ID mentions the wrong person.

## 3. Write it

Content is markdown. Mentions and references are links, and anything else renders as plain text:

- Person: \`[Alice](comms-mention://12345)\`
- Group: \`[Design](comms-group-mention://<groupId>)\`
- Channel: \`[#general](comms-channel://<channelId>)\`
- Thread: \`[Q3 planning](comms-thread://<threadId>)\`

Never write \`@Name\`, and never put \`@\` in the label: the client adds it.

A new thread needs a title that says what it is about, such as "Q3 launch moves to 14 October" rather than "Update".

## 4. Decide who is notified

Mentions render but notify no one. Who hears about a post depends on where it goes:

- New thread: with no recipients, groups or notifyAudience, the channel's defaults apply, which is everyone in the channel. To reach fewer people, pass recipients (user IDs) and groups (group IDs), including everyone you mentioned. People in the workspace who have not joined the channel are notified only when listed in recipients.
- Thread reply: with none of those, everyone who has taken part is notified. recipients on its own narrows that to those people, and an empty list notifies nobody, except when the reply closes the thread with threadAction "close", which notifies everyone in it. notifyAudience "channel" or "thread" adds that audience on top.
- Conversation, new or a reply: every participant is notified, and nothing narrows it. A mention of someone outside the conversation notifies nobody, so post somewhere they are part of.

**create-thread** leaves the new thread out of the user's own inbox. Pass displayInInbox true when they want to follow the replies there.

## 5. Confirm, then post

When you wrote the wording, show the draft with where it will go and who will be notified, and post once the user agrees. When the user gave you the words and the place, post them as given.

Once posted, the notifications have gone. **update-object** corrects the text but notifies no one of the change, and **delete-object** removes it for good, so confirm with the user before deleting.

Finish with the link the tool returns.
`,
    },
}
