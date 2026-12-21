import {controlSummary,grantSummary} from './cloud-controls.js';
import {cloudRegions} from './cloud-regions.js';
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
export const cloudCompileSelection=z.strictObject({
  revision:hash,testId:z.string().regex(/^tst-[a-f0-9]{10}$/),
  output:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/),
  maxCalls:z.int().min(0).max(100),key:legacyCloudStatus.input.shape.key
});
const compileInput=cloudCompileSelection.extend(version);
const compileResult={
  ...version,startsTest:z.literal(false),destination:result.destination,sourceRevision:hash,
  testId:cloudCompileSelection.shape.testId,output:cloudCompileSelection.shape.output,
  maxCalls:cloudCompileSelection.shape.maxCalls,name:cloudCompileSelection.shape.output.optional(),
  revision:hash.optional(),reason:z.enum(['compile_failed','compile_timeout']).optional()
};

export const cloudSourceList=z.strictObject({
  sources:z.array(z.strictObject({
    name:cloudCompileSelection.shape.output,revision:hash,sequence:z.int().positive().max(1000),
    createdAt:z.string().regex(z.regexes.datetime({}))
  })).max(1000)
});

const reviewNames=z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)).max(32);
const reviewCount=z.int().min(1).max(10000);
export const legacyCloudReview={
    input:z.strictObject({...version,testId:cloudCompileSelection.shape.testId}),
    output:z.strictObject({
      ...version,startsTest:z.literal(false),testId:cloudCompileSelection.shape.testId,
      name:cloudCompileSelection.shape.output,revision:hash,users:reviewCount,estimatedVuHours:z.number().nonnegative(),
      browsers:z.array(z.enum(['chrome','chromium','firefox','webkit','edge'])).max(5),
      placement:z.strictObject({
        region:z.string().regex(/^[a-z][a-z0-9-]{1,61}[a-z0-9]$/),count:reviewCount,runnerSize:z.enum(['s','m','l']),
        maxDurationMs:z.int().min(1000).max(86400000),syncStartSeconds:z.int().min(1).max(86400).optional()
      }),
      bindingNames:z.strictObject({
        publicEnv:reviewNames,secretRefs:reviewNames,tunnelRefs:z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/)).max(32)
      }),
      runtime:z.strictObject({
        originCount:z.int().min(1).max(32),modes:z.array(z.enum(['act','assert'])).min(1).max(2),
        maxDecisions:z.int().min(1).max(30),shareEvidence:z.literal(true)
      }).optional()
    })
  };
export const cloudReviewV11={
  input:legacyCloudReview.input.extend({schemaVersion:statusVersion}),
  output:legacyCloudReview.output.extend({schemaVersion:statusVersion,resourceSha256:hash.optional()})
};
export const resourceReads=z.array(z.strictObject({
  name:z.string().regex(/^[\w-]+(?:\.[\w-]+)+$/).max(128),
  tunnel:z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/),
  version:z.string().regex(/^\d+(?:\.\d+){0,3}$/).max(40),
  worker:z.int().positive().max(10000),evidence:z.literal(0)
})).min(1).max(32);
const reviewVersion=z.enum(['1.0.0','1.1.0','1.2.0']);
export const cloudReviewV12={
  input:cloudReviewV11.input.extend({schemaVersion:reviewVersion}),
  output:cloudReviewV11.output.extend({schemaVersion:reviewVersion,resourceReads:resourceReads.optional()})
};
const transferInput=z.strictObject({...version,...selection});
const transferPreview=z.strictObject({...result,previewId:previewId.optional()});
const transferApplied=z.strictObject({...result,applied:z.literal(true),sequence:z.int().positive().optional()});
export const legacyCloudTransfer={
  cloud_preview:{input:transferInput,output:transferPreview},
  cloud_apply:{output:transferApplied}
};
// 1.1.0 adds stored reports: public links, anonymous claims and evidence.
const reportVersion={schemaVersion:z.enum(['1.0.0','1.1.0'])};
const reportSelection={action:z.enum([...selection.action.options,'share','unshare','claim','evidence']),
  expiry:z.enum(['1day','2weeks','1month','1year']).optional()};
const reportResult={...reportVersion,...reportSelection,entries:count.optional(),url:z.string().optional(),
  expiresAt:z.string().optional(),consoleUrl:z.string().optional()};
const regionalVersion=z.enum([...reviewVersion.options,'1.3.0']);
export const cloudReviewV13={
  input:cloudReviewV12.input.extend({schemaVersion:regionalVersion}),
  output:cloudReviewV12.output.extend({
    schemaVersion:regionalVersion,
    placement:legacyCloudReview.output.shape.placement.extend({regions:cloudRegions.optional()})
  })
};
const decisionVersion=z.enum([...regionalVersion.options,'1.4.0']);
export const cloudSchemas={
  cloud_review:{
    input:cloudReviewV13.input.extend({schemaVersion:decisionVersion}),
    output:cloudReviewV13.output.extend({
      schemaVersion:decisionVersion,controls:controlSummary.optional(),
      decisionGrant:grantSummary.optional(),syncStartRequired:z.boolean().optional()
    })
  },
  cloud_sources:{
    input:z.strictObject({...version}),
    output:cloudSourceList.extend({...version,startsTest:z.literal(false)})
  },
  cloud_compile:{
    input:compileInput.extend({apply:z.boolean().optional()}),
    output:z.strictObject({...compileResult,apply:z.boolean(),state:z.enum(['preview','pending','ready','failed'])})
  },
  cloud_compile_status:{
    input:compileInput,
    output:z.strictObject({...compileResult,apply:z.literal(false),state:z.enum(['missing','pending','ready','failed'])})
  },
  cloud_run:{
    input:legacyCloudStatus.input.extend({apply:z.literal(true)}),
    output:z.strictObject({...version,startsTest:z.boolean(),replayed:z.boolean(),
      runId:z.string().regex(/^run-[a-f0-9]{10}$/),status:z.string().regex(/^[a-z_]{1,48}$/),
      reportUrl:z.string().regex(/^https?:\/\/[^/?#@\s]+\/runs\/run-[a-f0-9]{10}$/)})
  },
  cloud_cancel:{
    input:z.strictObject({...version,path:selection.path,key:z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),mode:cancelMode}),
    output:z.strictObject({...version,startsTest:z.literal(false),runId:z.string().regex(/^run-[a-f0-9]{10}$/),
      status:z.string().regex(/^[a-z_]{1,48}$/),mode:cancelMode})
  },
  cloud_preview:{input:transferInput.extend({...reportVersion,...reportSelection}),output:transferPreview.extend(reportResult)},
  cloud_status:{
    input:legacyCloudStatus.input.extend({schemaVersion:statusVersion}),
    output:legacyCloudStatus.output.extend({schemaVersion:statusVersion,miniPerfCaptureStatus:captureStatus.optional()})
  },
  cloud_apply:{input:z.strictObject({...version,previewId}),output:transferApplied.extend(reportResult)}
};
