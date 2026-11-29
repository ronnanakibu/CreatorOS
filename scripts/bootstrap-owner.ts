import path from 'node:path';
import readline from 'node:readline';
import { defaultWorkspaceQuotas } from '../server/auth/rbac';
import { hashPasswordAsync } from '../server/auth/security';
import {
  acquireDataDirProcessLock,
  appendAuditEvent,
  loadState,
  newId,
  releaseDataDirProcessLock,
  resetStateCacheForTests,
  saveState,
} from '../server/store/repository';
import type { Workspace } from '../shared/domain';

export interface BootstrapOwnerInput {
  email: string;
  password: string;
  displayName?: string;
  workspaceName?: string;
  dataDir?: string;
  allowAdditionalOwner?: boolean;
  skipProcessLock?: boolean;
}

export interface BootstrapOwnerResult {
  userId: string;
  email: string;
  workspaceId: string;
  workspaceName: string;
  createdAt: string;
}

const MIN_OWNER_PASSWORD_LENGTH = 12;

export async function bootstrapOwnerAccount(
  input: BootstrapOwnerInput
): Promise<BootstrapOwnerResult> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('INVALID_EMAIL: Provide a valid owner email address.');
  }
  if (!input.password || input.password.length < MIN_OWNER_PASSWORD_LENGTH) {
    throw new Error(
      `WEAK_PASSWORD: Owner password must be at least ${MIN_OWNER_PASSWORD_LENGTH} characters long.`
    );
  }

  const prevDataDir = process.env.DATA_DIR;
  if (input.dataDir) {
    process.env.DATA_DIR = path.resolve(input.dataDir);
    resetStateCacheForTests();
  }

  let lockHeld = false;
  try {
    if (!input.skipProcessLock) {
      acquireDataDirProcessLock();
      lockHeld = true;
    }

    const state = loadState();
    const existingEmail = state.users.find((u) => u.email.toLowerCase() === email);
    if (existingEmail) {
      throw new Error(
        `OWNER_ALREADY_EXISTS: Account "${email}" already exists in store. Refusing to overwrite.`
      );
    }

    const existingLiveOwners = state.workspaces.filter((w) => !w.isDemo);
    if (existingLiveOwners.length > 0 && !input.allowAdditionalOwner) {
      throw new Error(
        'LIVE_WORKSPACE_ALREADY_EXISTS: A live owner workspace is already bootstrapped. Pass --allow-additional-owner if you intentionally want a second owner account.'
      );
    }

    const now = new Date().toISOString();
    const displayName = (input.displayName || '').trim() || 'Studio Owner';
    const workspaceName = (input.workspaceName || '').trim() || 'Creator OS Studio';
    const { hash, salt } = await hashPasswordAsync(input.password);
    const userId = newId('usr');
    const workspaceId = newId('ws');

    state.users.push({
      id: userId,
      email,
      displayName,
      passwordHash: hash,
      passwordSalt: salt,
      preferences: {
        locale: 'en',
        theme: 'dark',
        timezone: 'UTC',
      },
      createdAt: now,
      updatedAt: now,
    });

    const workspace: Workspace = {
      id: workspaceId,
      name: workspaceName,
      timezone: 'UTC',
      language: 'en',
      isDemo: false,
      onboardingCompleted: false,
      defaults: {
        contentAssistanceMode: 'MANUAL',
        metadataAuthoringMode: 'MANUAL',
        mediaIntakeMode: 'MANUAL_UPLOAD',
        publishingDeliveryMode: 'MANUAL_UPLOAD',
      },
      quotas: defaultWorkspaceQuotas(),
      aiKillSwitchEnabled: true,
      createdAt: now,
      updatedAt: now,
      createdBy: userId,
    };

    state.workspaces.push(workspace);
    state.members.push({
      workspaceId,
      userId,
      role: 'OWNER',
      joinedAt: now,
    });

    appendAuditEvent(state, {
      workspaceId,
      actorId: userId,
      actorEmail: email,
      action: 'OWNER_BOOTSTRAPPED_CLI',
      entityType: 'workspace',
      entityId: workspaceId,
      summary: `Bootstrapped private owner account and workspace "${workspaceName}" via CLI.`,
      metadata: { isDemo: false, method: 'cli_bootstrap' },
    });

    saveState(state);

    return {
      userId,
      email,
      workspaceId,
      workspaceName,
      createdAt: now,
    };
  } finally {
    if (lockHeld) {
      releaseDataDirProcessLock();
    }
    if (input.dataDir) {
      if (prevDataDir === undefined) {
        delete process.env.DATA_DIR;
      } else {
        process.env.DATA_DIR = prevDataDir;
      }
      resetStateCacheForTests();
    }
  }
}

function promptQuestion(query: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    if (!hidden) {
      rl.question(query, (answer) => {
        rl.close();
        resolve(answer);
      });
      return;
    }

    // Hide password characters on interactive TTY
    const stdin = process.stdin;
    process.stdout.write(query);
    let value = '';
    const onData = (charBuf: Buffer) => {
      const char = charBuf.toString('utf8');
      if (char === '\r' || char === '\n' || char === '\u0004') {
        stdin.setRawMode?.(false);
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        rl.close();
        resolve(value);
      } else if (char === '\u0003') {
        stdin.setRawMode?.(false);
        process.stdout.write('\n');
        process.exit(130);
      } else if (char === '\u007f' || char === '\b') {
        value = value.slice(0, -1);
      } else {
        value += char;
      }
    };
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a === '--password' || a.startsWith('--password='))) {
    console.error(
      'ERROR: Passing passwords on the command line is disallowed (visible in process list/history). Use interactive prompt or OWNER_PASSWORD environment variable.'
    );
    process.exit(1);
  }

  const allowAdditionalOwner = args.includes('--allow-additional-owner');
  let email = (process.env.OWNER_EMAIL || '').trim();
  let password = process.env.OWNER_PASSWORD || '';
  let displayName = (process.env.OWNER_NAME || '').trim();
  let workspaceName = (process.env.OWNER_WORKSPACE_NAME || '').trim();

  if (!email && process.stdin.isTTY) {
    email = (await promptQuestion('Owner email address: ')).trim();
  }
  if (!displayName && process.stdin.isTTY) {
    displayName = (await promptQuestion('Owner display name [Studio Owner]: ')).trim();
  }
  if (!workspaceName && process.stdin.isTTY) {
    workspaceName = (await promptQuestion('Workspace name [Creator OS Studio]: ')).trim();
  }
  if (!password && process.stdin.isTTY) {
    password = await promptQuestion(`Owner password (min ${MIN_OWNER_PASSWORD_LENGTH} chars): `, true);
    const confirm = await promptQuestion('Confirm owner password: ', true);
    if (password !== confirm) {
      console.error('ERROR: Passwords do not match.');
      process.exit(1);
    }
  }

  if (!email || !password) {
    console.error(
      'ERROR: OWNER_EMAIL and OWNER_PASSWORD are required when running non-interactively.'
    );
    process.exit(1);
  }

  const result = await bootstrapOwnerAccount({
    email,
    password,
    displayName: displayName || undefined,
    workspaceName: workspaceName || undefined,
    allowAdditionalOwner,
  });

  console.log(
    JSON.stringify(
      {
        status: 'owner_bootstrapped',
        userId: result.userId,
        email: result.email,
        workspaceId: result.workspaceId,
        workspaceName: result.workspaceName,
        createdAt: result.createdAt,
      },
      null,
      2
    )
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectRun) {
  main().catch((err) => {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
