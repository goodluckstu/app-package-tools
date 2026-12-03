import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fail } from './common.mjs';

export async function cryptoInfo(file, destination, options={}) {
  const output=destination?path.resolve(destination):null;
  if(output&&fs.lstatSync(output,{throwIfNoEntry:false}))fail('Crypto report already exists: '+output);
  const worker=fileURLToPath(new URL('./package_worker.py',import.meta.url));
  const result=await new Promise((resolve,reject)=>{
    const child=spawn('python3',[worker],{stdio:['pipe','pipe','inherit']});
    let output='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{output+=chunk;});
    child.on('error',reject);
    child.on('close',code=>{
      if(code!==0){reject(new Error('Package crypto scan exited with status '+code));return;}
      try {resolve(JSON.parse(output));} catch(error){reject(error);}
    });
    child.stdin.on('error',reject);
    child.stdin.end(JSON.stringify({command:'crypto-info',file:path.resolve(file),options}));
  });
  if(output) {
    fs.mkdirSync(path.dirname(output),{recursive:true,mode:0o700});
    fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  return result;
}
