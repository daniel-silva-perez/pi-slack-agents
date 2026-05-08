import { EventEmitter } from 'events';
import { spawn, ChildProcess } from 'child_process';
import { logDebug, logInfo, logError } from '../utils/logger.js';
import type { RpcCommand, RpcEvent, RpcResponse } from '../types/index.js';

export interface RpcClientOptions {
  agentName: string;
  cwd?: string;
  env?: Record<string, string>;
}

export class RpcClient extends EventEmitter {
  private process: ChildProcess | null = null;
  private agentName: string;
  private cwd: string;
  private env: Record<string, string>;
  private connected = false;
  private pendingResponses = new Map<string, {
    resolve: (data: unknown) => void;
    reject: (error: Error) => void;
  }>();

  constructor(options: RpcClientOptions) {
    super();
    this.agentName = options.agentName;
    this.cwd = options.cwd ?? process.cwd();
    this.env = {
      ...process.env,
      PI_AGENT_NAME: this.agentName,
      ...options.env,
    };
  }

  /**
   * Start the pi process
   */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      logInfo(`Starting agent ${this.agentName} with RPC mode`);

      this.process = spawn('pi', ['--mode', 'rpc', '--no-session'], {
        cwd: this.cwd,
        env: this.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      if (!this.process.stdin || !this.process.stdout || !this.process.stderr) {
        reject(new Error('Failed to get process streams'));
        return;
      }

      // Handle stdout (events + responses)
      this.process.stdout.on('data', (data: Buffer) => {
        const lines = data.toString().split('\n').filter(Boolean);
        for (const line of lines) {
          try {
            const msg = JSON.parse(line);
            this.handleMessage(msg);
          } catch (e) {
            logError(`Failed to parse RPC message`, { line });
          }
        }
      });

      // Handle stderr (log/errors)
      this.process.stderr.on('data', (data: Buffer) => {
        const output = data.toString().trim();
        if (output) {
          logDebug(`[${this.agentName}] stderr: ${output}`);
        }
      });

      // Handle exit
      this.process.on('exit', (code, signal) => {
        this.connected = false;
        logInfo(`Agent ${this.agentName} exited`, { code, signal });
        this.emit('exit', { code, signal });
      });

      this.process.on('error', (error) => {
        logError(`Agent ${this.agentName} error`, { error: String(error) });
        this.emit('error', error);
      });

      // Mark as ready after brief delay for startup
      setTimeout(() => {
        this.connected = true;
        logInfo(`Agent ${this.agentName} is ready`);
        resolve();
      }, 500);
    });
  }

  /**
   * Handle incoming messages
   */
  private handleMessage(msg: RpcEvent | RpcResponse) {
    if (msg.type === 'response') {
      // Handle response to a command
      const pending = this.pendingResponses.get(msg.command);
      if (pending) {
        this.pendingResponses.delete(msg.command);
        if (msg.success) {
          pending.resolve(msg.data);
        } else {
          pending.reject(new Error(msg.error ?? 'Unknown error'));
        }
      }
      this.emit('response', msg);
    } else {
      // Forward event to listeners
      this.emit(msg.type, msg);
    }
  }

  /**
   * Send a command and wait for response
   */
  async sendCommand<T = unknown>(cmd: RpcCommand): Promise<T> {
    if (!this.process?.stdin) {
      throw new Error('Process not started');
    }

    return new Promise((resolve, reject) => {
      this.pendingResponses.set(cmd.type, { 
        resolve: resolve as (data: unknown) => void, 
        reject 
      });
      
      try {
        this.process!.stdin!.write(JSON.stringify(cmd) + '\n');
      } catch (error) {
        this.pendingResponses.delete(cmd.type);
        reject(error);
      }

      // Timeout after 60 seconds
      setTimeout(() => {
        if (this.pendingResponses.has(cmd.type)) {
          this.pendingResponses.delete(cmd.type);
          reject(new Error(`Command ${cmd.type} timed out`));
        }
      }, 60000);
    });
  }

  /**
   * Send a prompt to the agent
   */
  async prompt(message: string): Promise<void> {
    await this.sendCommand({ type: 'prompt', message });
  }

  /**
   * Send abort signal
   */
  async abort(): Promise<void> {
    await this.sendCommand({ type: 'abort' });
  }

  /**
   * Get agent state
   */
  async getState(): Promise<unknown> {
    return this.sendCommand({ type: 'get_state' });
  }

  /**
   * Set model
   */
  async setModel(provider: string, modelId: string): Promise<void> {
    await this.sendCommand({ type: 'set_model', provider, modelId });
  }

  /**
   * Stop the agent
   */
  stop(): void {
    if (this.process) {
      this.process.kill();
      this.process = null;
      this.connected = false;
    }
  }

  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.connected && this.process !== null;
  }

  /**
   * Send extension UI response (for dialogs)
   */
  respondToUiRequest(id: string, value?: unknown, confirmed?: boolean, cancelled?: boolean): void {
    const response: RpcResponse = {
      type: 'extension_ui_response',
      id,
      ...(value !== undefined && { value }),
      ...(confirmed !== undefined && { confirmed }),
      ...(cancelled !== undefined && { cancelled }),
    };

    this.process?.stdin?.write(JSON.stringify(response) + '\n');
  }
}