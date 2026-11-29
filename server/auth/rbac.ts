import type { WorkspaceQuotaConfig, WorkspaceRole, WorkspaceUsageSnapshot } from '../../shared/domain';

export type WorkspacePermission =
  | 'workspace:read'
  | 'workspace:manage'
  | 'workspace:delete'
  | 'workspace:transfer_ownership'
  | 'workspace:backup_restore'
  | 'members:manage'
  | 'connections:manage'
  | 'content:write'
  | 'assets:write'
  | 'publishing:execute'
  | 'analytics:read'
  | 'analytics:import'
  | 'comments:moderate'
  | 'audit:read'
  | 'export:workspace';

const ROLE_PERMISSIONS: Record<WorkspaceRole, WorkspacePermission[]> = {
  OWNER: [
    'workspace:read',
    'workspace:manage',
    'workspace:delete',
    'workspace:transfer_ownership',
    'workspace:backup_restore',
    'members:manage',
    'connections:manage',
    'content:write',
    'assets:write',
    'publishing:execute',
    'analytics:read',
    'analytics:import',
    'comments:moderate',
    'audit:read',
    'export:workspace',
  ],
  ADMIN: [
    'workspace:read',
    'workspace:manage',
    'workspace:backup_restore',
    'members:manage',
    'connections:manage',
    'content:write',
    'assets:write',
    'publishing:execute',
    'analytics:read',
    'analytics:import',
    'comments:moderate',
    'audit:read',
    'export:workspace',
  ],
  EDITOR: [
    'workspace:read',
    'content:write',
    'assets:write',
    'publishing:execute',
    'analytics:read',
    'analytics:import',
    'comments:moderate',
  ],
  ANALYST: [
    'workspace:read',
    'analytics:read',
    'analytics:import',
    'audit:read',
  ],
  VIEWER: [
    'workspace:read',
    'analytics:read',
  ],
};

export function hasWorkspacePermission(
  role: WorkspaceRole,
  permission: WorkspacePermission
): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function getPermissionsForRole(role: WorkspaceRole): WorkspacePermission[] {
  return [...(ROLE_PERMISSIONS[role] || [])];
}

/**
 * Authoritative RBAC role-mutation policy (SEC-01):
 * - Only an OWNER may grant, demote, or transfer the OWNER role.
 * - ADMIN may never grant OWNER or modify/remove an existing OWNER.
 * - Users may not change their own role via member role update (prevents self-escalation or lockout).
 */
export function evaluateMemberRoleChange(params: {
  actorRole: WorkspaceRole;
  targetCurrentRole: WorkspaceRole;
  targetNextRole: WorkspaceRole;
  isSelf: boolean;
  ownersCount: number;
}): { allowed: boolean; code?: string; message?: string } {
  const { actorRole, targetCurrentRole, targetNextRole, isSelf, ownersCount } = params;

  if (!hasWorkspacePermission(actorRole, 'members:manage')) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have permission to manage workspace members.',
    };
  }

  if (isSelf) {
    return {
      allowed: false,
      code: 'SELF_ROLE_CHANGE_FORBIDDEN',
      message: 'You cannot change your own workspace role. Use explicit ownership transfer if needed.',
    };
  }

  if (targetNextRole === 'OWNER' && actorRole !== 'OWNER') {
    return {
      allowed: false,
      code: 'OWNER_ONLY_ACTION',
      message: 'Only a workspace OWNER can assign the OWNER role.',
    };
  }

  if (targetCurrentRole === 'OWNER' && actorRole !== 'OWNER') {
    return {
      allowed: false,
      code: 'OWNER_ONLY_ACTION',
      message: 'Only a workspace OWNER can modify or demote another OWNER.',
    };
  }

  if (targetCurrentRole === 'ADMIN' && actorRole !== 'OWNER') {
    return {
      allowed: false,
      code: 'OWNER_ONLY_ACTION',
      message: 'Only a workspace OWNER can modify or demote another ADMIN.',
    };
  }

  if (targetCurrentRole === 'OWNER' && targetNextRole !== 'OWNER' && ownersCount <= 1) {
    return {
      allowed: false,
      code: 'LAST_OWNER_REQUIRED',
      message: 'A workspace must always have at least one OWNER.',
    };
  }

  return { allowed: true };
}

