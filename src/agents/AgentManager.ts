import { EventEmitter } from 'events';
import { RpcClient } from './RpcClient.js';
import { MailboxStore } from '../mailbox/MailboxStore.js';
import { logInfo, logError, logWarn, logDebug } from '../utils/logger.js';
import type { AgentConfig, AgentProcess, RoutingContext } from '../types/index.js';

interface AgentWithClient extends AgentProcess {
  client: RpcClient;
}

export class AgentManager extends EventEmitter {
  private agents = new Map<string, AgentWithClient>();
  private mailbox: MailboxStore;
  private routingTable = new Map<string, string>(); // channel -> agent

  constructor(mailbox: MailboxStore) {
    super();
    this.mailbox = mailbox;
    
    // Start mailbox polling for each agent
    this.startMailboxPolling();
  }

  /**
   * Register a new agent
   */
  async registerAgent(config: AgentConfig): Promise<void> {
    if (this.agents.has(config.name)) {
      logWarn(`Agent ${config.name} already registered, skipping`);
      return;
    }

    const id = `agent-${config.name}-${Date.now()}`;
    
    // Create RPC client
    const client = new RpcClient({
      agentName: config.name,
      env: {
        PI_SYSTEM_PROMPT: config.systemPrompt ?? '',
        PI_SESSION_DIR: config.sessionDir,
      },
    });

    // Handle agent events
    client.on('agent_start', () => {
      this.updateStatus(config.name, 'busy');
    });

    client.on('agent_end', () => {
      this.updateStatus(config.name, 'ready');
      this.emit('agent:finished', { agentName: config.name });
    });

    client.on('error', (error: Error) => {
      logError(`Agent ${config.name} error`, { error: String(error) });
      this.updateStatus(config.name, 'error');
    });

    client.on('exit', () => {
      this.updateStatus(config.name, 'dead');
      this.emit('agent:exit', { agentName: config.name });
    });

    try {
      await client.start();
      
      const agent: AgentWithClient = {
        id,
        name: config.name,
        process: null as unknown as AgentProcess['process'],
        inbox: `mailbox:${config.name}:inbox`,
        sessionFile: `${config.sessionDir}/session.jsonl`,
        status: 'ready',
        lastActivity: Date.now(),
        client,
      };
      
      this.agents.set(config.name, agent);
      this.emit('agent:registered', { name: config.name });
      logInfo(`Registered agent ${config.name}`);
    } catch (error) {
      logError(`Failed to register agent ${config.name}`, { error: String(error) });
      throw error;
    }
  }

  /**
   * Get agent by name
   */
  getAgent(name: string): AgentProcess | undefined {
    return this.agents.get(name);
  }

  /**
   * Get or create agent for a channel
   */
  async getAgentForChannel(channelId: string, preferredAgent?: string): Promise<string> {
    // Check existing routing
    const existingAgent = this.routingTable.get(channelId);
    if (existingAgent && this.agents.has(existingAgent)) {
      return existingAgent;
    }

    // Use preferred agent or round-robin
    const targetAgent = preferredAgent ?? this.getNextAvailableAgent();
    if (!targetAgent) {
      throw new Error('No agents available');
    }

    this.routingTable.set(channelId, targetAgent);
    return targetAgent;
  }

  /**
   * Route a message to an agent and wait for response
   */
  async routeMessage(
    context: RoutingContext,
    message: string
  ): Promise<string> {
    const agentName = await this.getAgentForChannel(context.channelId, context.agentName);
    const agent = this.agents.get(agentName);
    
    if (!agent) {
      throw new Error(`Agent ${agentName} not found`);
    }

    this.updateStatus(agentName, 'busy');
    agent.lastActivity = Date.now();

    const client = agent.client;
    
    // Build context-aware message
    const fullMessage = this.buildContextMessage(context, message);
    
    // Subscribe to streaming for this prompt
    const chunks: string[] = [];
    
    const onMessageUpdate = (event: { assistantMessageEvent: { delta?: string } }) => {
      if (event.assistantMessageEvent.delta) {
        chunks.push(event.assistantMessageEvent.delta);
      }
    };

    client.on('message_update', onMessageUpdate);

    try {
      await client.prompt(fullMessage);
      
      // Wait for agent to finish
      await new Promise<void>((resolve) => {
        const handler = () => {
          client.off('agent_end', handler);
          resolve();
        };
        client.on('agent_end', handler);
        
        // Timeout after 5 minutes
        setTimeout(() => {
          client.off('agent_end', handler);
          resolve();
        }, 300000);
      });

      return chunks.join('');
    } finally {
      client.off('message_update', onMessageUpdate);
      this.updateStatus(agentName, 'ready');
    }
  }

