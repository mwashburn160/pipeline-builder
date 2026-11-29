// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Automatic node-disk expansion on the ec2 target, driven by NodeDiskFillingUp.
 *
 * The counterpart to pvc-autoexpand.ts, and a completely different actuator:
 * there is no PersistentVolumeClaim to patch here. ec2 runs minikube on one EC2
 * instance and binds MANUAL hostPath PVs (storageClassName: ""), so every
 * database directory, every RustFS bucket and the registry all live on one EBS
 * volume — `/dev/xvdf`, whole-disk ext4 labelled `pipeline-data`, mounted at
 * /opt/pipeline. Growing it is two steps that no pod can do by itself:
 *
 *   1. ec2:ModifyVolume          — grow the EBS volume (an API call)
 *   2. resize2fs on the instance — grow the filesystem (needs root on the host)
 *
 * Step 2 is why this goes through SSM. The grant is deliberately NOT
 * `ssm:SendCommand` on arbitrary commands: the instance role may run exactly ONE
 * document (PIPELINE_BUILDER_RESIZE_DOCUMENT, defined in template.yaml), which
 * takes no parameters and resizes a fixed device. A pod that steals instance
 * credentials through IMDS can therefore trigger that one resize and nothing
 * else — it cannot run arbitrary root commands on a box that also builds
 * untrusted plugins.
 *
 * No `growpart`: the volume is formatted whole-disk (`mkfs.ext4 /dev/xvdf`, no
 * partition table), so the filesystem starts at sector 0 and resize2fs alone is
 * sufficient. That removes the step most likely to destroy data.
 *
 * Same safety discipline as the PVC path, for the same reasons:
 *   CEILING   never past maxGi, and never more than ceilingFactor x the size the
 *             volume was first seen at (recorded on the volume as a tag, so it
 *             cannot compound off each new size).
 *   COOLDOWN  EBS refuses a second modification of the same volume for ~6h;
 *             Redis holds the window AND the cross-replica lock, and this fails
 *             CLOSED without it.
 *   NO SHRINK a computed size that is not strictly larger is never submitted.
 *   NO REGROW a volume whose filesystem resize was never requested (tagged
 *             FS_PENDING_TAG) is not grown again — only the resize is retried.
 *
 * The blast radius is larger than the PVC path's by nature: this is the single
 * disk the entire ec2 deployment runs on, not one claim.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import { incCounter, setGauge } from '../observability/metrics.js';
import { getRedisClient } from '../utils/redis-client.js';

const logger = createLogger('node-disk-autoexpand');

/** The tag CloudFormation puts on the data volume (template.yaml DataVolume). */
const DATA_VOLUME_TAG_KEY = 'pipeline-builder-data-volume';

/**
 * This instance's id, from IMDSv2.
 *
 * Asking the instance who it is beats configuring it: the volume's Name tag
 * interpolates ${DomainName} and the purpose-built tag carries the stack name,
 * so any env-based lookup would need plumbing that can silently go stale or, far
 * worse, match a DIFFERENT stack's volume in the same account. Narrowing by
 * attachment to THIS instance cannot do that.
 *
 * IMDSv2 (token-first) because IMDSv1 is disabled on modern AMIs, and the hop is
 * already permitted: platform's egress policy allows 169.254.169.254:80.
 */
async function instanceId(): Promise<string> {
  const token = await fetch('http://169.254.169.254/latest/api/token', {
    method: 'PUT',
    headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '60' },
    signal: AbortSignal.timeout(2000),
  }).then((r) => r.text());
  const id = await fetch('http://169.254.169.254/latest/meta-data/instance-id', {
    headers: { 'x-aws-ec2-metadata-token': token },
    signal: AbortSignal.timeout(2000),
  }).then((r) => r.text());
  if (!/^i-[0-9a-f]+$/.test(id)) throw new Error(`IMDS returned an implausible instance id: ${id.slice(0, 40)}`);
  return id;
}

