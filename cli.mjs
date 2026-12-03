#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { loadConfig, readJson, writeJson, fail } from './lib/common.mjs';
import { renameName, propertySettings } from './lib/rules.mjs';
import { compare, identicalScripts } from './lib/compare.mjs';
import { cryptoInfo } from './lib/crypto.mjs';
import { inspectPackage, extractPackage } from './lib/package.mjs';
import { audit, deletePlan } from './lib/audit.mjs';
import { migrationPlan } from './lib/migrate.mjs';
import { applyPlan, rollback } from './lib/transaction.mjs';

const help=`App Package Tools — APK/IPA inspection, extraction, comparison and TypeScript migration

Usage: app-package <command> [options]
       node cli.mjs <command> [options]

  init          --out config.local.json [--project /path/to/project] [--kind rename|cocos|cocos-rename]
  inspect       --file /path/to/app.apk-or-ipa [--out report-directory]
  extract       --file /path/to/app.apk-or-ipa --out new-directory
  compare       --left /path/to/app.apk --right /path/to/app.ipa [--out report-directory]
                or --config config.local.json [--out report-directory] [--keep-decoded]
  crypto-info   --file /path/to/app.ipa-or-apk [--out crypto.local.json]
                [--max-key-candidates 4096] [--max-probe-bytes 1048576] [--max-key-work 12000000]
  audit         --config config.local.json [--comparison comparison.json]
  identical     --config config.local.json [--comparison comparison.json]
  rule-preview  --config config.local.json --name hsm_Foo [--name Foo_hsm] [--kind names|properties|methods]
                [--visibility public|private|protected]
  plan          --config config.local.json [--comparison comparison.json] [--out directory]
  rename        --config rename.local.json [--project /path/to/project] (--yes | --dry-run)
                [--allow-review] [--comparison comparison.json] [--out directory]
  delete-plan   --config config.local.json [--audit audit.json] --select 'assets/path/*.png'
                [--select another/path.png] [--interactive] [--out directory]
  apply         --plan /path/plan.json --yes [--allow-review]
  rollback      --receipt /path/transaction/receipt.json --yes

compare and audit only produce reports. plan and delete-plan only produce plans.
rename generates and applies a fresh migration in one command; --dry-run only previews it.
apply changes the configured source project; rollback restores backed-up files.
Paths in configuration are relative to the configuration file. --out is relative to cwd.
crypto-info also accepts --ipa or --apk as aliases for --file. Supply one input only.
inspect and extract accept the same input aliases. No source project or config is required.
Package commands accept --max-file-bytes and --max-total-bytes to set read limits.
--project overrides the configuration project, relative to cwd, for configuration commands.
See README.md for configuration, glob captures and coverage limits.
`;
const command=process.argv[2]||'help';
try {
  const {values,positionals}=parseArgs({args:process.argv.slice(3),options:{
    config:{type:'string'},out:{type:'string'},project:{type:'string'},comparison:{type:'string'},audit:{type:'string'},file:{type:'string'},ipa:{type:'string'},apk:{type:'string'},left:{type:'string'},right:{type:'string'},
    'max-file-bytes':{type:'string'},'max-total-bytes':{type:'string'},
    'max-key-candidates':{type:'string'},'max-probe-bytes':{type:'string'},'max-key-work':{type:'string'},
    name:{type:'string',multiple:true},kind:{type:'string'},visibility:{type:'string'},select:{type:'string',multiple:true},plan:{type:'string'},receipt:{type:'string'},
    yes:{type:'boolean'},'dry-run':{type:'boolean'},'allow-review':{type:'boolean'},'keep-decoded':{type:'boolean'},interactive:{type:'boolean'},help:{type:'boolean'}
  },allowPositionals:true});
  if(positionals.length)fail('Unexpected arguments: '+positionals.join(' '));
  const required=key=>values[key]||fail('Missing --'+key);
  const limits={};
  for(const [flag,key] of [['max-key-candidates','maxKeyCandidates'],['max-probe-bytes','maxProbeBytes'],['max-key-work','maxKeyWork'],['max-file-bytes','maxFileBytes'],['max-total-bytes','maxTotalBytes']])if(values[flag]!==undefined) {
    const value=Number(values[flag]);
    if(!Number.isSafeInteger(value)||value<=0)fail('--'+flag+' must be a positive integer.');
    limits[key]=value;
  }
  if(values['dry-run']&&command!=='rename')fail('--dry-run is supported by rename only.');
  if(values.project&&['apply','rollback'].includes(command))fail('--project cannot override a saved plan or receipt.');
  let result;
  if(command==='help'||command==='--help'||values.help) {
    process.stdout.write(help);
  } else if(command==='init') {
    const destination=path.resolve(values.out||'config.local.json');
    if(fs.existsSync(destination))fail('Configuration already exists: '+destination);
    if(values.kind&&!['rename','cocos','cocos-rename'].includes(values.kind))fail('--kind for init must be rename, cocos or cocos-rename.');
    const template=readJson(fileURLToPath(new URL('./examples/'+(values.kind||'config')+'.example.json',import.meta.url)));
    if(template.migration||values.project)template.project=path.resolve(values.project||process.cwd());
    if(template.migration?.uuid.mode&&template.migration.uuid.mode!=='keep')template.migration.uuid.namespace=crypto.randomUUID();
    writeJson(destination,template);result={configuration:destination};
  } else if(['crypto-info','inspect','extract'].includes(command)) {
    const inputs=['file','ipa','apk'].filter(key=>values[key]!==undefined);
    if(inputs.length!==1)fail(command+' requires exactly one of --file, --ipa or --apk.');
    const file=required(inputs[0]);
    if(command==='crypto-info')result=await cryptoInfo(file,values.out,limits);
    if(command==='inspect')result=await inspectPackage(file,values.out,limits);
    if(command==='extract')result=await extractPackage(file,required('out'),limits);
  } else if(command==='apply') {
    result=applyPlan(required('plan'),{yes:values.yes,allowReview:values['allow-review']});
  } else if(command==='rollback') {
    result=rollback(required('receipt'),{yes:values.yes});
  } else if(['compare','audit','identical','rule-preview','plan','rename','delete-plan'].includes(command)) {
    if(command==='rename'&&!values['dry-run']&&!values.yes)fail('rename requires --yes to modify the project, or --dry-run to preview.');
    if((values.left||values.right)&&command!=='compare')fail('--left and --right are supported by compare only.');
    if(command==='compare'&&values.config&&(values.left||values.right))fail('Use --config or --left/--right, not both.');
    const config=command==='compare'&&!values.config
      ? {version:1,project:values.project?fs.realpathSync(path.resolve(values.project)):null,base:process.cwd(),output:path.resolve(values.out||'output'),comparison:{left:{file:required('left')},right:{file:required('right')}}}
      : loadConfig(required('config'),{project:values.project,requireProject:!['compare','identical','rule-preview'].includes(command)});
    if(command==='compare') {
      if(values.out)config.output=path.resolve(values.out);
      config.comparison={...config.comparison,...limits};
    }
    const comparison=values.comparison||path.join(config.output,'comparison/comparison.json');
    if(values.comparison&&!fs.existsSync(comparison))fail('Comparison file does not exist: '+comparison);
    if(command==='compare')result=await compare(config,{keepDecoded:values['keep-decoded']});
    if(command==='audit')result=audit(config,comparison);
    if(command==='identical')result=identicalScripts(config,comparison);
    if(command==='rule-preview') {
      if(!values.name?.length)fail('Provide one or more --name values without .ts extension.');
      if(values.kind&&!['names','properties','methods'].includes(values.kind))fail('--kind must be names, properties or methods.');
      const kind=values.kind||'names';
      const memberKind=kind!=='names';
      if(values.visibility&&!memberKind)fail('--visibility requires --kind properties or methods.');
      const visibility=values.visibility||'public';
      const settings=memberKind?propertySettings(config.migration?.[kind],visibility,kind):config.migration?.names;
      const disabled=memberKind&&settings.byVisibility?.[visibility]?.enabled===false;
      result=values.name.map(name=>({before:name,...(memberKind?{visibility}:{}),...(disabled?{value:name,matched:false,enabled:false}:renameName(name,settings))}));
    }
    if(command==='plan')result=migrationPlan(config,fs.existsSync(comparison)?comparison:null,values.out);
    if(command==='rename') {
      const generated=migrationPlan(config,fs.existsSync(comparison)?comparison:null,values.out);
      result={...generated,dryRun:!!values['dry-run']};
      if(!values['dry-run']) {
        if(generated.summary.reviewItems&&!values['allow-review'])fail('Migration has review items; no project files were modified. Read '+path.join(path.dirname(generated.file),'review.md')+' and resolve them, or rerun rename with --allow-review --yes after review.');
        result={...result,...applyPlan(generated.file,{yes:true,allowReview:values['allow-review']})};
      }
    }
    if(command==='delete-plan') {
      const auditFile=values.audit||path.join(config.output,'audit/audit.json');
      const selectors=[...(values.select||[])];
      if(values.interactive) {
        if(!stdin.isTTY)fail('--interactive requires a terminal. Use --select for non-interactive execution.');
        const report=readJson(auditFile),input=createInterface({input:stdin,output:stdout});
        try {
          for(const item of report.resources.filter(r=>r.source&&r.status==='no-local-reference')) {
            const answer=(await input.question(`Plan deletion of ${item.source} and its .meta? [y/N] `)).trim().toLowerCase();
            if(answer==='y'||answer==='yes')selectors.push(item.source);
          }
        } finally {input.close();}
        if(!selectors.length)fail('No resources selected; no deletion plan was generated.');
      }
      result=deletePlan(config,auditFile,selectors,values.out);
      result={file:result.file,summary:{fileOperations:result.plan.changes.length,resources:result.plan.details.resources.length}};
    }
  } else fail('Unknown command: '+command+'. Run help for usage.');
  if(result)process.stdout.write(JSON.stringify(result,null,2)+'\n');
} catch(error) {
  process.stderr.write('Error: '+error.message+'\n');
  process.exitCode=1;
}
