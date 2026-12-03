import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fail, writeJson, writeCsv } from './common.mjs';

export function packageWorker(request) {
  const worker=fileURLToPath(new URL('./package_worker.py',import.meta.url));
  return new Promise((resolve,reject)=>{
    const child=spawn('python3',[worker],{stdio:['pipe','pipe','inherit']});
    let output='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{output+=chunk;});
    child.on('error',reject);
    child.on('close',code=>{
      if(code!==0){reject(new Error('Package worker exited with status '+code));return;}
      try {resolve(JSON.parse(output));} catch(error){reject(error);}
    });
    child.stdin.on('error',reject);
    child.stdin.end(JSON.stringify(request));
  });
}

export async function inspectPackage(file,destination,options={}) {
  const output=path.resolve(destination||'output/inspection');
  if(fs.lstatSync(output,{throwIfNoEntry:false}))fail('Inspection output already exists: '+output);
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'app-package-inspect-'));
  let report;
  try {
    report=await packageWorker({command:'inspect',file:path.resolve(file),work,options});
    report.scripts.forEach(script=>delete script.decodedFile);
  } finally {fs.rmSync(work,{recursive:true,force:true});}
  const summary={files:report.files.length,bytes:report.files.reduce((sum,row)=>sum+row.bytes,0),
    resources:report.files.filter(row=>row.resourceType).length,images:report.files.filter(row=>row.resourceType==='image').length,
    nativeBinaries:report.files.filter(row=>row.native).length,decodedScripts:report.scripts.length,
    coverageIssues:report.errors.length+(report.crypto.coverage||[]).length};
  report={version:1,createdAt:new Date().toISOString(),...report,summary};
  writeJson(path.join(output,'inspection.json'),report);
  writeCsv(path.join(output,'files.csv'),report.files,['path','archivePath','category','resourceType','bytes','decodedBytes','encoding','sha256','decodedSha256']);
  writeCsv(path.join(output,'native.csv'),report.files.filter(row=>row.native).map(row=>({path:row.path,...row.native})),['path','format','architecture','bits','encrypted','uuid','buildId']);
  writeCsv(path.join(output,'coverage.csv'),[...report.errors,...report.crypto.coverage],['file','kind','message']);
  fs.writeFileSync(path.join(output,'report.md'),`# 安装包检查\n\n- 格式：${report.packageType}\n- 包标识：${report.metadata.packageId||'未知'}\n- 版本：${report.metadata.version||'未知'}\n- 引擎线索：${report.engines.map(row=>row.name).join('、')||'无'}\n- 文件：${summary.files}；图片：${summary.images}；原生二进制：${summary.nativeBinaries}\n- 覆盖问题：${summary.coverageIssues}，见 coverage.csv。\n\n完整文件清单、原始/解封装内容哈希见 files.csv，二进制信息见 native.csv。引擎名称来自路径或配置线索。DEX、Assets.car、Unity/Unreal 资源容器和不支持的加密内容仅按文件统计和比较，不展开内部对象。crypto-info 可单独输出已验证的密钥。\n`,{mode:0o600});
  return {report:path.join(output,'report.md'),data:path.join(output,'inspection.json'),packageType:report.packageType,metadata:report.metadata,engines:report.engines,summary};
}

export function extractPackage(file,destination,options={}) {
  return packageWorker({command:'extract',file:path.resolve(file),out:path.resolve(destination),options});
}
