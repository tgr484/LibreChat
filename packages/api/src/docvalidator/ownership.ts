import mongoose from 'mongoose';
import { logger, getTenantId } from '@librechat/data-schemas';

/**
 * Local ownership ledger for DocValidator resources created through the proxy.
 * The upstream service scopes by `X-LibreChat-User`, but the proxy carries a
 * shared service Bearer and the ids are enumerable integers — so ownership is
 * also enforced here: a resource is claimable only by the user whose upload or
 * run-creation returned it, and every later access must match a claim.
 */
export type DocvalidatorResourceKind = 'document' | 'run' | 'correction';

const ownershipSchema = new mongoose.Schema(
  {
    tenantId: { type: String },
    user: { type: String, required: true },
    kind: { type: String, enum: ['document', 'run', 'correction'], required: true },
    resourceId: { type: Number, required: true },
  },
  { timestamps: true },
);
ownershipSchema.index({ tenantId: 1, user: 1, kind: 1, resourceId: 1 }, { unique: true });

function getOwnershipModel(): mongoose.Model<{
  tenantId?: string | null;
  user: string;
  kind: DocvalidatorResourceKind;
  resourceId: number;
}> {
  return (
    mongoose.models.DocvalidatorOwnership ??
    mongoose.model<{
      tenantId?: string | null;
      user: string;
      kind: DocvalidatorResourceKind;
      resourceId: number;
    }>('DocvalidatorOwnership', ownershipSchema)
  );
}

/** Records `ids` as owned by `user`. Idempotent: re-claiming is a no-op. */
export async function claimDocvalidatorResources(
  user: string,
  kind: DocvalidatorResourceKind,
  ids: number[],
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  const tenantId = getTenantId() ?? null;
  await getOwnershipModel().bulkWrite(
    [...new Set(ids)].map((resourceId) => ({
      updateOne: {
        filter: { tenantId, user, kind, resourceId },
        update: { $setOnInsert: { tenantId, user, kind, resourceId } },
        upsert: true,
      },
    })),
  );
}

/** True only when every one of `ids` has a claim for `user`. */
export async function ownsDocvalidatorResources(
  user: string,
  kind: DocvalidatorResourceKind,
  ids: number[],
): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return true;
  }
  const found = await getOwnershipModel().countDocuments({
    tenantId: getTenantId() ?? null,
    user,
    kind,
    resourceId: { $in: unique },
  });
  if (found !== unique.length) {
    logger.warn(
      `[docvalidator] ownership check failed: user=${user} kind=${kind} ids=${unique.join(',')}`,
    );
    return false;
  }
  return true;
}
