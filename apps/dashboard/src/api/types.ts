import type { AgentsView, IncidentDetails, MorningReportView, Overview, RecoveryView } from '../../../api/src/index.js';
import type { EvidencePassport, RunEventRecord } from '@nightops/shared';

export type { AgentsView, EvidencePassport, IncidentDetails, MorningReportView, Overview, RecoveryView, RunEventRecord };
export type ControlAction = 'pause' | 'resume' | 'stop';
export type ApprovalStatus = EvidencePassport['nextDeveloperAction']['humanApprovalStatus'];
export type Connection = 'connecting' | 'live' | 'reconnecting' | 'offline';
