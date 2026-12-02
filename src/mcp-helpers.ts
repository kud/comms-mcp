import type { McpServer } from '@modelcontextprotocol/server'
import type { CommsApi } from '@todoist/comms-sdk'
import { createToolRegistrar } from '@todoist/mcp-core'
import type { AnyCommsTool } from './comms-tool.js'
import { runAsTool } from './usage-tracking.js'

/**
 * Whether to return the structured content directly, vs. in the `content` part of the output.
 *
 * The `structuredContent` part of the output is relatively new in the spec, and it's not yet
 * supported by all clients. This flag controls whether we return the structured content using this
 * new feature of the MCP protocol or not.
 *
 * If `false`, the `structuredContent` is also returned as stringified JSON in one of the `content`
 * parts, ahead of the summary.
 *
 * Eventually we should be able to remove this, and change the code to always work with the
 * structured content returned directly, once most or all MCP clients support it.
 */
const USE_STRUCTURED_CONTENT =
    process.env.USE_STRUCTURED_CONTENT === 'true' || process.env.NODE_ENV === 'test'

/**
 * Whether tools ask the user to confirm over MCP: `delete-object` before it deletes, and
 * `create-thread` and `reply` before they notify everyone in a channel of 10 or more people. Off for
 * now: clients that declare form elicitation don't reliably put the question to the user. Headless
 * and SDK-hosted Claude Code answers `cancel` at once, other clients never answer, and an unattended
 * run has nobody to ask, so each of those could not write at all:
 * https://github.com/todoist/todoist-mcp/issues/822
 *
 * Set it to `true` to ask again. The "confirmations over MCP" tests in `mcp-server.test.ts` pin it
 * off, so they change with it.
 */
const ASK_BEFORE_IRREVERSIBLE_WRITES: boolean = false

function formatError(error: unknown): string {
    return error instanceof Error ? error.message : 'An unknown error occurred'
}

/**
 * Registers Comms tools on an MCP server, bound to one Comms API client.
 *
 * Schema caching, annotations, result shaping and turning a thrown error into an error result
 * come from `@todoist/mcp-core`; its default error log names the tool and never its arguments.
 * Each call runs as its tool (`runAsTool`), so the requests it makes carry the tool's name in
 * their usage-tracking headers.
 */
function registerTools({
    tools,
    server,
    client,
}: {
    tools: readonly AnyCommsTool[]
    server: McpServer
    client: CommsApi
}): void {
    const register = createToolRegistrar<CommsApi>({
        titlePrefix: 'Comms',
        createContext: () => client,
        wrapExecute: (tool, run) => runAsTool(tool.name, run),
        formatError,
        structuredContentAsText: !USE_STRUCTURED_CONTENT,
    })

    for (const tool of tools) {
        register(server, ASK_BEFORE_IRREVERSIBLE_WRITES ? tool : withoutConfirmations(tool))
    }
}

const TOOLS_WITHOUT_CONFIRMATIONS = new WeakMap<AnyCommsTool, AnyCommsTool>()

/**
 * The tool without the `request` it would ask the user through, so it writes as it does for a
 * client that cannot ask.
 *
 * Each tool is wrapped once: mcp-core caches a tool's schemas against the tool object, and a server
 * may be built for every request, so a fresh wrapper each time would rebuild every schema per
 * request.
 */
function withoutConfirmations(tool: AnyCommsTool): AnyCommsTool {
    let wrapped = TOOLS_WITHOUT_CONFIRMATIONS.get(tool)
    if (!wrapped) {
        wrapped = { ...tool, execute: (args, client) => tool.execute(args, client) }
        TOOLS_WITHOUT_CONFIRMATIONS.set(tool, wrapped)
    }
    return wrapped
}

export { registerTools }
