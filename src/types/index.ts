export interface AgentConfig {
  name: string;
  description: string;
  systemPrompt?: string;
  tools?: string[];
  sessionDir: string;
}

export interface AgentProcess {
  id: string;
  name: string;
  process: unknown; // ChildProcess placeholder
  inbox: string; // Redis key
  sessionFile: string;
  status: 'starting' | 'ready' | 'busy' | 'error' | 'dead';
  lastActivity: number;
}

export interface MailboxMessage {
  id: string;
  from: string;
  to: string;
  message: string;
  correlationId: string | null;
  timestamp: number;
  replyTo: string | null;
  expiresAt: number;
}

export interface MailboxReply {
  correlationId: string;
  from: string;
  content: string;
  timestamp: number;
}

export interface CallAgentParams {
  targetAgent: string;
  message: string;
  timeout?: number;
}

export interface SlackMessage {
  channel: string;
  user: string;
  text: string;
  ts: string;
  threadTs?: string;
  isBot: boolean;
  channel_type?: 'im' | 'channel' | 'group' | 'mpim';
}

export interface RoutingContext {
  channelId: string;
  userId: string;
  threadTs?: string;
  agentName: string;
  sessionId: string;
}

export interface AgentResponse {
  success: boolean;
  content?: string;
  error?: string;
}

// RPC protocol types
export type RpcCommand =
  | { type: 'prompt'; message: string }
  | { type: 'abort' }
  | { type: 'get_state' }
  | { type: 'set_model'; provider: string; modelId: string };

export type RpcEvent =
  | { type: 'agent_start' }
  | { type: 'agent_end'; messages: unknown[] }
  | { type: 'message_update'; assistantMessageEvent: { type: string; delta?: string } }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string }
  | { type: 'tool_execution_end'; toolCallId: string; result: unknown }
  | { type: 'error'; error: string };

export type RpcResponse =
  | { type: 'response'; command: string; success: boolean; data?: unknown; error?: string }
  | { type: 'extension_ui_request'; id: string; method: string; params: unknown }
  | { type: 'extension_ui_response'; id: string; value?: unknown; confirmed?: boolean; cancelled?: boolean };