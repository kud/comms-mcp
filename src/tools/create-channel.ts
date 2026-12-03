import { z } from 'zod'
import type { CommsTool } from '../comms-tool.js'
import { type CreateChannelOutput, CreateChannelOutputSchema } from '../utils/output-schemas.js'
import { ToolNames } from '../utils/tool-names.js'
import {
    ChannelColorSchema,
    ChannelIconSchema,
    getChannelMutationData,
    getChannelMutationText,
} from './channel-output.js'

const ArgsSchema = {
    workspaceId: z.number().describe('The workspace ID where the channel should be created.'),
    name: z.string().min(1).describe('The channel name.'),
    description: z.string().optional().describe('Optional channel description.'),
    public: z
        .boolean()
        .optional()
        .describe('Whether the channel is public. Defaults to false (private) when omitted.'),
    userIds: z
        .array(z.number())
        .optional()
        .describe('Optional numeric user IDs to add to the channel when it is created.'),
    color: ChannelColorSchema.optional().describe(
        'Optional color index, as list-channels returns it.',
    ),
    icon: ChannelIconSchema.optional().describe(
        'Optional icon index, as list-channels returns it.',
    ),
}

const createChannel = {
    name: ToolNames.CREATE_CHANNEL,
    description:
        'Create a channel in a workspace. Requires a workspace ID and channel name. Optionally set description, visibility, color, icon, and initial user IDs.',
    parameters: ArgsSchema,
    outputSchema: CreateChannelOutputSchema.shape,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    async execute(args, client) {
        const { workspaceId, name, description, public: isPublic, userIds, color, icon } = args

        const channel = await client.channels.createChannel({
            workspaceId,
            name,
            ...(description !== undefined ? { description } : {}),
            ...(isPublic !== undefined ? { public: isPublic } : {}),
            ...(userIds !== undefined ? { userIds } : {}),
            ...(color !== undefined ? { color } : {}),
            ...(icon !== undefined ? { icon } : {}),
        })

        const structuredContent: CreateChannelOutput = {
            type: 'create_channel_result',
            success: true,
            ...getChannelMutationData(channel),
        }

        return {
            textContent: getChannelMutationText('Channel Created', channel),
            structuredContent,
        }
    },
} satisfies CommsTool<typeof ArgsSchema, typeof CreateChannelOutputSchema.shape>

export { createChannel }
