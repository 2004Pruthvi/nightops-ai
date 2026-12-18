import type { AgentsView, DemoScenario, DemoState, IncidentDetails, IntegrationsStatus, MorningReportView, Overview,
  RecoveryView, ReplayRun, ReplayRunBundle, ShiftControl } from '../../../api/src/index.js';
import type { EvidencePassport, RunEventRecord } from '@nightops/shared';

export type { AgentsView, DemoScenario, DemoState, EvidencePassport, IncidentDetails, IntegrationsStatus, MorningReportView,
  Overview, RecoveryView, ReplayRun, ReplayRunBundle, RunEventRecord, ShiftControl };
export type DashboardMode = 'LIVE' | 'REPLAY' | 'DEMO';
export interface DashboardData {
  overview?: Overview | undefined;
  agents?: AgentsView | undefined;
  incidents?: IncidentDetails[] | undefined;
  recovery?: RecoveryView | undefined;
  report?: MorningReportView | undefined;
}
export type ControlAction = 'pause' | 'resume' | 'stop';
export type ApprovalStatus = EvidencePassport['nextDeveloperAction']['humanApprovalStatus'];
export type Connection = 'connecting' | 'live' | 'reconnecting' | 'offline';
