import type {
  SafetyAssistanceClosedReason,
  SafetyAssistancePriority,
  SafetyAssistanceStatus,
  SafetyCallStatus,
  SafetyOperatorEmploymentType,
  SafetyOperatorShift,
  SafetyOperatorStatus,
} from '@prisma/client';

export const ACTIVE_ASSISTANCE_STATUSES: SafetyAssistanceStatus[] = [
  'REQUESTED',
  'QUEUED',
  'ASSIGNED',
  'CALL_INITIATED',
  'CONNECTED',
  'MONITORING',
  'ESCALATED',
];

export const HISTORY_ASSISTANCE_STATUSES: SafetyAssistanceStatus[] = [
  'COMPLETED',
  'CANCELLED',
  'FAILED',
];

export const ELIGIBLE_RIDE_STATUSES = ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] as const;

export const PRIORITY_RANK: Record<SafetyAssistancePriority, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  NORMAL: 3,
};

export interface SafetyAssistanceSessionDto {
  id: string;
  rideId: string;
  customerId: string;
  pilotId: string | null;
  assignedOperatorId: string | null;
  status: SafetyAssistanceStatus;
  priority: SafetyAssistancePriority;
  requestReason: string | null;
  resolutionNotes: string | null;
  requestedAt: string;
  assignedAt: string | null;
  callInitiatedAt: string | null;
  callConnectedAt: string | null;
  callEndedAt: string | null;
  closedAt: string | null;
  closedReason: SafetyAssistanceClosedReason | null;
  /** Seconds the customer has been waiting (REQUESTED/QUEUED) or waited until assignment. */
  waitingSeconds: number | null;
  /** True when waiting longer than the warn SLA threshold. */
  slaOverdue: boolean;
  /** Linked SOS incident when this session was escalated. */
  linkedIncidentId?: string | null;
  /** Operator city (operational city proxy for history filters). */
  city?: string | null;
  /** Response time: requestedAt → assignedAt (seconds). */
  responseSeconds?: number | null;
  /** Handle duration: assignedAt → closedAt (seconds). */
  handleSeconds?: number | null;
  operator?: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    operatorStatus: SafetyOperatorStatus;
    phone?: string;
    city?: string | null;
  } | null;
  call?: {
    id: string;
    provider: string;
    status: SafetyCallStatus;
    providerCallId: string | null;
    startedAt: string | null;
    connectedAt: string | null;
    endedAt: string | null;
    durationSeconds: number | null;
    failureReason: string | null;
    isProductionVoice: boolean;
  } | null;
  ride?: {
    rideNumber: string;
    status: string;
    mode: string;
    pickupAddress: string | null;
    dropAddress: string | null;
    pickupLat: number;
    pickupLng: number;
    dropLat: number;
    dropLng: number;
  };
  customer?: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    phone?: string;
    avatarUrl: string | null;
  };
  pilot?: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    phone?: string;
    vehicle?: {
      make: string | null;
      model: string | null;
      color: string | null;
      plateNumber: string | null;
    } | null;
  } | null;
}

