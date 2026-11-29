import type { WorkspaceQuotaConfig, WorkspaceRole, WorkspaceUsageSnapshot } from '../../shared/domain';

export type WorkspacePermission =
  | 'workspace:read'
  | 'workspace:manage'
  | 'workspace:delete'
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
