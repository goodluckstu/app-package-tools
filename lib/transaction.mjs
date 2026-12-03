import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hash, inside, walk, slash, writeJson, readJson, fail } from './common.mjs';
import { selected } from './rules.mjs';

function permitted(relative) {
  if (relative.split('/').some(part => ['.git','node_modules','pods','.aws','.codex','.agents','vendor','third-party','third_party','engine','native','spine-runtimes'].includes(part.toLowerCase()) || /\.(?:framework|xcframework)$/i.test(part)) || /\.(?:ipa|apk|aab|apks|a|dylib|so|dll)$/i.test(relative)) fail(`Protected vendor, SDK or private path: ${relative}`);
}
function occupiedBySource(project,relative,sources) {
  if(sources.has(relative))return true;
  const target=inside(project,relative);
  if(!fs.existsSync(target))return false;
  const actual=fs.realpathSync(target);
  return [...sources].some(source=>fs.existsSync(inside(project,source))&&fs.realpathSync(inside(project,source))===actual);
}
export function scanScope(project, scope) {
  return walk(project).filter(file=>selected(slash(path.relative(project,file)),scope.include,scope.exclude)).map(file=>({path:slash(path.relative(project,file)),sha256:hash(fs.readFileSync(file))})).sort((a,b)=>a.path.localeCompare(b.path,'en'));
}
export function makePlan(config, kind, updates, scope, details, destination) {
  const project=fs.realpathSync(config.project), id=new Date().toISOString().replaceAll(/[:.]/g,'-')+'-'+crypto.randomBytes(3).toString('hex');
  const folder=path.resolve(destination||path.join(config.output,'plans',kind+'-'+id));
  const within=slash(path.relative(project,path.join(folder,'plan.json')));
  if(!within.startsWith('../')&&selected(within,scope.include,scope.exclude))fail('Plan output is inside the project scan scope. Choose a directory outside that scope.');
  if (fs.existsSync(folder)) fail(`Plan directory already exists: ${folder}`);
  fs.mkdirSync(path.join(folder,'blobs'),{recursive:true,mode:0o700});
  const sources=new Set(), targets=new Set(), changes=[];
  for (const update of updates) {
    const before=update.beforePath||null, after=update.afterPath||null;
    if (!before&&!after) fail('Empty file operation.');
    for(const value of [before,after].filter(Boolean)) { permitted(value); inside(project,value); }
    if(before&&sources.has(before)) fail(`Duplicate plan source: ${before}`);
    if(after&&targets.has(after.toLowerCase())) fail(`Case-insensitive destination collision: ${after}`);
    if(before)sources.add(before); if(after)targets.add(after.toLowerCase());
    const old=before?fs.readFileSync(inside(project,before)):null;
    const next=after?Buffer.from(update.content):null;
    const beforeSha=old?hash(old):null, afterSha=next?hash(next):null;
    if(before===after&&beforeSha===afterSha)continue;
    if(next) {
      const blob=path.join(folder,'blobs',afterSha);
      if(!fs.existsSync(blob)) fs.writeFileSync(blob,next,{mode:0o600});
    }
    changes.push({beforePath:before,afterPath:after,beforeSha256:beforeSha,afterSha256:afterSha,mode:before?fs.statSync(inside(project,before)).mode&0o777:0o644});
  }
  const actualSources=new Set(changes.map(c=>c.beforePath).filter(Boolean));
  for(const change of changes) if(change.afterPath&&change.afterPath!==change.beforePath&&fs.existsSync(inside(project,change.afterPath))&&!occupiedBySource(project,change.afterPath,actualSources)) fail(`Destination already exists: ${change.afterPath}`);
  const snapshot=scanScope(project,scope);
  const plan={version:1,id,kind,project,createdAt:new Date().toISOString(),scope,snapshot,snapshotSha256:hash(JSON.stringify(snapshot)),changes,details};
  writeJson(path.join(folder,'plan.json'),plan);
  fs.writeFileSync(path.join(folder,'review.md'),`# ${kind==='migration'?'脚本身份迁移':'资源删除'}计划\n\n项目：${project}\n\n文件操作：${changes.length}\n\n${kind==='migration'?`脚本改名：${details.scripts?.filter(s=>s.beforePath!==s.path).length||0}；UUID 更新：${details.scripts?.filter(s=>s.previousUuid!==s.uuid).length||0}；属性改名：${details.properties?.length||0}；方法改名：${details.methods?.length||0}；跳过方法：${details.skippedMethods?.length||0}；跳过契约属性：${details.skippedProperties?.length||0}。\n\n`:''}计划不修改项目。执行前核对 plan.json 和此目录内的清单，再运行 apply --plan "${path.join(folder,'plan.json')}" --yes。执行会重新核对文件快照并备份。\n\n${changes.map(c=>`- ${c.beforePath||'(new)'} → ${c.afterPath||'(delete)'}`).join('\n')}\n\n审阅项：\n\n${(details.reviewItems||[]).map(item=>'- '+JSON.stringify(item)).join('\n')||'- 无本地歧义项。服务器及远程资源仍需配套核实。'}\n`,{mode:0o600});
  return {file:path.join(folder,'plan.json'),plan};
}
function atomicWrite(file, bytes, mode) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temporary=file+'.app-package-'+crypto.randomBytes(6).toString('hex')+'.tmp';
  try { fs.writeFileSync(temporary,bytes,{flag:'wx',mode}); fs.renameSync(temporary,file); }
  finally { if(fs.existsSync(temporary))fs.unlinkSync(temporary); }
}
function restore(receipt, directory) {
  for(const change of receipt.changes) if(change.afterPath) {
    const file=inside(receipt.project,change.afterPath);
    if(fs.existsSync(file)) fs.unlinkSync(file);
  }
  for(const change of receipt.changes) if(change.beforePath) {
    const backup=inside(path.join(directory,'before'),change.beforePath);
    const bytes=fs.readFileSync(backup);
    if(hash(bytes)!==change.beforeSha256) fail(`Backup checksum mismatch: ${change.beforePath}`);
    atomicWrite(inside(receipt.project,change.beforePath),bytes,change.mode);
  }
}
export function applyPlan(file, {yes=false,allowReview=false}={}) {
  if(!yes)fail('Execution requires --yes after reviewing the generated plan.');
  const absolute=fs.realpathSync(file),plan=readJson(absolute),directory=path.dirname(absolute);
  if(plan.version!==1||!Array.isArray(plan.changes)||!plan.scope)fail('Unsupported plan.');
  if(plan.details?.reviewItems?.length&&!allowReview)fail('This plan has review items. Resolve them, or explicitly use --allow-review after review.');
  const root=fs.realpathSync(plan.project);
  if(root!==plan.project)fail('Project root has changed. Generate a new plan.');
  const snapshot=scanScope(root,plan.scope);
  if(hash(JSON.stringify(snapshot))!==plan.snapshotSha256)fail('Project files changed after planning. Generate a fresh plan; no files were modified.');
  const beforePaths=new Set(plan.changes.map(c=>c.beforePath).filter(Boolean));
  for(const change of plan.changes) {
    for(const value of [change.beforePath,change.afterPath].filter(Boolean)){permitted(value);inside(root,value);}
    if(change.beforePath&&hash(fs.readFileSync(inside(root,change.beforePath)))!==change.beforeSha256)fail(`Source changed: ${change.beforePath}`);
    if(change.afterPath) {
      const blob=path.join(directory,'blobs',change.afterSha256);
      if(!/^[\da-f]{64}$/.test(change.afterSha256)||hash(fs.readFileSync(blob))!==change.afterSha256)fail(`Plan content checksum mismatch: ${change.afterPath}`);
      if(fs.existsSync(inside(root,change.afterPath))&&!occupiedBySource(root,change.afterPath,beforePaths))fail(`Destination appeared: ${change.afterPath}`);
    }
  }
  const transaction=path.join(directory,'transaction');
  if(fs.existsSync(transaction))fail('This plan was already applied or attempted. Read its transaction receipt.');
  fs.mkdirSync(path.join(transaction,'before'),{recursive:true,mode:0o700});
  const receipt={version:1,id:plan.id,project:root,kind:plan.kind,status:'prepared',createdAt:new Date().toISOString(),plan:absolute,changes:plan.changes};
  for(const change of plan.changes) if(change.beforePath) {
    const backup=inside(path.join(transaction,'before'),change.beforePath);
    fs.mkdirSync(path.dirname(backup),{recursive:true,mode:0o700});
    fs.copyFileSync(inside(root,change.beforePath),backup);fs.chmodSync(backup,0o600);
  }
  const receiptFile=path.join(transaction,'receipt.json');writeJson(receiptFile,receipt);
  try {
    for(const change of plan.changes) if(change.beforePath)fs.unlinkSync(inside(root,change.beforePath));
    for(const change of plan.changes) if(change.afterPath)atomicWrite(inside(root,change.afterPath),fs.readFileSync(path.join(directory,'blobs',change.afterSha256)),change.mode);
    receipt.status='applied';receipt.appliedAt=new Date().toISOString();writeJson(receiptFile,receipt);
  } catch(error) {
    try { restore(receipt,transaction);receipt.status='restored-after-error';writeJson(receiptFile,receipt); }
    catch(restoreError) { receipt.status='recovery-required';writeJson(receiptFile,receipt);throw new Error(`Apply failed and recovery is incomplete. Receipt: ${receiptFile}. ${restoreError.message}`); }
    throw new Error(`Apply failed; original files were restored. ${error.message}`);
  }
  return {receipt:receiptFile,changedFiles:plan.changes.length};
}
export function rollback(file, {yes=false}={}) {
  if(!yes)fail('Rollback requires --yes.');
  const absolute=fs.realpathSync(file),receipt=readJson(absolute),directory=path.dirname(absolute);
  if(receipt.version!==1||receipt.status!=='applied')fail('Receipt is not an applied transaction.');
  const afterPaths=new Set(receipt.changes.map(c=>c.afterPath).filter(Boolean));
  for(const change of receipt.changes) {
    for(const value of [change.beforePath,change.afterPath].filter(Boolean)){permitted(value);inside(receipt.project,value);}
    if(change.afterPath) {
      const current=inside(receipt.project,change.afterPath);
      if(!fs.existsSync(current)||hash(fs.readFileSync(current))!==change.afterSha256)fail(`File changed since apply; rollback refused: ${change.afterPath}`);
    }
    if(change.beforePath) {
      if(fs.existsSync(inside(receipt.project,change.beforePath))&&!occupiedBySource(receipt.project,change.beforePath,afterPaths))fail(`A new file occupies the old path: ${change.beforePath}`);
      if(hash(fs.readFileSync(inside(path.join(directory,'before'),change.beforePath)))!==change.beforeSha256)fail(`Backup changed: ${change.beforePath}`);
    }
  }
  restore(receipt,directory);receipt.status='rolled-back';receipt.rolledBackAt=new Date().toISOString();writeJson(absolute,receipt);
  return {receipt:absolute,status:receipt.status};
}
