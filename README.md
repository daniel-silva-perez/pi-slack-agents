# pi-slack-agents

Multi-agent system with Slack Socket Mode and pi agents using the mailbox pattern for inter-agent communication.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Controller (Node.js)                                       │
│  ┌───────────────────────────────────────────────────────┐   │
│  │  Slack Socket Mode ←→ AgentManager ←→ MailboxStore   │   │
│  └───────────────────────────────────────────────────────┘   │
│         │                    ▲         ▲                    │
│    spawn│              enqueue│         │wait                 │
│         ▼                    │         │                     │
│  ┌──────┴──────┐  ┌──────────┴───┐     │                     │
│  │ pi --rpc   │  │  Redis       │◄─────┘                     │
│  │ (agent-1)  │  │  (mailboxes) │                             │
│  └────────────┘  └──────────────┘                             │
│  ┌────────────┐  ┌──────────────┐                             │
│  │ pi --rpc   │  │              │                             │
│  │ (agent-2)  │  │              │                             │
│  └────────────┘  └──────────────┘                             │
└─────────────────────────────────────────────────────────────┘
```

## Features

- **Slack Socket Mode** - Long-lived WebSocket connection, no public webhooks needed
- **Mailbox Pattern** - Each agent has isolated context, communication via messages
- **RPC Isolation** - Each agent runs in its own process, crash isolated
- **Call Other Agents** - Tool to send messages between agents with correlation/reply

## Quick Start

### 1. Prerequisites

- Node.js 20+
- Redis (for mailbox store)
- Slack App with Socket Mode enabled

### 2. Install

```bash
npm install
```

### 3. Configure Slack

Create a Slack App and enable:
- **Socket Mode** (with App Token)
- **Bot Token** with scopes:
  - `chat:write`
  - `channels:history`
  - `channels:read`
  - `im:history`
  - `im:read`
  - `app_mentions:read`
  - `reactions:read`
  - `reactions:write`

### 4. Set Environment Variables

```bash
export SLACK_APP_TOKEN=xapp-...
export SLACK_BOT_TOKEN=xoxb-...
export MAILBOX_REDIS_URL=redis://localhost:6379

# Optional: Agent configs
export AGENT_NAMES=researcher,coder
export AGENT_RESEARCHER_SYSTEM_PROMPT="You are a research specialist..."
export AGENT_CODER_SYSTEM_PROMPT="You are an expert programmer..."
```

### 5. Install the call_agent Extension

For agents to call each other, install the extension in pi:

```bash
# Create extension directory
mkdir -p ~/.pi/agent/extensions

# Copy the extension
cp src/extensions/call-agent.ts ~/.pi/agent/extensions/
```

Or use the inline factory pattern in your pi config:

```typescript
// In your pi extensions
import { callAgentExtension } from './path/to/call-agent.js';
```

### 6. Start

```bash
npm run dev
```

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `SLACK_APP_TOKEN` | Slack App Token (xapp-...) | Required |
| `SLACK_BOT_TOKEN` | Slack Bot Token (xoxb-...) | Required |
| `MAILBOX_REDIS_URL` | Redis connection URL | `redis://localhost:6379` |
| `MAILBOX_TIMEOUT_MS` | Default agent call timeout | `30000` |
| `SESSIONS_DIR` | Where to store session files | `./sessions` |
| `LOG_LEVEL` | Logging level | `info` (dev: `debug`) |

### JSON Config File

```json
{
  "agents": {
    "researcher": {
      "name": "researcher",
      "description": "Research specialist",
      "systemPrompt": "You are a research specialist who finds and summarizes information.",
      "tools": ["web-search", "read"]
    },
    "coder": {
      "name": "coder",
      "description": "Programming expert",
      "systemPrompt": "You are an expert programmer who writes clean, efficient code."
    }
  },
  "slack": {
    "enabled": true,
    "mode": "socket",
    "ackReaction": "eyes",
    "replyToMode": "off",
    "textChunkLimit": 4000
  },
  "mailbox": {
    "redisUrl": "redis://localhost:6379",
    "defaultTimeoutMs": 30000
  },
  "sessionsDir": "./sessions"
}
```

## Inter-Agent Communication

Agents can call each other using the `call_agent` tool:

```
User: What's the weather in Tokyo?

Agent (router):
<tool_call>
{
  "name": "call_agent",
  "targetAgent": "researcher",
  "message": "What is the current weather in Tokyo, Japan?"
}
</tool_call>

Result from researcher: "The weather in Tokyo is sunny, 22°C..."
```

### How It Works

1. Agent A calls `call_agent` tool with target agent name and message
2. Extension enqueues message to Redis mailbox for Agent B
3. Agent B's polling loop picks up the message
4. Agent B processes and sends reply to Agent A's mailbox
5. Agent A waits for reply (with timeout)
6. Response returned to Agent A as tool result

## Development

```bash
# Install dependencies
npm install

# Type check
npm run build

# Run with tsx (development)
npm run dev

# Run with tsx (production)
npm start

# Start just an agent for testing
npm run agent
```

## Project Structure

```
pi-slack-agents/
├── src/
│   ├── index.ts           # Main entry point
│   ├── config/            # Configuration loading
│   │   ├── schema.ts      # Zod schemas
│   │   └── loader.ts      # Config file/env loading
│   ├── controller/
│   │   └── SlackController.ts  # Slack Socket Mode handler
│   ├── agents/
│   │   ├── RpcClient.ts   # pi RPC client wrapper
│   │   └── AgentManager.ts    # Agent lifecycle & routing
│   ├── mailbox/
│   │   └── MailboxStore.ts    # Redis-based mailbox
│   ├── extensions/
│   │   └── call-agent.ts  # Pi extension for agent calls
│   ├── types/
│   │   └── index.ts       # TypeScript types
│   └── utils/
│       └── logger.ts     # Pino logger
├── package.json
└── tsconfig.json
```

## License

MIT