  /**
   * Call another agent (mailbox send)
   */
  async callAgent(params: {
    from: string;
    to: string;
    message: string;
    correlationId?: string;
    timeoutMs?: number;
  }): Promise<string> {
    const { from, to, message, correlationId, timeoutMs = 30000 } = params;

    // Check if target agent exists
    if (!this.agents.has(to)) {
      throw new Error(`Unknown agent: ${to}`);
    }

    // Enqueue to target mailbox
    const msgId = await this.mailbox.enqueue({
      from,
      to,
      message,
      correlationId: correlationId ?? `call-${Date.now()}`,
      ttlMs: timeoutMs,
    });

    // Wait for reply
    const reply = await this.mailbox.waitForReply(from, correlationId!, timeoutMs);

    if (!reply) {
      throw new Error(`Timeout waiting for reply from ${to}`);
    }

    return reply.content;
  }

  /**
   * Handle inbound mailbox messages for a specific agent
   */
  private startMailboxPolling(): void {
    setInterval(async () => {
      for (const [agentName, agent] of this.agents) {
        if (agent.status !== 'ready') continue;

        try {
          const msg = await this.mailbox.dequeue(agentName, 100);
          
          if (msg) {
            this.updateStatus(agentName, 'busy');
            
            const client = agent.client;
            await client.prompt(`[Message from ${msg.from}]: ${msg.message}`);
            
            // Get the response and send reply
            const chunks: string[] = [];
            client.on('message_update', (event: { assistantMessageEvent: { delta?: string } }) => {
              if (event.assistantMessageEvent.delta) {
                chunks.push(event.assistantMessageEvent.delta);
              }
            });

            await new Promise<void>((resolve) => {
              client.on('agent_end', () => resolve());
              setTimeout(resolve, 30000);
            });

            if (msg.correlationId) {
              await this.mailbox.reply({
                correlationId: msg.correlationId,
                from: agentName,
                content: chunks.join(''),
              });
            }

            this.updateStatus(agentName, 'ready');
          }
        } catch (error) {
          logError(`Error processing mailbox for ${agentName}`, { error: String(error) });
        }
      }
    }, 500);
  }

  /**
   * Build context-aware message
   */
  private buildContextMessage(context: RoutingContext, message: string): string {
    let fullMessage = `Channel: ${context.channelId}\nUser: ${context.userId}\n`;
    
    if (context.threadTs) {
      fullMessage += `Thread: ${context.threadTs}\n`;
    }
    
    fullMessage += `\n${message}`;
    
    return fullMessage;
  }

  /**
   * Get next available agent (round-robin)
   */
  private getNextAvailableAgent(): string | undefined {
    const available = Array.from(this.agents.entries())
      .filter(([, agent]) => agent.status === 'ready')
      .map(([name]) => name);

    if (available.length === 0) return undefined;

    // Simple round-robin: find least recently used
    available.sort((a, b) => {
      const agentA = this.agents.get(a)!;
      const agentB = this.agents.get(b)!;
      return agentA.lastActivity - agentB.lastActivity;
    });

    return available[0];
  }

  /**
   * Update agent status
   */
  private updateStatus(name: string, status: AgentProcess['status']): void {
    const agent = this.agents.get(name);
    if (agent) {
      agent.status = status;
      this.emit('agent:status', { name, status });
    }
  }

  /**
   * Get all agents status
   */
  getStatus(): Record<string, AgentProcess['status']> {
    const status: Record<string, AgentProcess['status']> = {};
    for (const [name, agent] of this.agents) {
      status[name] = agent.status;
    }
    return status;
  }

  /**
   * Stop all agents
   */
  async shutdown(): Promise<void> {
    logInfo('Shutting down all agents');
    
    for (const [name, agent] of this.agents) {
      try {
        agent.client.stop();
      } catch (error) {
        logError(`Error stopping agent ${name}`, { error: String(error) });
      }
    }

    this.agents.clear();
    this.emit('shutdown');
  }
}