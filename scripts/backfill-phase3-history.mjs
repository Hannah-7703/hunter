// TEST-only administrative runner. Default is read-only preview.
import { createClient } from '@supabase/supabase-js';
import { createHash,randomUUID,randomBytes } from 'node:crypto';
import { readFileSync,writeFileSync,mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
process.loadEnvFile(path.join(root,'.env.local'));
assert.equal(new URL(process.env.SUPABASE_URL).hostname,'uexltlhwawgeywrcqrjf.supabase.co');
const args=process.argv.slice(2);assert(args.every(arg=>['--apply','--cluster'].includes(arg)));
const db=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_KEY,{auth:{persistSession:false}});
const out=path.join(root,'.local/phase-3-history');mkdirSync(out,{recursive:true});writeFileSync(path.join(out,'.gitignore'),'*\n');
// Compile only the existing pure shared helpers, using the installed compiler.
for(const name of ['domain','automaticLayout','historyBackfill']){
 const input=readFileSync(path.join(root,'src/shared',name+'.ts'),'utf8');
 writeFileSync(path.join(out,name+'.js'),ts.transpileModule(input,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText);
}
const {planHistoryNodes}=createRequire(import.meta.url)(path.join(out,'historyBackfill.js'));
async function checked(query){const result=await query;if(result.error)throw new Error('DATABASE_'+result.error.code);return result.data;}
async function all(table,columns){const result=[];for(let start=0;;start+=500){const data=await checked(db.from(table).select(columns).range(start,start+499));result.push(...data);if(data.length<500)return result;}}
const notes=await all('notes','id,user_id,created_at,key_points,cleaned_original,content_version');
const ops=await all('note_operations','user_id,note_id,operation_id,origin,stage,error_code');
const nodes=await all('mind_nodes','id,user_id,note_id,source_item_id,source_type,canvas_x,canvas_y,theme_id');
const themes=await all('themes','id,user_id,canvas_x,canvas_y');
const checkpoints=await all('scatter_cluster_checkpoints','user_id,version');
const pending=notes.filter(n=>Date.parse(n.created_at)<Date.parse('2026-11-03T00:00:00+08:00')&&!ops.some(o=>o.user_id===n.user_id&&o.note_id===n.id));
const report={target:'uexltlhwawgeywrcqrjf',mode:args.includes('--apply')?'apply':'preview',accounts:[]};
const clusterTasks=ops.filter(o=>o.origin==='historical_backfill'&&o.stage==='nodes_saved').map(o=>({userId:o.user_id,operationId:o.operation_id}));
for(const uid of [...new Set(pending.map(n=>n.user_id))]){
 const selected=pending.filter(n=>n.user_id===uid);
 assert(selected.every(n=>n.cleaned_original?.trim()),'CLEANED_TEXT_MUST_BE_COMPLETED_FIRST');
 const ownThemes=themes.filter(t=>t.user_id===uid);
 // This controlled first import is scoped to accounts without themes. Do not
 // silently bypass the normal existing-theme matching rule for another account.
 assert.equal(ownThemes.length,0,'EXISTING_THEMES_REQUIRE_MATCHING_PREFLIGHT');
 assert(!ops.some(o=>o.user_id===uid&&!['completed','invalid'].includes(o.stage)),'ACTIVE_OPERATIONS_REQUIRE_COMPLETION');
 const scope=selected.map(n=>({id:n.id,contentVersion:Number(n.content_version),keyPoints:n.key_points,operationId:randomUUID()}));
 const existing=nodes.filter(n=>n.user_id===uid&&n.source_type==='note_key_point'&&n.source_item_id&&n.note_id).map(n=>({id:n.id,noteId:n.note_id,sourceItemId:n.source_item_id,themeId:n.theme_id,canvasX:Number(n.canvas_x),canvasY:Number(n.canvas_y)}));
 const plan=planHistoryNodes(scope,existing,[]);
 const summary={account:createHash('sha256').update(uid).digest('hex').slice(0,8),notes:scope.length,points:plan.length,retained:plan.filter(p=>existing.some(n=>n.id===p.id)).length};
 if(args.includes('--apply')){
   const result=await checked(db.rpc('phase_3_backfill_history',{p_user_id:uid,p_notes:scope,p_nodes:plan,p_graph_version:Number(checkpoints.find(c=>c.user_id===uid)?.version??0)}));
   summary.created=result.created;summary.retained=result.retained;
   clusterTasks.push({userId:uid,operationId:result.clusterOperationId});
 }
 report.accounts.push(summary);
}
if(args.includes('--cluster')){
 report.clustering=[];
 for(const task of clusterTasks){
   const token=randomBytes(32).toString('hex'),hash=createHash('sha256').update(token).digest('hex');
   try{
     await checked(db.from('sessions').insert({user_uuid:task.userId,token_hash:hash,expires_at:new Date(Date.now()+300000).toISOString(),revoked:false}));
     const response=await fetch(`http://localhost:3107/api/operations/${task.operationId}/graph`,{method:'POST',headers:{Cookie:`hunter_session=${token}`,'X-Workspace-User':task.userId},signal:AbortSignal.timeout(90000)});
     const status=await response.json();assert.equal(response.status,200,'CLUSTER_HTTP_FAILED');
     report.clustering.push({stage:status.stage,errorCode:status.errorCode??null,outcome:status.clusterOutcome??null});
     writeFileSync(path.join(out,'result.json'),JSON.stringify(report,null,2));
     assert(!status.errorCode,'CLUSTER_'+status.errorCode);assert.equal(status.stage,'completed','CLUSTER_INCOMPLETE');
   }finally{await checked(db.from('sessions').delete().eq('user_uuid',task.userId).eq('token_hash',hash));}
 }
}
writeFileSync(path.join(out,args.includes('--apply')||args.includes('--cluster')?'result.json':'preview.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
