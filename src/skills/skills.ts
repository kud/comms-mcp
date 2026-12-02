import { createSkillsRegistrar, type McpSkill } from '@todoist/mcp-core/skills'
import { catchUp } from './catch-up.js'
import { findAndSummarise } from './find-and-summarise.js'
import { postAMessage } from './post-a-message.js'

/**
 * Every skill the server serves: workflows a client loads only when a task calls for them, so they
 * can be spelled out in full without adding to every request the way the instructions do. Only
 * some clients load skills, so routing and safety rules stay in the instructions and the tool
 * descriptions.
 */
export const registeredSkills: readonly McpSkill[] = [catchUp, postAMessage, findAndSummarise]

/**
 * Serves the skills on a server, before it connects. The skills change only with a release, so a
 * client may keep them for an hour; private, because the endpoint is authenticated.
 */
export const registerSkills = createSkillsRegistrar(registeredSkills, {
    cacheHint: { ttlMs: 60 * 60 * 1000, cacheScope: 'private' },
})
