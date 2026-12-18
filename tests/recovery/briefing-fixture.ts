import { join } from 'node:path';
import { scriptedModel, type ScriptedTurn } from '@future-agi/omega-core/testing';
import type { NightOpsLessonMemory, OmegaWorkflowStores } from '@nightops/persistence';
import { NightOpsPipelineCoordinator, NightOpsRecoveryCoordinator, NightOpsShiftScheduler,
  NightOpsTriageCoordinator, type RemediationOptions } from '@nightops/workflows';

const tool = (name: string): ScriptedTurn => ({ toolCalls: [{ name, id: name, arguments: {} }] });

export function briefingModel(finish: ScriptedTurn = '{"status":"ARTIFACTS_WRITTEN"}') {
  return scriptedModel({ id: 'brief-test', turns: [tool('db_list_shift_records'), tool('memory_store_lesson'), tool('report_write_artifacts'), finish] });
}

export function closeShift(options: RemediationOptions, stores: OmegaWorkflowStores, root: string, memory: NightOpsLessonMemory,
  morningBriefingModel: ReturnType<typeof briefingModel>) {
  const { database, runsDir } = options;
  const reportsDir = join(root, 'reports');
  const unused = (id: string) => scriptedModel({ id: `${id}-test`, turns: [new Error(`${id} must not run during closeout`)] });
  const triage = { database, stores, runsDir, memory, sentinelModel: unused('sentinel'), investigatorModel: unused('investigator') };
  const recovery = new NightOpsRecoveryCoordinator(options, new NightOpsTriageCoordinator(triage));
  const pipeline = new NightOpsPipelineCoordinator({ ...triage, reportsDir, remediation: options,
    repairEngineerModel: unused('repair'), qualityGuardianModel: unused('quality'), morningBriefingModel });
  return new NightOpsShiftScheduler({ database, stores, runsDir, reportsDir, closeoutOnly: true,
    discover: () => { throw new Error('Closeout must not discover new failures'); },
    reconcile: (runId, signal) => recovery.reconcileAndResumeIncidents(runId, signal),
    runPipeline: (runId, failures, signal) => pipeline.runCycle(runId, failures, signal),
  }).run();
}
