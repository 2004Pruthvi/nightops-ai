import { ArrowDownRight, ArrowRight, CornerDownLeft } from 'lucide-react';
import type { AgentsView } from '../api/types.js';
import { StatusBadge } from './StatusBadge.js';

interface AgentPipelineProps {
  agents: AgentsView['agents'];
  selected: string | undefined;
  onSelect: (id: string) => void;
  traced?: ReadonlySet<string>;
}

export function AgentPipeline({ agents, selected, onSelect, traced }: Readonly<AgentPipelineProps>) {
  if (!agents.length) return <p className="muted">No agents recorded.</p>;
  const has = (id: string) => agents.some(({ agentId }) => agentId === id);
  return <div className="agent-pipeline">
    <ol className="pipeline" aria-label="Five-agent workflow">
      {agents.map(({ agentId, displayName, operationalState }, index) => {
        const included = traced?.has(agentId) ?? false;
        return <li key={agentId}>
          <button className="pipeline-node" type="button" data-agent={agentId} data-state={operationalState.toLowerCase()} data-traced={included || undefined}
            aria-pressed={selected === agentId} onClick={() => { onSelect(agentId); }}>
            <span>{displayName}</span><StatusBadge status={operationalState} />
            {included && <span className="sr-only">Included in incident trace</span>}
          </button>
          {index < agents.length - 1 && <ArrowRight size={16} className="pipeline-arrow" aria-hidden="true" />}
        </li>;
      })}
    </ol>
    <div className="pipeline-branches">
      {has('quality-guardian') && has('repair-engineer') && <p className="loop pipeline-retry">
        <CornerDownLeft size={16} aria-hidden="true" /> Quality Guardian → Repair Engineer on retry
      </p>}
      {has('investigator') && <p className="loop pipeline-escalation">
        <ArrowDownRight size={16} aria-hidden="true" /> Investigator → Escalation when not eligible for repair
      </p>}
    </div>
  </div>;
}
