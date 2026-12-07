/// <mls fileReference="_102034_/l1/monitor/layer_2_controllers/messagesHandlers.ts" enhancement="_blank" />
import { readAppEnv } from '/_102034_/l1/server/layer_1_external/config/env.js';
import { publicOriginOf } from '/_102034_/l1/server/layer_1_external/connections/external/externalHook.js';
import { AppError, ok, type BffHandler } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import {
  loadMessagesStatus,
  type MessagesStatusDeps,
} from '/_102034_/l1/monitor/layer_3_usecases/messagesStatusUsecases.js';
import { isAppAdmin } from '/_102034_/l1/monitor/layer_3_usecases/externalSystems.js';
import { runS3Selftest, type S3SelftestDeps } from '/_102034_/l1/monitor/layer_3_usecases/s3SelftestUsecases.js';

export function createMessagesStatusHandler(deps: MessagesStatusDeps = {}): BffHandler {
  return async (input) => {
    const status = await loadMessagesStatus(deps);
    return ok({ ...status, canS3Selftest: isAppAdmin(input?.request?.meta?.verifiedAuthorities) });
  };
}

export const monitorMessagesStatusHandler: BffHandler = createMessagesStatusHandler();

/** Only an admin of the app, only by this call (never at boot, never on a timer). */
export function createS3SelftestHandler(deps: Partial<S3SelftestDeps> = {}): BffHandler {
  return async (input) => {
    if (!isAppAdmin(input.request.meta?.verifiedAuthorities)) {
      throw new AppError('FORBIDDEN', 'App admin is required.', 403);
    }
    return ok(await runS3Selftest({ origin: () => publicOriginOf(readAppEnv().projectDomain), ...deps }));
  };
}

export const monitorMessagesS3SelftestHandler: BffHandler = createS3SelftestHandler();
