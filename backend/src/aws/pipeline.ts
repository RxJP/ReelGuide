import { randomUUID } from 'node:crypto';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import type { PipelineRunner, StartPipelineOptions } from '../store/types.js';

export interface StepFunctionsPipelineOptions {
  stateMachineArn: string;
  region: string;
  client?: SFNClient;
}

export interface PipelineExecutionInput {
  guideId: string;
  baseUrl: string;
  from: 'uploaded' | 'transcribing';
}

export function buildExecutionName(
  guideId: string,
  nowMs: number = Date.now()
): string {
  const safeGuide = guideId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 48);
  const suffix = randomUUID().replace(/-/g, '').slice(0, 8);
  return `${safeGuide}-${nowMs.toString(36)}-${suffix}`.slice(0, 80);
}

/** Starts the Step Functions two-phase processing state machine. */
export class StepFunctionsPipeline implements PipelineRunner {
  private readonly client: SFNClient;

  constructor(private readonly options: StepFunctionsPipelineOptions) {
    if (!options.stateMachineArn) {
      throw new Error('StepFunctionsPipeline requires stateMachineArn');
    }
    this.client =
      options.client ?? new SFNClient({ region: options.region });
  }

  async start(
    guideId: string,
    options: StartPipelineOptions
  ): Promise<void> {
    const input: PipelineExecutionInput = {
      guideId,
      baseUrl: options.baseUrl,
      from: options.from ?? 'uploaded',
    };
    await this.client.send(
      new StartExecutionCommand({
        stateMachineArn: this.options.stateMachineArn,
        name: buildExecutionName(guideId),
        input: JSON.stringify(input),
      })
    );
  }
}
