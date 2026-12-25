const test=require('node:test'),assert=require('node:assert/strict');
const {createLocalCrewReport,projectRoleExchange}=require('../src/role-exchange.js');
const report=()=>createLocalCrewReport({businessId:'business_01',actorId:'crew_01',jobId:'job_01',baseRevision:3,note:'Two required materials are missing',eventId:'event_01',idempotencyKey:'crew_01_job_01_01',at:'2026-11-03T08:00:00Z'});
function fixture({role='member',subject='crew_01',revision=3,recordEvent=true,deleted=false,otherBusiness=false}={}){
 const e=report(),job={id:'job_01',businessId:otherBusiness?'business_02':'business_01',crewId:'crewTeam_01',fieldUpdates:recordEvent?[{eventId:e.eventId,actorId:e.actorId,idempotencyKey:e.idempotencyKey,note:e.note,kind:e.kind,eventAt:e.eventAt}]:[]};
 const db={prepare:sql=>({bind:(...args)=>({first:async()=>sql.includes('business_memberships WHERE')?{role}:sql.includes('tenant_records')?{revision,payload:JSON.stringify(job),deleted_at:deleted?'2026-11-03':null}:null})})};
 return {event:e,db,job,principal:{verified:true,issuer:'issuer',subject},businessId:'business_01',jobId:'job_01',assignmentCheck:async()=>true,officeAccessCheck:async()=>true};
}
test('local report is honest unshared draft, immutable and bounded',()=>{const e=report();assert.equal(e.deliveryState,'local_draft');assert.equal(e.readbackVerified,false);assert.equal(e.actionReceiptRef,null);assert.ok(Object.isFrozen(e.subject));assert.throws(()=>createLocalCrewReport({...{businessId:'business_01',actorId:'crew_01',jobId:'job_01',baseRevision:1,eventId:'x',idempotencyKey:'x',at:'2026-11-03',note:''}}))});
test('crew receives source-backed readback only after server-protected job contains exact event',async()=>{const f=fixture();const r=await projectRoleExchange(f);assert.equal(r.sourceVerified,true);assert.equal(r.deliveryState,'readback_verified');assert.equal(r.acknowledgment,'unverified');assert.equal(r.action.status,'not_verified');assert.equal(r.executionAuthority,false)});
test('office receives same scoped evidence without conferring completion',async()=>{const f=fixture({role:'admin',subject:'office_01'});const r=await projectRoleExchange(f);assert.equal(r.direction,'core_to_role');assert.equal(r.sourceVerified,true);assert.equal(r.action.status,'not_verified')});
test('office principal cannot rely on reporter assignment for job visibility',async()=>{
 const f=fixture({role:'member',subject:'office_02'});
 let observed=null;
 f.assignmentCheck=async({actorId})=>actorId==='crew_01';
 f.officeAccessCheck=async({authorization,jobId,revision})=>{
  observed={subject:authorization.subject,jobId,revision};return false;
 };
 await assert.rejects(projectRoleExchange(f),/Office job access not verified/);
 assert.deepEqual(observed,{subject:'office_02',jobId:'job_01',revision:3});
});
test('office projection fails closed without independent access service',async()=>{
 const f=fixture({role:'admin',subject:'office_01'});
 delete f.officeAccessCheck;
 await assert.rejects(projectRoleExchange(f),/office job access service/);
});
test('crew reads need no office authority and cannot gain an office receipt',async()=>{
 const f=fixture();delete f.officeAccessCheck;
 const r=await projectRoleExchange(f);
 assert.equal(r.sourceVerified,true);
 assert.equal(r.direction,'role_to_core');
 assert.equal(r.action.status,'not_verified');
});
test('mismatched event timestamp never earns verified source status',async()=>{
 const f=fixture();
 f.job.fieldUpdates[0].eventAt='2026-11-03T07:59:59Z';
 f.db={prepare:sql=>({bind:()=>({first:async()=>sql.includes('business_memberships WHERE')?{role:'member'}:{revision:3,payload:JSON.stringify(f.job),deleted_at:null}})})};
 const r=await projectRoleExchange(f);
 assert.equal(r.sourceVerified,false);
 assert.equal(r.deliveryState,'local_draft');
 assert.equal(r.action.status,'not_verified');
});
test('offline local event does not invent cloud delivery',async()=>{const f=fixture({recordEvent:false});assert.equal((await projectRoleExchange(f)).deliveryState,'local_draft')});
test('unverified queued state never reports success',async()=>{const f=fixture({recordEvent:false});f.event={...f.event,deliveryState:'queued'};assert.equal((await projectRoleExchange(f)).deliveryState,'unverified')});
test('foreign business record fails closed',async()=>{const f=fixture({otherBusiness:true});await assert.rejects(projectRoleExchange(f),/identity conflicts/)});
test('revoked/unauthorized membership fails at database guard',async()=>{const f=fixture({role:'viewer'});await assert.rejects(projectRoleExchange(f),/office|Crew report/)});
test('assignment rejection prevents private job projection',async()=>{const f=fixture();f.assignmentCheck=async()=>false;await assert.rejects(projectRoleExchange(f),/assignment/)});
test('stale event tuple does not imply updated source',async()=>{const f=fixture({revision:2});assert.equal((await projectRoleExchange(f)).sourceVerified,false)});
test('deleted record cannot be presented',async()=>{const f=fixture({deleted:true});await assert.rejects(projectRoleExchange(f),/unavailable/)});
test('no false receipt from arbitrary action reference',async()=>{const f=fixture();f.event={...f.event,actionReceiptRef:'receipt_1'};f.readReceipt=async()=>({verified:false});assert.equal((await projectRoleExchange(f)).action.status,'not_verified')});
test('matching verified internal receipt is distinct from acknowledgment',async()=>{const f=fixture();f.event={...f.event,actionReceiptRef:'receipt_1'};f.readReceipt=async()=>({verified:true,jobId:'job_01',businessId:'business_01',eventId:'event_01'});const r=await projectRoleExchange(f);assert.equal(r.action.status,'verified_internal_action');assert.equal(r.acknowledgment,'unverified')});
test('wrong principal and role body do not impersonate membership',async()=>{const f=fixture();f.principal={subject:'crew_01',issuer:'issuer',verified:false};await assert.rejects(projectRoleExchange(f),/Authentication required/)});

