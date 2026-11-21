/**
 * The worker's single next step for an active job (TSK-PAYMENT-WORKER-UX-001, P3).
 * The dashboard leads with this so the next action is unmistakable, instead of a raw status.
 */
export interface NextJobAction {
  /** Short imperative used as the card title ("Next: …") and the button label. */
  label: string;
  /** One supporting sentence. */
  hint: string;
}

export function nextJobAction(assignmentStatus: string | null | undefined): NextJobAction {
  switch (assignmentStatus) {
    case "ASSIGNED":
    case "ACCEPTED":
      return { label: "Start trip", hint: "Tap when you leave for the customer's home." };
    case "EN_ROUTE":
      return { label: "Mark arrived", hint: "Tap when you reach the customer's door." };
    case "ARRIVED":
      return { label: "Start service", hint: "Ask the customer for the 4-digit start code." };
    case "IN_PROGRESS":
      return { label: "Finish service", hint: "When you're done, ask for the 4-digit end code." };
    case "COMPLETION_REQUESTED":
      return { label: "View job", hint: "Waiting for the customer to confirm the visit is complete." };
    default:
      return { label: "View job", hint: "Open the job for details." };
  }
}