export function evaluateMemberRemoval(params: {
  actorRole: WorkspaceRole;
  targetCurrentRole: WorkspaceRole;
  isSelf: boolean;
  ownersCount: number;
}): { allowed: boolean; code?: string; message?: string } {
  const { actorRole, targetCurrentRole, isSelf, ownersCount } = params;

  if (!hasWorkspacePermission(actorRole, 'members:manage')) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have permission to remove workspace members.',
    };
  }

  if (isSelf && actorRole !== 'OWNER') {
    return {
      allowed: false,
      code: 'SELF_REMOVAL_FORBIDDEN',
      message: 'Admins cannot remove themselves through member management. Ask a workspace OWNER.',
    };
  }

  if (targetCurrentRole === 'OWNER' && actorRole !== 'OWNER') {
    return {
      allowed: false,
      code: 'OWNER_ONLY_ACTION',
      message: 'Only a workspace OWNER can remove an OWNER.',
    };
  }

  if (targetCurrentRole === 'ADMIN' && actorRole !== 'OWNER') {
    return {
      allowed: false,
      code: 'OWNER_ONLY_ACTION',
      message: 'Only a workspace OWNER can remove another ADMIN.',
    };
  }

  if (targetCurrentRole === 'OWNER' && ownersCount <= 1) {
    return {
      allowed: false,
      code: 'LAST_OWNER_REQUIRED',
      message: 'Cannot remove the last OWNER of a workspace. Transfer ownership first.',
    };
  }

  if (isSelf && targetCurrentRole === 'OWNER' && ownersCount <= 1) {
    return {
      allowed: false,
      code: 'LAST_OWNER_REQUIRED',
      message: 'Cannot leave as the last OWNER of a workspace.',
    };
  }

  return { allowed: true };
}

export function evaluateInviteRole(
  actorRole: WorkspaceRole,
  invitedRole: WorkspaceRole
): { allowed: boolean; code?: string; message?: string } {
  if (!hasWorkspacePermission(actorRole, 'members:manage')) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have permission to invite members.',
    };
  }
  if (invitedRole === 'OWNER') {
    return {
      allowed: false,
      code: 'OWNER_INVITE_DISALLOWED',
      message: 'Cannot invite directly as OWNER. Invite as ADMIN and use explicit ownership transfer after acceptance.',
    };
  }
  return { allowed: true };
}

export function defaultWorkspaceQuotas(): WorkspaceQuotaConfig {
  return {
    planTier: 'PRO_READY',
    maxSeats: 10,
    maxStorageBytes: 5 * 1024 * 1024 * 1024, // 5 GB default workspace quota
    maxConnectedAccounts: 6,
    maxMonthlyPublishes: 200,
    maxMonthlyAiRequests: 500,
  };
}

export function checkQuotaLimit(
  quotas: WorkspaceQuotaConfig,
  usage: WorkspaceUsageSnapshot,
  resource: 'seats' | 'storage' | 'connections' | 'publishes' | 'ai',
  delta = 1
): { allowed: boolean; message: string | null } {
  switch (resource) {
    case 'seats':
      if (usage.seatsUsed + delta > quotas.maxSeats) {
        return {
          allowed: false,
          message: `Workspace seat quota reached (${usage.seatsUsed}/${quotas.maxSeats}).`,
        };
      }
      return { allowed: true, message: null };
    case 'storage':
      if (usage.storageBytesUsed + delta > quotas.maxStorageBytes) {
        return {
          allowed: false,
          message: `Workspace storage quota exceeded (${Math.round(
            (usage.storageBytesUsed + delta) / (1024 * 1024)
          )} MB / ${Math.round(quotas.maxStorageBytes / (1024 * 1024))} MB).`,
        };
      }
      return { allowed: true, message: null };
    case 'connections':
      if (usage.connectedAccountsUsed + delta > quotas.maxConnectedAccounts) {
        return {
          allowed: false,
          message: `Connected social account limit reached (${usage.connectedAccountsUsed}/${quotas.maxConnectedAccounts}).`,
        };
      }
      return { allowed: true, message: null };
    case 'publishes':
      if (usage.monthlyPublishesUsed + delta > quotas.maxMonthlyPublishes) {
        return {
          allowed: false,
          message: `Monthly publishing quota reached (${usage.monthlyPublishesUsed}/${quotas.maxMonthlyPublishes}).`,
        };
      }
      return { allowed: true, message: null };
    case 'ai':
      if (usage.monthlyAiRequestsUsed + delta > quotas.maxMonthlyAiRequests) {
        return {
          allowed: false,
          message: `Monthly AI usage quota reached (${usage.monthlyAiRequestsUsed}/${quotas.maxMonthlyAiRequests}).`,
        };
      }
      return { allowed: true, message: null };
  }
}
