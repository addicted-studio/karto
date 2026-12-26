import type { Options, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'

/** The Agent SDK's query(), or a scripted stand-in in tests. */
export type ClaudeQuery = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }) => Query | AsyncGenerator<unknown, void>
