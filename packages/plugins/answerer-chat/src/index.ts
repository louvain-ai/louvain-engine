/**
 * `@louvain/answerer-chat`: the open tool-calling `agent` answerer plugin, the `Model` contract it runs over, and
 * `chatCompletions` for any OpenAI-compatible `POST {baseUrl}/chat/completions` endpoint.
 */
export { agent } from "./agent.js";
export { chatCompletions } from "./chat-completions.js";
export type { AssistantMessage, Message, Model, ModelEvent, Turn } from "./model.js";
