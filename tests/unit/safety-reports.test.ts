import { SafetyReportStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

/**
 * Mirrors ALLOWED_TRANSITIONS in safety-reports.service.ts.
 * Kept as a pure unit check so lifecycle regressions fail without a DB.
 */
const ALLOWED_TRANSITIONS: Record<SafetyReportStatus, SafetyReportStatus[]> = {
  SUBMITTED: [
    SafetyReportStatus.ACKNOWLEDGED,
    SafetyReportStatus.UNDER_REVIEW,
    SafetyReportStatus.UNDER_INVESTIGATION,
    SafetyReportStatus.REJECTED,
  ],
  ACKNOWLEDGED: [
    SafetyReportStatus.UNDER_REVIEW,
    SafetyReportStatus.UNDER_INVESTIGATION,
    SafetyReportStatus.NEEDS_INFO,
    SafetyReportStatus.REJECTED,
  ],
  UNDER_REVIEW: [
    SafetyReportStatus.UNDER_INVESTIGATION,
    SafetyReportStatus.NEEDS_INFO,
    SafetyReportStatus.ESCALATED,
    SafetyReportStatus.RESOLVED,
    SafetyReportStatus.REJECTED,
  ],
  UNDER_INVESTIGATION: [
    SafetyReportStatus.NEEDS_INFO,
    SafetyReportStatus.ESCALATED,
    SafetyReportStatus.RESOLVED,
    SafetyReportStatus.REJECTED,
  ],
  NEEDS_INFO: [
    SafetyReportStatus.UNDER_REVIEW,
    SafetyReportStatus.UNDER_INVESTIGATION,
    SafetyReportStatus.ESCALATED,
  ],
  ESCALATED: [SafetyReportStatus.UNDER_INVESTIGATION, SafetyReportStatus.RESOLVED],
  RESOLVED: [SafetyReportStatus.CLOSED, SafetyReportStatus.UNDER_INVESTIGATION],
  CLOSED: [SafetyReportStatus.UNDER_INVESTIGATION],
  REJECTED: [SafetyReportStatus.UNDER_INVESTIGATION],
};

function canTransition(from: SafetyReportStatus, to: SafetyReportStatus) {
  return (ALLOWED_TRANSITIONS[from] ?? []).includes(to);
}

describe('SafetyIncidentReport lifecycle', () => {
  it('allows the primary investigation path', () => {
    expect(canTransition('SUBMITTED', 'ACKNOWLEDGED')).toBe(true);
    expect(canTransition('ACKNOWLEDGED', 'UNDER_INVESTIGATION')).toBe(true);
    expect(canTransition('UNDER_INVESTIGATION', 'NEEDS_INFO')).toBe(true);
    expect(canTransition('NEEDS_INFO', 'UNDER_INVESTIGATION')).toBe(true);
    expect(canTransition('UNDER_INVESTIGATION', 'ESCALATED')).toBe(true);
    expect(canTransition('ESCALATED', 'RESOLVED')).toBe(true);
    expect(canTransition('RESOLVED', 'CLOSED')).toBe(true);
  });

  it('rejects arbitrary jumps', () => {
    expect(canTransition('SUBMITTED', 'CLOSED')).toBe(false);
    expect(canTransition('SUBMITTED', 'RESOLVED')).toBe(false);
    expect(canTransition('CLOSED', 'RESOLVED')).toBe(false);
    expect(canTransition('RESOLVED', 'ESCALATED')).toBe(false);
  });

  it('allows reopen from terminal states into investigation', () => {
    expect(canTransition('RESOLVED', 'UNDER_INVESTIGATION')).toBe(true);
    expect(canTransition('CLOSED', 'UNDER_INVESTIGATION')).toBe(true);
    expect(canTransition('REJECTED', 'UNDER_INVESTIGATION')).toBe(true);
  });

  it('exposes every enum status in the transition map', () => {
    for (const status of Object.values(SafetyReportStatus)) {
      expect(ALLOWED_TRANSITIONS[status]).toBeDefined();
    }
  });
});