/** Records the first-seen size so the ceiling is measured from it, not compounded. */
export const ORIGINAL_TAG = 'pipeline-builder:autoexpand-original-gib';
/**
 * `true` from just before ModifyVolume until the filesystem resize has been
 * requested. While it is set the volume is NEVER grown again — only the resize
 * is retried. Without it the Redis cooldown merely deferred the second growth:
 * once the window passed, a still-firing alert grew a volume whose filesystem
 * had never been resized, again and again up to the ceiling. Lives on the
 * volume (CreateTags overwrites, so clearing is `false`, no DeleteTags grant).
 */
export const FS_PENDING_TAG = 'pipeline-builder:autoexpand-fs-pending';

export interface NodeDiskAutoExpandConfig {
  enabled: boolean;
  /** SSM document that resizes the filesystem. Takes no parameters by design. */
  resizeDocument: string;
  region: string;
  stepFactor: number;
  ceilingFactor: number;
  maxGi: number;
  cooldownSeconds: number;
}

export type NodeDiskOutcome =
  | 'expanded'
  /** A volume left fs-pending by an earlier run had its filesystem resize requested. */
  | 'fs-resized'
  | 'cooldown'
  | 'at-ceiling'
  | 'disabled'
  | 'not-found'
  /** The volume grew but the filesystem resize was never requested — needs a human. */
  | 'fs-resize-failed'
  | 'error';

export interface NodeDiskResult {
  outcome: NodeDiskOutcome;
  volumeId?: string;
  fromGi?: number;
  toGi?: number;
  detail?: string;
}

/**
 * Next size in whole GiB, or null when the volume must not grow. Shares the
 * shape of the PVC path's decision deliberately — one rule, two actuators.
 */
export function nextVolumeGi(
  currentGi: number,
  originalGi: number,
  cfg: Pick<NodeDiskAutoExpandConfig, 'stepFactor' | 'ceilingFactor' | 'maxGi'>,
): { toGi: number } | { atCeiling: true; ceilingGi: number } {
  const ceilingGi = Math.min(originalGi * cfg.ceilingFactor, cfg.maxGi);
  if (currentGi >= ceilingGi) return { atCeiling: true, ceilingGi };
  const toGi = Math.min(Math.ceil(currentGi * cfg.stepFactor), Math.floor(ceilingGi));
  if (toGi <= currentGi) return { atCeiling: true, ceilingGi };
  return { toGi };
}

/**
 * Run the one fixed resize document against this instance. Returns the SSM
 * command id. No Parameters: the document resizes a fixed device, so there is
 * nothing an attacker holding these credentials could inject.
 */
async function requestFsResize(cfg: NodeDiskAutoExpandConfig, instance: string): Promise<string | undefined> {
  const { SSMClient, SendCommandCommand } = await import('@aws-sdk/client-ssm');
  const ssm = new SSMClient({ region: cfg.region });
  const sent = await ssm.send(new SendCommandCommand({
    DocumentName: cfg.resizeDocument,
    // This instance by id, not a tag match — the same reasoning as the volume
    // lookup, and it keeps the SSM grant scopable to one instance ARN.
    InstanceIds: [instance],
    Comment: 'pipeline-builder: resize data filesystem after EBS growth',
  }));
  return sent.Command?.CommandId;
}

/**
 * Grow the instance's data volume, then its filesystem.
 *
 * Returns WHY when it does not act: while a disk is filling, "nothing happened"
 * is the outcome an operator most needs explained.
 */
