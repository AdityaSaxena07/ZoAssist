import type { AssignmentStatus } from "../types/index.js";

/**
 * Assignment status transition table.
 * Only valid "next" states are listed for each "current" state.
 * Terminal states (COMPLETED, REJECTED, CANCELLED) have empty arrays.
 */
export const ASSIGNMENT_TRANSITIONS: Record<AssignmentStatus, AssignmentStatus[]> = {
  ASSIGNED: ["ACCEPTED", "REJECTED", "CANCELLED"],
  ACCEPTED: ["EN_ROUTE", "CANCELLED"],
  EN_ROUTE: ["ARRIVED", "CANCELLED"],
  ARRIVED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETION_REQUESTED", "CANCELLED"],
  COMPLETION_REQUESTED: ["COMPLETED"],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

/**
 * Returns true if transitioning from `current` to `next` is a permitted move.
 */
export function canTransition(current: AssignmentStatus, next: AssignmentStatus): boolean {
  return ASSIGNMENT_TRANSITIONS[current]?.includes(next) ?? false;
}

/**
 * Returns all valid next states for a given current state.
 */
export function validNextStates(current: AssignmentStatus): AssignmentStatus[] {
  return ASSIGNMENT_TRANSITIONS[current] ?? [];
}

/**
 * Returns true if the assignment has reached a terminal state.
 */
export function isTerminalState(status: AssignmentStatus): boolean {
  return ASSIGNMENT_TRANSITIONS[status]?.length === 0;
}
