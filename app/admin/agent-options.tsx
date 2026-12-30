import type { CouponAgent } from '../../src/agents.ts';

// The agents in a drop list, grouped by their team leader.
export default function AgentOptions({ agents }: { agents: CouponAgent[] }) {
  return [...new Set(agents.map(({ leader }) => leader))].map((leader) => <optgroup key={leader} label={leader}>
    {agents.filter((agent) => agent.leader === leader).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
  </optgroup>);
}
