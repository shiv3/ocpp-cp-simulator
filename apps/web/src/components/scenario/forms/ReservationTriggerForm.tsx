import { HookField } from "./HookField";
import type { NodeFormComponentProps, NodeFormData } from "./types";

export default function ReservationTriggerForm({
  value,
  onChange,
}: NodeFormComponentProps<NodeFormData>) {
  return (
    <div className="space-y-3">
      <HookField value={value} onChange={onChange} />
    </div>
  );
}
