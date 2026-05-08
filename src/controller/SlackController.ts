import { SocketModeClient } from '@slack/socket-mode';
import { WebClient } from '@slack/web-api';
import { AgentManager } from '../agents/AgentManager.js';
import { logDebug, logInfo, logError } from '../utils/logger.js';
import type { RoutingContext } from '../types/index.js';

export interface SlackControllerOptions {
  appToken: string;
  botToken: string;
  agentManager: AgentManager;
  mentionPatterns?: RegExp[];
  ackReaction?: string;
}

interface SlackMessageEvent {
  channel: string;
  user?: string;
  text?: string;
  ts: string;
  thread_ts?: string;
  isBot?: boolean;
  channel_type?: 'im' | 'channel' | 'group' | 'mpim';
  subtype?: string;
}

export class SlackController {
  private socketClient: SocketModeClient;
  private webClient: WebClient;
  private agentManager: AgentManager;
  private ackReaction: string;
  private isRunning = false;

  constructor(options: SlackControllerOptions) {
    this.agentManager = options.agentManager;
    this.ackReaction = options.ackReaction ?? 'eyes';

    this.socketClient = new SocketModeClient({
      appToken: options.appToken,
    });

    this.webClient = new WebClient(options.botToken);

    this.setupEventHandlers();
  }

  /**
   * Start the Slack Socket Mode connection
   */
  async start(): Promise<void> {
    logInfo('Starting Slack Socket Mode connection');
    await this.socketClient.start();
    this.isRunning = true;
    logInfo('Slack Socket Mode connected');
  }

  /**
   * Stop the connection
   */
  async stop(): Promise<void> {
    if (this.isRunning) {
      logInfo('Stopping Slack Socket Mode');
      await this.socketClient.disconnect();
      this.isRunning = false;
    }
  }

  /**
   * Set up event handlers
   */
  private setupEventHandlers(): void {
    // Listen for all events and filter for messages
    this.socketClient.on('message', async (message: unknown) => {
      const msg = message as SlackMessageEvent;
      if (this.shouldProcessMessage(msg)) {
        await this.handleMessageEvent(msg);
      }
    });
  }

  /**
   * Check if message should be processed
   */
  private shouldProcessMessage(message: SlackMessageEvent): boolean {
    if (message.isBot) return false;
    if (message.subtype === 'bot_message') return false;
    if (!message.text) return false;
    return true;
  }

  /**
   * Handle incoming message
   */
  private async handleMessageEvent(message: SlackMessageEvent): Promise<void> {
    const channelId = message.channel;
    const userId = message.user ?? 'unknown';
    const text = this.cleanMessageText(message.text ?? '');
    const threadTs = message.thread_ts;

    if (!text) return;

    logDebug('Processing message', { channelId, userId, text: text.substring(0, 50) });

    const context: RoutingContext = {
      channelId,
      userId,
      threadTs,
      agentName: '',
      sessionId: `slack:${channelId}:${threadTs ?? 'root'}`,
    };

    try {
      const response = await this.agentManager.routeMessage(context, text);
      await this.postMessage(channelId, response, threadTs);
    } catch (error) {
      logError('Error routing message', { error: String(error), channelId });
      await this.postMessage(channelId, 'Sorry, I encountered an error processing your request.', threadTs);
    }
  }

  /**
   * Clean message text (remove mentions, etc)
   */
  private cleanMessageText(text: string): string {
    return text
      .replace(/<@[A-Z0-9]+>/g, '')
      .replace(/<!channel>|<!group>|<!everyone>/gi, '')
      .replace(/<[^>]*>/g, '')
      .trim();
  }

  /**
   * Post message to Slack
   */
  private async postMessage(channelId: string, text: string, threadTs?: string): Promise<void> {
    const chunks = this.chunkText(text, 4000);

    for (const chunk of chunks) {
      try {
        await this.webClient.chat.postMessage({
          channel: channelId,
          text: chunk,
          ...(threadTs && { thread_ts: threadTs }),
        });
      } catch (error) {
        logError('Failed to post message', { error: String(error) });
      }
    }
  }

  /**
   * Chunk text for Slack limits
   */
  private chunkText(text: string, limit: number): string[] {
    const chunks: string[] = [];
    let remaining = text;

    while (remaining.length > limit) {
      let splitPoint = remaining.lastIndexOf('\n', limit);
      if (splitPoint === -1) splitPoint = remaining.lastIndexOf('. ', limit);
      if (splitPoint === -1) splitPoint = limit;

      chunks.push(remaining.slice(0, splitPoint));
      remaining = remaining.slice(splitPoint).trim();
    }

    if (remaining) chunks.push(remaining);
    return chunks;
  }
}