export interface SafetyOperatorDto {
  id: string;
  userId: string;
  operatorCode: string;
  displayName: string;
  phone: string;
  alternatePhone: string | null;
  email: string | null;
  avatarUrl: string | null;
  city: string | null;
  department: string | null;
  roleTitle: string | null;
  team: string | null;
  shift: SafetyOperatorShift | null;
  employmentType: SafetyOperatorEmploymentType | null;
  joiningDate: string | null;
  operatorStatus: SafetyOperatorStatus;
  isAvailable: boolean;
  maxConcurrentSessions: number;
  activeSessionCount: number;
  remainingCapacity: number;
  activeSessionId: string | null;
  lastActiveAt: string | null;
  shiftStartsAt: string | null;
  shiftEndsAt: string | null;
  suspendedAt: string | null;
  suspendedUntil: string | null;
  suspensionReason: string | null;
  canHandleAssistance: boolean;
  canHandleSos: boolean;
  canEscalateIncidents: boolean;
  isSupervisor: boolean;
  supervisorId: string | null;
  sessionsToday: number | null;
  avgResponseSeconds: number | null;
  performanceScore: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface SafetyOperatorDetailDto extends SafetyOperatorDto {
  dateOfBirth: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  supervisor: { id: string; displayName: string; operatorCode: string | null } | null;
  userStatus: string;
  lastLoginAt: string | null;
  performance: SafetyOperatorPerformanceDto;
  recentAudit: SafetyOperatorAuditEventDto[];
}

export interface SafetyOperatorAuditEventDto {
  id: string;
  operatorId: string;
  actorId: string | null;
  action: string;
  previousStatus: string | null;
  newStatus: string | null;
  previousState: unknown;
  newState: unknown;
  reason: string | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface SafetyOperatorPerformanceDto {
  operatorId: string;
  from: string;
  to: string;
  assigned: number;
  accepted: number;
  completed: number;
  escalated: number;
  missed: number;
  completionRate: number | null;
  escalationRate: number | null;
  missedRate: number | null;
  avgResponseSeconds: number | null;
  avgHandleSeconds: number | null;
  seriesByDay: Array<{ date: string; assigned: number; completed: number; escalated: number }>;
}

export interface SafetyOperatorWorkforceStatsDto {
  totalOperators: number;
  activeOperators: number;
  availableOperators: number;
  busyOperators: number;
  offlineOperators: number;
  onBreakOperators: number;
  trainingOperators: number;
  suspendedOperators: number;
  inactiveOperators: number;
  activeAssistanceSessions: number;
  completedSessionsToday: number;
  missedAssistanceRequests: number;
  avgResponseSeconds: number | null;
  capacityUtilization: number;
  byCity: Array<{ city: string; count: number }>;
  byShift: Array<{ shift: SafetyOperatorShift; count: number }>;
}

export interface SafetyOperatorListQuery {
  status?: SafetyOperatorStatus;
  isAvailable?: boolean;
  city?: string;
  shift?: SafetyOperatorShift;
  department?: string;
  hasActiveSession?: boolean;
  joinedFrom?: string;
  joinedTo?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface SafetyOperatorListResult {
  operators: SafetyOperatorDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface UpsertSafetyOperatorInput {
  userId: string;
  displayName: string;
  phone: string;
  alternatePhone?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
  city?: string | null;
  department?: string | null;
  roleTitle?: string | null;
  team?: string | null;
  shift?: SafetyOperatorShift | null;
  employmentType?: SafetyOperatorEmploymentType | null;
  joiningDate?: string | null;
  dateOfBirth?: string | null;
  gender?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  supervisorId?: string | null;
  canHandleAssistance?: boolean;
  canHandleSos?: boolean;
  canEscalateIncidents?: boolean;
  isSupervisor?: boolean;
  isAvailable?: boolean;
  operatorStatus?: SafetyOperatorStatus;
  maxConcurrentSessions?: number;
  shiftStartsAt?: string | null;
  shiftEndsAt?: string | null;
  allowUnsafeCreate?: boolean;
}

export interface UpdateSafetyOperatorStatusInput {
  operatorStatus: SafetyOperatorStatus;
  reason?: string;
  suspendedUntil?: string;
  supervisorOverride?: boolean;
}

export interface SafetyAssistanceEventDto {
  id: string;
  sessionId: string;
  eventType: string;
  actorId: string | null;
  eventMetadata: unknown;
  createdAt: string;
}

export interface SafetyAssistanceStatsDto {
  activeSessions: number;
  waitingRequests: number;
  operatorsAvailable: number;
  operatorsBusy: number;
  connectedCalls: number;
  activeMonitoredRides: number;
  escalatedIncidents: number;
  criticalWaiting: number;
  overdueWaiting: number;
  avgWaitSeconds: number | null;
  longestWaitSeconds: number | null;
  voiceProvider: string;
  voiceProductionReady: boolean;
  voiceEnvironment: 'production' | 'sandbox' | 'development';
  sla: {
    warnSeconds: number;
    alertSeconds: number;
    supervisorSeconds: number;
  };
}

/** Filters for immutable assistance history / investigation queries. */
export interface SafetyAssistanceHistoryFilters {
  status?: SafetyAssistanceStatus;
  /** When true (default for history endpoints), restrict to terminal closed statuses. */
  historyOnly?: boolean;
  /** Include currently ESCALATED sessions in history scope (still investigable). */
  includeEscalated?: boolean;
  priority?: SafetyAssistancePriority;
  operatorId?: string;
  customerId?: string;
  rideId?: string;
  city?: string;
  closedReason?: SafetyAssistanceClosedReason;
  /** Sessions that were escalated to SOS (status, closedReason, or linked incident). */
  escalated?: boolean;
  /** Sessions with at least one REASSIGNED event. */
  reassigned?: boolean;
  q?: string;
  /** Filter by requestedAt (default) or closedAt. */
  dateField?: 'requested' | 'closed';
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
  sortBy?: 'requestedAt' | 'closedAt' | 'assignedAt' | 'status';
  sortDir?: 'asc' | 'desc';
}

export interface SafetyAssistanceHistoryListResult {
  sessions: SafetyAssistanceSessionDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface SafetyAssistanceHistoryStatsDto {
  totalSessions: number;
  completedSessions: number;
  cancelledSessions: number;
  failedSessions: number;
  escalatedSessions: number;
  reassignedSessions: number;
  sessionsToday: number;
  avgResponseSeconds: number | null;
  avgHandleSeconds: number | null;
  from: string;
  to: string;
  previous?: {
    totalSessions: number;
    completedSessions: number;
    cancelledSessions: number;
    failedSessions: number;
    escalatedSessions: number;
    avgResponseSeconds: number | null;
    avgHandleSeconds: number | null;
  };
}

export type SafetyAssistanceNoteType =
  | 'INVESTIGATION'
  | 'FOLLOW_UP'
  | 'OPERATIONAL'
  | 'RESOLUTION'
  | 'GENERAL';

export interface SafetyAssistanceNoteDto {
  id: string;
  sessionId: string;
  noteType: SafetyAssistanceNoteType;
  content: string;
  actorId: string | null;
  createdAt: string;
}

export interface SafetyAssistanceAssignmentHistoryDto {
  previousOperatorId: string | null;
  previousOperatorName: string | null;
  newOperatorId: string | null;
  newOperatorName: string | null;
  reason: string | null;
  changedBy: string | null;
  timestamp: string;
  eventType: string;
}

export interface SafetyAssistanceInvestigationDto {
  session: SafetyAssistanceSessionDto;
  timeline: SafetyAssistanceEventDto[];
  notes: SafetyAssistanceNoteDto[];
  assignmentHistory: SafetyAssistanceAssignmentHistoryDto[];
  calls: NonNullable<SafetyAssistanceSessionDto['call']>[];
  sosIncident: {
    id: string;
    status: string;
    incidentType: string | null;
    createdAt: string;
    resolvedAt: string | null;
    assignedResponderPilotId: string | null;
  } | null;
  isActive: boolean;
}

export interface VoiceProviderHealthDto {
  provider: string;
  environment: 'production' | 'sandbox' | 'development';
  operational: boolean;
  productionReady: boolean;
  message: string;
  checkedAt: string;
  lastFailure: string | null;
}