test('missing event is rejected before assignment or receipt lookup',async()=>{const f=fixture();delete f.event;let assignments=0,receipts=0;f.assignmentCheck=async()=>{assignments++;return true};f.readReceipt=async()=>{receipts++;return {verified:true}};await assert.rejects(projectRoleExchange(f),/Report scope or source invalid/);assert.equal(assignments,0);assert.equal(receipts,0)});
test('duplicate event tuple cannot verify delivery or request a receipt',async()=>{const f=fixture();f.job.fieldUpdates.push({...f.job.fieldUpdates[0]});f.db={prepare:sql=>({bind:()=>({first:async()=>sql.includes('business_memberships WHERE')?{role:'member'}:{revision:3,payload:JSON.stringify(f.job)}})})};let receipts=0;f.event={...f.event,actionReceiptRef:'receipt_1'};f.readReceipt=async()=>{receipts++;return {verified:true}};const r=await projectRoleExchange(f);assert.equal(r.sourceVerified,false);assert.equal(r.action.status,'not_verified');assert.equal(receipts,0)});
test('receipt for another business job or event never verifies the response',async()=>{for(const change of [{businessId:'other_business'},{jobId:'other_job'},{eventId:'other_event'}]){const f=fixture();f.event={...f.event,actionReceiptRef:'receipt_1'};f.readReceipt=async()=>({verified:true,jobId:'job_01',businessId:'business_01',eventId:'event_01',...change});const r=await projectRoleExchange(f);assert.equal(r.action.status,'not_verified');assert.equal(r.acknowledgment,'unverified')}});
test('duplicate source events prevent a verified projection',async()=>{
 const f=fixture();f.job.fieldUpdates.push({...f.job.fieldUpdates[0]});
 // Replace the server readback fixture with the duplicated current job record.
 f.db={prepare:sql=>({bind:()=>({first:async()=>sql.includes('business_memberships WHERE')?{role:'member'}:{revision:3,payload:JSON.stringify(f.job),deleted_at:null}})})};
 assert.equal((await projectRoleExchange(f)).sourceVerified,false);
});
test('job readback does not independently prove authorship or consent',async()=>{
 const f=fixture();const r=await projectRoleExchange(f);
 assert.equal(r.actorAttributionVerified,false);
 assert.equal(r.acknowledgment,'unverified');
});
