/**
 * An error whose message is written for the model to read. Anything else a tool
 * throws is replaced with a plain "<tool> failed", so a library error never
 * reaches the conversation.
 */
export class ToolError extends Error {}
