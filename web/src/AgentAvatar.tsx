import { ROBOTS } from "./stage/call";
import type { AgentId } from "./stage/debate";

/** A robot's face in a round frame, from the first frame of its sheet. */
export function AgentAvatar({
  id,
  size,
  online,
}: {
  id: AgentId;
  size: number;
  online?: boolean;
}) {
  return (
    <span
      className={`agent-avatar agent-avatar--${id}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <span className="agent-avatar__crop">
        <img src={ROBOTS[id]} alt="" draggable={false} />
      </span>
      {online ? <span className="agent-avatar__dot" /> : null}
    </span>
  );
}
