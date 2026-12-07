/// <mls fileReference="_102034_/l2/monitor/shared/contracts/messages.ts" enhancement="_blank" />

export interface MonitorMessagesStorage {
  dynamoRegion?: string;
  s3Region?: string;
  bucket?: string;
  tablePrefix?: string;
  instanceId?: string | null;
  accountId?: string;
  ok?: boolean;
  error?: string;
}

export interface MonitorMessagesHealth {
  reachable: boolean;
  url: string;
  statusCode: number | null;
  error?: string;
  storage: MonitorMessagesStorage | null;
}

export interface MonitorMessagesReady {
  reachable: boolean;
  url: string;
  statusCode: number | null;
  status?: string;
  error?: string;
}

export interface MonitorMessagesPm2Process {
  name: string;
  instances: number;
  status: string;
  restarts: number;
  uptimeMs: number | null;
  memoryMb: number | null;
  cpu: number | null;
}

export interface MonitorMessagesStatusResponse {
  generatedAt: string;
  target: string;
  local: boolean;
  health: MonitorMessagesHealth;
  ready: MonitorMessagesReady;
  pm2: MonitorMessagesPm2Process[];
  pm2Error?: string;
  /** The caller is an admin of the app: only then the card shows the button "Testar S3". */
  canS3Selftest?: boolean;
}

export type MonitorS3SelftestStepName = 'sign' | 'preflight' | 'put' | 'get' | 'delete';

export interface MonitorS3SelftestStep {
  step: MonitorS3SelftestStepName;
  ok: boolean;
  ms: number;
  status?: number;
  /** Why it failed. `skipped` means the step did not run because an earlier one failed. */
  reason?: string;
}

/** The cm's answer to `POST /api/v1/storage/selftest`. `ok: null` is the local driver: nothing to test. */
export interface MonitorS3SelftestResponse {
  ok: boolean | null;
  driver: 's3' | 'local';
  bucket?: string;
  region?: string;
  origin?: string;
  key?: string;
  steps: MonitorS3SelftestStep[];
  /** Only with the local driver: why there is no test. */
  skipped?: string;
}
