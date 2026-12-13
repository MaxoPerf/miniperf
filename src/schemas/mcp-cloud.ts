import {z} from 'zod';

const version={schemaVersion:z.literal('1.0.0')};
const hash=z.string().regex(/^[0-9a-f]{64}$/);
const previewId=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const count=z.int().nonnegative();
const selection={
  action:z.enum(['diff','push','pull','upload-results']),
  path:z.string().min(1).max(512).regex(/^[a-zA-Z0-9_@./ -]+$/),
  at:hash.optional()
};
const result={
  ...version,...selection,startsTest:z.literal(false),
  destination:z.strictObject({origin:z.string(),account:z.string(),project:z.string(),name:z.string()}),
  base:z.union([hash,z.literal('new')]),baseSequence:z.int().positive().optional(),revision:hash,
  fileCount:count.optional(),bytes:count.optional(),environmentCount:count.optional(),secretCount:count.optional(),
  localReferenceCount:count.optional(),added:count.optional(),removed:count.optional(),changed:count.optional(),
  unchanged:z.boolean().optional(),digest:hash.optional(),transactions:count.optional(),
  steps:count.optional(),requests:count.optional(),provenance:z.literal('external').optional(),trusted:z.literal(false).optional()
};

export const managedReceipt=z.discriminatedUnion('found',[
  z.strictObject({found:z.literal(false)}),
  z.strictObject({found:z.literal(true),runId:z.string().regex(/^run-[a-f0-9]{10}$/),status:z.string().regex(/^[a-z_]{1,48}$/)})
]);

export const legacyCloudStatus={
    input:z.strictObject({...version,path:selection.path,key:z.string().regex(/^[A-Za-z0-9_-]{8,128}$/)}),
    output:z.strictObject({...version,startsTest:z.literal(false),receipt:managedReceipt})
  };
const statusVersion=z.union([version.schemaVersion,z.literal('1.1.0')]);
export const captureStatus=z.enum(['enabled','disabled','image_unavailable','unknown']);

const cancelMode=z.enum(['graceful','kill']);
export const cloudSchemas={
  cloud_cancel:{
    input:z.strictObject({...version,path:selection.path,key:z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),mode:cancelMode}),
    output:z.strictObject({...version,startsTest:z.literal(false),runId:z.string().regex(/^run-[a-f0-9]{10}$/),
      status:z.string().regex(/^[a-z_]{1,48}$/),mode:cancelMode})
  },
  cloud_preview:{input:z.strictObject({...version,...selection}),output:z.strictObject({...result,previewId:previewId.optional()})},
  cloud_status:{
    input:legacyCloudStatus.input.extend({schemaVersion:statusVersion}),
    output:legacyCloudStatus.output.extend({schemaVersion:statusVersion,miniPerfCaptureStatus:captureStatus.optional()})
  },
  cloud_apply:{input:z.strictObject({...version,previewId}),output:z.strictObject({...result,applied:z.literal(true),sequence:z.int().positive().optional()})}
};
