/// <mls fileReference="_102034_/l1/server/layer_1_external/data/whereGuard.ts" enhancement="_blank" />
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';

export type GuardedOperation = 'findOne' | 'update' | 'delete' | 'count';

export interface WhereValueMissingDetails {
  table: string;
  operation: GuardedOperation;
  fields: string[];
}

/** A key that is present with no value would widen the filter: the first row, or every row. `null` is a value. */
export function assertWhereValues(tableName: string, operation: GuardedOperation, where: object | undefined): void {
  if (!where) {
    return;
  }
  const fields = Object.entries(where)
    .filter(([, value]) => value === undefined)
    .map(([key]) => key);
  if (fields.length === 0) {
    return;
  }
  const details: WhereValueMissingDetails = { table: tableName, operation, fields };
  throw new AppError(
    'WHERE_VALUE_MISSING',
    `Missing filter value for ${fields.join(', ')} on ${tableName} during ${operation}`,
    400,
    details,
  );
}
