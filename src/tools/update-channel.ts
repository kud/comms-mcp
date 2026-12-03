import { z } from 'zod'
import type { CommsTool } from '../comms-tool.js'
import { type UpdateChannelOutput, UpdateChannelOutputSchema } from '../utils/output-schemas.js'
import { ToolNames } from '../utils/tool-names.js'
import {
    ChannelColorSchema,
    ChannelIconSchema,
    getChannelMutationData,
    getChannelMutationText,
} from './channel-output.js'

type PartialUpdateChannelArgs = {
    id: string
    name?: string
    description?: string | null
    public?: boolean
    color?: number
    icon?: number
}

const ArgsSchema = {
    channelId: z.string().describe('The channel ID to update.'),
    name: z.string().min(1).optional().describe('Optional new channel name.'),
    description: z
        .string()
        .nullable()
        .optional()
        .describe('Optional new channel description. Pass null to clear the description.'),
    public: z.boolean().optional().describe('Optional visibility update for the channel.'),
    color: ChannelColorSchema.optional().describe(
        'Optional color index, as list-channels returns it.',
    ),
    icon: ChannelIconSchema.optional().describe(
        'Optional icon index, as list-channels returns it.',
    ),
}

const updateChannel = {
    name: ToolNames.UPDATE_CHANNEL,
    description:
        'Update a workspace channel. Pass channelId and at least one of name, description, public, color, or icon. Pass description: null to clear the description.',
    parameters: ArgsSchema,
    outputSchema: UpdateChannelOutputSchema.shape,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    async execute(args, client) {
        const { channelId, name, description, public: isPublic, color, icon } = args

        if (
            name === undefined &&
            description === undefined &&
            isPublic === undefined &&
            color === undefined &&
            icon === undefined
        ) {
            throw new Error(
                'At least one of `name`, `description`, `public`, `color`, or `icon` must be provided.',
            )
        }

        const updateArgs: PartialUpdateChannelArgs = {
            id: channelId,
            ...(name !== undefined ? { name } : {}),
            ...(description !== undefined ? { description } : {}),
            ...(isPublic !== undefined ? { public: isPublic } : {}),
            ...(color !== undefined ? { color } : {}),
            ...(icon !== undefined ? { icon } : {}),
        }

        // The endpoint supports partial updates, but the SDK type currently requires `name`.
        const channel = await client.channels.updateChannel(
            updateArgs as Parameters<typeof client.channels.updateChannel>[0],
        )

        const structuredContent: UpdateChannelOutput = {
            type: 'update_channel_result',
            success: true,
            ...getChannelMutationData(channel),
        }

        return {
            textContent: getChannelMutationText('Channel Updated', channel),
            structuredContent,
        }
    },
} satisfies CommsTool<typeof ArgsSchema, typeof UpdateChannelOutputSchema.shape>

export { updateChannel }
