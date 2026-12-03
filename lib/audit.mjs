import fs from 'node:fs';
import path from 'node:path';
import { builtInExcludes, walk, slash, readJson, metadataIds, uuidForms, hash, writeJson, writeCsv, loadTypeScript, groupBy, fail } from './common.mjs';
import { selected, matches } from './rules.mjs';
import { scanScope, makePlan } from './transaction.mjs';

const assetText = new Set(['.meta','.prefab','.scene','.json','.mtl','.material','.anim','.pac','.effect']);
export function buildAssetGraph(config) {
  const project=config.project, ts=loadTypeScript(project), settings=config.audit||{};
  // Vendor sources remain read-only, but their resource references still count.
  const excludes=[...builtInExcludes.filter(p=>!['**/vendor/**','**/third-party/**','**/third_party/**','**/sdk/**','**/engine/**','**/native/**','**/spine-runtimes/**'].includes(p)),...(settings.exclude||[])];
  const files=walk(path.join(project,'assets')).filter(file=>!matches(slash(path.relative(project,file)),excludes));
  const ids=new Map(), meta=new Map(), reverse=new Map(), literals=[], coverage=[];
  function add(source,target,kind,line=0) {
    if(source===target)return;
    const record={file:slash(path.relative(project,source)),target:slash(path.relative(project,target)),kind,line};
    if(!reverse.has(target))reverse.set(target,[]);
    if(!reverse.get(target).some(r=>r.file===record.file&&r.kind===kind&&r.line===line))reverse.get(target).push(record);
  }
  for(const file of files.filter(f=>f.endsWith('.meta'))) {
    let data;try{data=readJson(file);}catch{coverage.push({file:slash(path.relative(project,file)),kind:'unreadable-metadata'});continue;}
    const owner=file.slice(0,-5);meta.set(owner,data);
    for(const uuid of metadataIds(data))for(const value of uuidForms(uuid)) {
      if(!ids.has(value))ids.set(value,new Set());ids.get(value).add(owner);
    }
  }
  function reference(source,value,kind,line) { if(ids.has(value))for(const owner of ids.get(value))add(source,owner,kind,line); }
  for(const file of files) {
    const extension=path.extname(file),owner=extension==='.meta'?file.slice(0,-5):file;
    if(assetText.has(extension)) {
      let text,data;try{text=fs.readFileSync(file,'utf8');data=JSON.parse(text);}catch{
        if(extension==='.effect'&&text?.startsWith('CCEffect')) {
          for(const match of text.matchAll(/[A-Za-z0-9+/_@-]{22,}/g))reference(owner,match[0],'effect-uuid',text.slice(0,match.index).split('\n').length);
        } else coverage.push({file:slash(path.relative(project,file)),kind:'unparsed-asset'});
        continue;
      }
      function visit(value) {
        if(typeof value==='string') {
          if(ids.has(value)) {
            const position=text.indexOf(JSON.stringify(value));
            reference(owner,value,extension==='.meta'?'metadata':'uuid',position<0?0:text.slice(0,position).split('\n').length);
          } else if(extension!=='.meta'&&value.includes('/'))literals.push({file:slash(path.relative(project,owner)),line:0,value,dynamic:false});
        }
        else if(value&&typeof value==='object')Object.values(value).forEach(visit);
      }
      visit(data);
    }
    if(/\.(?:ts|js|mjs|cjs)$/.test(file)) {
      const sf=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,file.endsWith('.ts')?ts.ScriptKind.TS:ts.ScriptKind.JS);
      if(sf.parseDiagnostics.length)coverage.push({file:slash(path.relative(project,file)),kind:'unparsed-code'});
      function visit(node) {
        if(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node)) {
          const value=node.text,line=sf.getLineAndCharacterOfPosition(node.getStart(sf)).line+1;
          reference(owner,value,'code-uuid',line);
          literals.push({file:slash(path.relative(project,file)),line,value,dynamic:false});
        } else if(ts.isTemplateExpression(node)) {
          const prefix=node.head.text;
          if(prefix.includes('/'))literals.push({file:slash(path.relative(project,file)),line:sf.getLineAndCharacterOfPosition(node.getStart(sf)).line+1,value:prefix,dynamic:true});
        }
        ts.forEachChild(node,visit);
      }
      visit(sf);
    }
    if(extension==='.atlas') {
      fs.readFileSync(file,'utf8').split(/\r?\n/).forEach((line,index)=>{
        if(!line||/^\s/.test(line)||line.includes(':'))return;
        const target=path.resolve(path.dirname(file),line.trim());
        if(target.startsWith(project+path.sep)&&fs.existsSync(target)&&/\.(?:png|jpe?g|webp)$/i.test(target))add(file,target,'spine-page',index+1);
      });
      for(const suffix of ['.json','.skel']) {
        const skeleton=file.slice(0,-6)+suffix;
        if(fs.existsSync(skeleton)&&meta.get(skeleton)?.importer==='spine-data')add(skeleton,file,'spine-atlas');
      }
    }
    if(extension==='.fnt')fs.readFileSync(file,'utf8').split(/\r?\n/).forEach((line,index)=>{
      const match=/\bfile="([^"]+)"/.exec(line);
      if(match) {const target=path.resolve(path.dirname(file),match[1]);if(target.startsWith(project+path.sep)&&fs.existsSync(target))add(file,target,'font-page',index+1);}
    });
  }
  const uuidCollisions=[...ids].filter(([uuid,owners])=>uuid.length===36&&owners.size>1).map(([uuid,owners])=>({uuid,files:[...owners].map(f=>slash(path.relative(project,f)))}));
  return {project,files,ids,meta,reverse,literals,coverage,uuidCollisions};
}
function pathHits(graph,file) {
  const relative=slash(path.relative(path.join(graph.project,'assets'),file)).replace(/\.[^/.]+$/,'');
  const parts=relative.split('/');
  const values=[relative,'assets/'+relative,'db://assets/'+relative,parts.slice(1).join('/')].filter(v=>v.includes('/'));
  return graph.literals.filter(item=>{
    const value=item.value.replace(/\/(?:spriteFrame|texture)$/,'').replace(/\.(?:png|jpe?g|webp|astc|pvr|ktx2?|pkm|etc|basis|ttf|otf|mp3|ogg|wav|m4a|json|skel|fnt|atlas)$/i,'');
    return item.dynamic?values.some(candidate=>candidate.startsWith(value)&&value.endsWith('/')):values.includes(value);
  });
}
function trace(graph,file) {
  const queue=[[file,[]]],seen=new Set([file]),consumers=[],companions=[],dynamic=[];
  while(queue.length) {
    const [current,chain]=queue.shift();
    for(const hit of pathHits(graph,current)) {
      const record={...hit,via:[...chain.map(e=>e.file),slash(path.relative(graph.project,current))]};
      (hit.dynamic?dynamic:consumers).push(record);
    }
    for(const ref of graph.reverse.get(current)||[]) {
      const source=path.join(graph.project,ref.file),next=[...chain,ref];
      if(/\.(?:prefab|scene|ts|js|mjs|cjs)$/.test(source)) {
        const entryHints=/\.prefab$/.test(source)?pathHits(graph,source):[];
        const parents=graph.reverse.get(source)||[];
        consumers.push({...ref,via:chain.map(e=>e.file),entryHints,prefabParents:parents});
      } else if(!seen.has(source)&&next.length<20) {seen.add(source);companions.push(ref);queue.push([source,next]);}
    }
  }
  const dedupe=rows=>[...new Map(rows.map(r=>[JSON.stringify(r),r])).values()];
  return {consumers:dedupe(consumers),companions:dedupe(companions),dynamic:dedupe(dynamic)};
}
export function audit(config,comparisonFile) {
  const comparison=readJson(comparisonFile);
  if(comparison.version!==1||!comparison.duplicateResources)fail('Expected a comparison.json generated by this tool.');
  const graph=buildAssetGraph(config),categories=config.audit?.categories||['game-image'];
  const groups=groupBy(comparison.duplicateResources.filter(r=>categories.includes(r.category)),r=>r.sha256);
  const sourceByHash=new Map();
  for(const file of graph.files.filter(f=>/\.(?:png|jpe?g|webp|astc|pvr|ktx2?|pkm|etc|basis|ttf|otf|mp3|ogg|wav|m4a)$/i.test(f))) {
    const digest=hash(fs.readFileSync(file));if(!sourceByHash.has(digest))sourceByHash.set(digest,[]);sourceByHash.get(digest).push(file);
  }
  const resources=[];
  for(const [digest,rows] of groups) {
    const candidates=new Set(rows.flatMap(row=>[...(graph.ids.get(row.leftUuid)||[]) ]).filter(f=>fs.existsSync(f)&&!f.endsWith('.meta')));
    if(!candidates.size)for(const file of sourceByHash.get(digest)||[])candidates.add(file);
    if(!candidates.size)for(const row of rows)for(const logical of row.leftResources||[]) {
      const [bundle,...rest]=logical.split('/');const folder=config.audit?.bundleAliases?.[bundle];
      if(!folder)continue;
      const stem=path.join(config.project,'assets',folder,...rest).replace(/\/(?:spriteFrame|texture)$/,'');
      for(const suffix of ['.png','.jpg','.jpeg','.webp','.ttf','.mp3'])if(graph.meta.has(stem+suffix))candidates.add(stem+suffix);
    }
    if(!candidates.size)resources.push({sha256:digest,category:rows[0].category,packageFiles:rows.map(r=>r.leftPath),source:null,status:'unmapped',consumers:[],dynamic:[],companions:[],direct:[]});
    for(const file of candidates) {
      const traced=trace(graph,file),direct=graph.reverse.get(file)||[],metadata=graph.meta.get(file);
      const status=traced.consumers.length?'referenced':traced.dynamic.length?'dynamic-review':direct.length?'companion-only':'no-local-reference';
      const currentSha256=hash(fs.readFileSync(file));
      resources.push({sha256:digest,currentSha256,matchesPackageBytes:currentSha256===digest,category:rows[0].category,packageFiles:rows.map(r=>r.leftPath),source:slash(path.relative(config.project,file)),uuid:metadata?.uuid||null,status,direct,...traced});
    }
  }
  const scope={include:['assets/**'],exclude:[...builtInExcludes,...(config.audit?.exclude||[])]};
  const snapshot=scanScope(config.project,scope);
  const summary=Object.fromEntries([...groupBy(resources,r=>r.status)].map(([status,rows])=>[status,rows.length]));
  const report={version:1,project:config.project,createdAt:new Date().toISOString(),comparison:path.resolve(comparisonFile),scope,snapshotSha256:hash(JSON.stringify(snapshot)),summary,resources,coverage:graph.coverage,uuidCollisions:graph.uuidCollisions,limits:['References in published remote bundles and server remote_config are not inspected.','An atlas/font dependency alone is not proof of runtime use. A prefab binding is not proof that a feature is currently visible.','Cocos auto-atlas filterUnused=false may package unused images. No resource is deleted by audit.']};
  const output=path.join(config.output,'audit');writeJson(path.join(output,'audit.json'),report);
  writeCsv(path.join(output,'resources.csv'),resources.map(r=>({...r,consumers:r.consumers.map(c=>`${c.file}:${c.line||0}`),direct:r.direct.map(d=>d.file),dynamic:r.dynamic.map(d=>`${d.file}:${d.line}`)})),['source','status','matchesPackageBytes','category','packageFiles','consumers','direct','dynamic','sha256','currentSha256','uuid']);
  fs.writeFileSync(path.join(output,'report.md'),`# 相同资源引用审计\n\n项目：${config.project}\n\n${Object.entries(summary).map(([key,value])=>`- ${key}: ${value}`).join('\n')}\n\n状态说明：referenced 有本地预制／场景／代码引用；dynamic-review 有动态路径可能命中；companion-only 只有 atlas／字体等配套依赖，不能单独删图；no-local-reference 未找到本地引用，可选择生成删除计划；unmapped 未定位源文件。\n\n解析覆盖问题：${graph.coverage.length}；重复 UUID：${graph.uuidCollisions.length}。存在这些问题时删除计划会阻止执行。\n\n远端包与服务器配置未核实。路径、UUID、消费者和完整链路见 audit.json；逐项清单见 resources.csv。\n`,{mode:0o600});
  return {report:path.join(output,'report.md'),data:path.join(output,'audit.json'),summary};
}
export function deletePlan(config,auditFile,patterns,destination) {
  const report=readJson(auditFile);
  if(report.version!==1||report.project!==config.project)fail('Audit project does not match this configuration.');
  if(report.coverage.length||report.uuidCollisions.length)fail('Audit has parse coverage issues or duplicate UUIDs. Resolve them before planning deletion.');
  if(hash(JSON.stringify(scanScope(config.project,report.scope)))!==report.snapshotSha256)fail('Project changed since audit. Run audit again.');
  const selectors=patterns.length?patterns:config.cleanup?.select||[];
  if(!selectors.length)fail('Select exact paths or globs with --select, edit cleanup.select, or use --interactive.');
  const chosen=report.resources.filter(r=>r.source&&matches(r.source,selectors));
  if(!chosen.length)fail('No audited resource matched the deletion selectors.');
  const blocked=chosen.filter(r=>r.status!=='no-local-reference');
  if(blocked.length)fail('Deletion blocked for referenced, ambiguous or companion resources: '+blocked.map(r=>r.source+' ('+r.status+')').join(', '));
  const unique=[...new Map(chosen.map(r=>[r.source,r])).values()],updates=[];
  for(const resource of unique)for(const file of [resource.source,resource.source+'.meta']) {
    if(!fs.existsSync(path.join(config.project,file)))fail('Missing image or metadata: '+file);
    updates.push({beforePath:file,afterPath:null});
  }
  const reviewItems=unique.filter(r=>r.matchesPackageBytes!==true).map(r=>({kind:'source-bytes-differ',file:r.source,message:'Source bytes differ from package bytes. Build image optimization may re-encode the file; verify the current image before deletion.'}));
  return makePlan(config,'delete',updates,report.scope,{resources:unique,reviewItems,limits:report.limits},destination);
}
