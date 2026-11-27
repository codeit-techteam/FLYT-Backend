import { describe, expect, it } from 'vitest';
import { SafetyOperatorStatus } from '@prisma/client';
import {
  ASSIGNABLE_OPERATOR_STATUSES,
  BLOCKED_OPERATOR_STATUSES,
  toOperatorDto,
} from '../../src/modules/safety-assistance/operator-workforce';

describe('operator workforce constants', () => {
  it('only AVAILABLE is assignable for new assistance requests', () => {
    expect(ASSIGNABLE_OPERATOR_STATUSES).toEqual([SafetyOperatorStatus.AVAILABLE]);
  });

  it('blocks suspended, training, break, offline, busy, and inactive', () => {
    expect(BLOCKED_OPERATOR_STATUSES).toContain(SafetyOperatorStatus.SUSPENDED);
    expect(BLOCKED_OPERATOR_STATUSES).toContain(SafetyOperatorStatus.TRAINING);
    expect(BLOCKED_OPERATOR_STATUSES).toContain(SafetyOperatorStatus.ON_BREAK);
    expect(BLOCKED_OPERATOR_STATUSES).toContain(SafetyOperatorStatus.OFFLINE);
    expect(BLOCKED_OPERATOR_STATUSES).toContain(SafetyOperatorStatus.BUSY);
    expect(BLOCKED_OPERATOR_STATUSES).toContain(SafetyOperatorStatus.INACTIVE);
  });

  it('maps operator DTO with capacity remaining', () => {
    const dto = toOperatorDto(
      {
        id: '00000000-0000-0000-0000-000000000001',
        userId: '00000000-0000-0000-0000-000000000002',
        operatorCode: 'OP-TEST01',
        displayName: 'Test Op',
        phone: '+919876543210',
        avatarUrl: null,
        operatorStatus: SafetyOperatorStatus.AVAILABLE,
        isAvailable: true,
        maxConcurrentSessions: 3,
        activeSessionId: null,
        lastActiveAt: null,
      },
      { activeSessionCount: 1, sessionsToday: 4, avgResponseSeconds: 12, performanceScore: 80 },
    );

    expect(dto.remainingCapacity).toBe(2);
    expect(dto.activeSessionCount).toBe(1);
    expect(dto.operatorCode).toBe('OP-TEST01');
    expect(dto.sessionsToday).toBe(4);
    expect(dto.performanceScore).toBe(80);
  });

  it('generates operator code from id when missing', () => {
    const dto = toOperatorDto({
      id: 'abcdef12-3456-7890-abcd-ef1234567890',
      userId: '00000000-0000-0000-0000-000000000002',
      displayName: 'Code Gen',
      phone: '+919876543210',
      avatarUrl: null,
      operatorStatus: SafetyOperatorStatus.OFFLINE,
      isAvailable: false,
      maxConcurrentSessions: 1,
      activeSessionId: null,
      lastActiveAt: null,
    });
    expect(dto.operatorCode).toBe('OP-ABCDEF');
  });
});

describe('performance metric formulas', () => {
  it('defines completion rate as completed / accepted', () => {
    const accepted = 10;
    const completed = 8;
    const completionRate = Math.round((completed / accepted) * 1000) / 10;
    expect(completionRate).toBe(80);
  });

  it('defines missed rate as missed / assigned', () => {
    const assigned = 20;
    const missed = 2;
    const missedRate = Math.round((missed / assigned) * 1000) / 10;
    expect(missedRate).toBe(10);
  });
});