export async function expandNodeDisk(cfg: NodeDiskAutoExpandConfig): Promise<NodeDiskResult> {
  if (!cfg.enabled) {
    incCounter('node_disk_autoexpand_total', { result: 'disabled' });
    return { outcome: 'disabled', detail: 'NODE_DISK_AUTOEXPAND_ENABLED is not true' };
  }

  // Cooldown and cross-replica lock first — cheaper than any AWS call, and the
  // point is to not act twice inside the window EBS would reject anyway.
  const redis = await getRedisClient();
  const key = 'node-disk:autoexpand:data-volume';
  if (!redis) {
    incCounter('node_disk_autoexpand_total', { result: 'error' });
    logger.error('Node-disk auto-expand skipped: no Redis, so no cooldown or cross-replica lock');
    return { outcome: 'error', detail: 'Redis unavailable; refusing to expand without a cooldown' };
  }
  if ((await redis.set(key, String(Date.now()), 'EX', cfg.cooldownSeconds, 'NX')) !== 'OK') {
    incCounter('node_disk_autoexpand_total', { result: 'cooldown' });
    return { outcome: 'cooldown', detail: `within ${cfg.cooldownSeconds}s of the last decision` };
  }

  // Set the moment ModifyVolume returns, and carries what the catch needs to
  // report: the ids and sizes are declared inside the try, so a bare boolean
  // would leave the handler unable to say WHICH volume was left half-expanded.
  // Null means the irreversible step has not run.
  let expanded: { volumeId: string; fromGi: number; toGi: number } | null = null;

  try {
    // Lazily imported: an eks or local install never constructs these clients,
    // and never pays for loading the SDK.
    const { EC2Client, DescribeVolumesCommand, ModifyVolumeCommand, CreateTagsCommand } = await import('@aws-sdk/client-ec2');
    const ec2 = new EC2Client({ region: cfg.region });

    const self = await instanceId();
    // Attached to THIS instance and carrying the data-volume tag: the root
    // volume is excluded by the tag, another stack's volume by the attachment.
    const found = await ec2.send(new DescribeVolumesCommand({
      Filters: [
        { Name: 'attachment.instance-id', Values: [self] },
        { Name: 'tag-key', Values: [DATA_VOLUME_TAG_KEY] },
      ],
    }));
    const volume = found.Volumes?.[0];
    if (!volume?.VolumeId || !volume.Size) {
      incCounter('node_disk_autoexpand_total', { result: 'not-found' });
      await redis.del(key).catch(() => undefined);
      return { outcome: 'not-found', detail: `no EBS volume tagged ${DATA_VOLUME_TAG_KEY} attached to ${self}` };
    }

    const volumeId = volume.VolumeId;
    const currentGi = volume.Size;
    const tag = (tagKey: string) => volume.Tags?.find((t) => t.Key === tagKey)?.Value;
    const setTags = (tags: { Key: string; Value: string }[]) =>
      ec2.send(new CreateTagsCommand({ Resources: [volumeId], Tags: tags }));

    // A previous run grew the volume and never got the filesystem resized: do
    // NOT grow it again, retry only the resize (resize2fs is idempotent).
    if (tag(FS_PENDING_TAG) === 'true') {
      expanded = { volumeId, fromGi: currentGi, toGi: currentGi };
      await requestFsResize(cfg, self);
      await setTags([{ Key: FS_PENDING_TAG, Value: 'false' }]);
      incCounter('node_disk_autoexpand_total', { result: 'fs-resized' });
      setGauge('node_disk_autoexpand_fs_pending', { volume_id: volumeId }, 0);
      logger.info('Node disk filesystem resize requested for a previously expanded volume', { volumeId, sizeGi: currentGi });
      return { outcome: 'fs-resized', ...expanded };
    }

    // First-seen size lives on the volume itself, so the ceiling survives a
    // platform restart and cannot compound off each new size.
    const originalTag = tag(ORIGINAL_TAG);
    const originalGi = Number(originalTag) || currentGi;

    const decision = nextVolumeGi(currentGi, originalGi, cfg);
    if ('atCeiling' in decision) {
      incCounter('node_disk_autoexpand_total', { result: 'at-ceiling' });
      setGauge('node_disk_autoexpand_at_ceiling', { volume_id: volumeId }, 1);
      logger.warn('Node disk at its auto-expand ceiling; not expanding', { volumeId, currentGi, ceilingGi: decision.ceilingGi });
      return {
        outcome: 'at-ceiling',
        volumeId,
        fromGi: currentGi,
        detail: `at the ${decision.ceilingGi}Gi ceiling — this disk backs the whole deployment; find what is writing`,
      };
    }

    // Marked BEFORE the irreversible step, so a crash or a failed resize after
    // it is remembered on the volume rather than only in this process.
    await setTags([
      ...(originalTag ? [] : [{ Key: ORIGINAL_TAG, Value: String(currentGi) }]),
      { Key: FS_PENDING_TAG, Value: 'true' },
    ]);

    try {
      await ec2.send(new ModifyVolumeCommand({ VolumeId: volumeId, Size: decision.toGi }));
    } catch (err) {
      // Nothing grew: clear the marker (best effort) so the next alert expands.
      await setTags([{ Key: FS_PENDING_TAG, Value: 'false' }]).catch(() => undefined);
      throw err;
    }
    // Past this point the volume HAS grown. That is irreversible and billed, and
    // it changes what a failure below means — see the catch.
    expanded = { volumeId, fromGi: currentGi, toGi: decision.toGi };

    // The EBS volume is now larger; the filesystem is not. Only root on the
    // instance can fix that, hence the single fixed SSM document.
    const commandId = await requestFsResize(cfg, self);
    // Best effort: a marker left `true` only makes the next run retry the
    // (idempotent) resize instead of growing — it must not turn this success
    // into a reported failure.
    await setTags([{ Key: FS_PENDING_TAG, Value: 'false' }]).catch((err) => {
      logger.warn('Could not clear the fs-pending marker; the next run will re-request the resize', { volumeId, error: errorMessage(err) });
    });

    incCounter('node_disk_autoexpand_total', { result: 'expanded' });
    setGauge('node_disk_autoexpand_at_ceiling', { volume_id: volumeId }, 0);
    // Clear any pending-filesystem state from a previous half-finished run:
    // reaching here means the resize was requested, so the alert must resolve
    // rather than stay latched on a condition that has passed.
    setGauge('node_disk_autoexpand_fs_pending', { volume_id: volumeId }, 0);
    logger.info('Node disk expanded', { volumeId, fromGi: currentGi, toGi: decision.toGi, ssmCommandId: commandId });
    return { outcome: 'expanded', volumeId, fromGi: currentGi, toGi: decision.toGi };
  } catch (err) {
    // The cooldown is released ONLY when the irreversible step did not run.
    //
    // This used to release it unconditionally, reasoning that a throw meant
    // ModifyVolume had not happened. That is true for the lookups above it and
    // FALSE for everything after: the SSM call that resizes the filesystem runs
    // once the volume has already grown, and it is the step most likely to fail
    // (IAM, a stopped SSM agent, a missing document). The volume would then be
    // bigger, the filesystem not — so the disk is still full, the alert re-fires,
    // and with the cooldown gone the next one calls ModifyVolume again. EBS
    // refuses for ~6h, which throws, which releases the cooldown again. Once that
    // window does pass it grows the volume a SECOND time while the filesystem has
    // still never been resized, repeating to the ceiling: paying 4x for a disk
    // that never got bigger, with every attempt logged only as a generic error.
    // Holding the cooldown only defers that; the FS_PENDING_TAG marker is what
    // stops it, by turning every later run into a resize-only retry.
    if (!expanded) {
      await redis.del(key).catch(() => undefined);
      incCounter('node_disk_autoexpand_total', { result: 'error' });
      logger.error('Node-disk auto-expand failed before the volume was modified', { error: errorMessage(err) });
      return { outcome: 'error', detail: errorMessage(err) };
    }
    // Volume grown, filesystem not. Hold the cooldown (a retry cannot work until
    // EBS allows another modification anyway) and say precisely that, because
    // "error" would hide a half-finished expansion that needs a human: the
    // filesystem must be resized on the instance before the space is usable.
    incCounter('node_disk_autoexpand_total', { result: 'fs-resize-failed' });
    setGauge('node_disk_autoexpand_fs_pending', { volume_id: expanded.volumeId }, 1);
    logger.error('EBS volume was EXPANDED but the filesystem resize could not be requested — the extra space is unusable until it runs', {
      ...expanded, resizeDocument: cfg.resizeDocument, error: errorMessage(err),
    });
    return {
      outcome: 'fs-resize-failed',
      ...expanded,
      detail: `the EBS volume grew to ${expanded.toGi}Gi but the filesystem resize was not requested (${errorMessage(err)}) — run ${cfg.resizeDocument} against the instance, or resize2fs on it by hand`,
    };
  }
}
