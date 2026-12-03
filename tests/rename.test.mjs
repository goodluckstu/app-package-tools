import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

const cli=fileURLToPath(new URL('../cli.mjs',import.meta.url));
const uuid='12345678-1234-4234-8234-123456789abc';

function fixture(t, files, migration={}) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'app-package-rename-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,'source project'),config=path.join(root,'settings','rename.json');
  const write=(file,value)=>{
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));
  };
  for(const [file,value] of Object.entries(files))write(path.join(project,file),value);
  write(config,{version:1,project:'missing-project',output:'../history',migration:{include:['assets/**/*.ts'],references:['assets/**','types/**/*.d.ts'],names:{enabled:false,select:'all'},uuid:{mode:'keep'},...migration}});
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8'});
  const rename=(...args)=>run('rename','--config',config,'--project','source project',...args);
  const ok=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);};
  const read=file=>fs.readFileSync(path.join(project,file),'utf8');
  return {root,project,config,write,run,rename,ok,read};
}

const memberRules={enabled:true,select:'all',case:'pascal',prefix:'card',byVisibility:{private:{case:'preserve',prefix:'_'}}};
const cocos={
  'types/cc.d.ts':`declare module 'cc' {
    export class Component { sdkHook(): void; static sdkStatic(): void; }
    export const _decorator: { ccclass(name: string): ClassDecorator; property: PropertyDecorator };
  }`,
  'tsconfig.json':{compilerOptions:{target:'ES2022',module:'ESNext',moduleResolution:'Bundler',experimentalDecorators:true,strict:true,noEmit:true},include:['assets/**/*.ts','types/**/*.d.ts']},
  'assets/hsm_Hero.ts':`import { Component, _decorator } from 'cc';
const { ccclass, property } = _decorator;
@ccclass('hsm_Hero')
export class hsm_Hero extends Component {
  @property score = 1;
  private cache = 2;
  protected state = 3;
  onLoad() { this.tap(); }
  sdkHook() {}
  static sdkStatic() {}
  tap(value = 0): number { return this.score + this.cache + value; }
  static make() { return new hsm_Hero(); }
}
`,
  'assets/hsm_Hero.ts.meta':{uuid},
  'assets/hsm_Child.ts':`import { _decorator } from 'cc';
import { hsm_Hero } from './hsm_Hero';
@_decorator.ccclass('hsm_Child')
export class hsm_Child extends hsm_Hero {
  tap(value = 0): number { return super.tap(value) + this.state; }
}
`,
  'assets/hsm_Child.ts.meta':{uuid:'12345678-1234-4234-8234-123456789abd'},
  'assets/use.ts':`import { hsm_Hero as Hero } from './hsm_Hero';
const hero = Hero.make();
hero.tap();
hero['tap']();
const { tap: callback } = hero;
const { tap } = hero;
let key: keyof Hero = 'tap';
let method: Hero['tap'] = callback;
const dto = { score: 9, tap() {} };
hero.sdkHook();
void [key, method, tap, dto];
`,
  'assets/panel.prefab':[
    {__type__:uuid,score:1},
    {__type__:'cc.ClickEvent',_componentId:uuid,_handler:'tap'},
    {__type__:'cc.ClickEvent',_componentId:'',component:'hsm_Hero',handler:'tap'},
    {__type__:'Unrelated',score:9},
    {__type__:'hsm_Child',score:3}
  ]
};

function typecheck(project) {
  const file=path.join(project,'tsconfig.json');
  const raw=ts.readConfigFile(file,ts.sys.readFile);
  const config=ts.parseJsonConfigFileContent(raw.config,ts.sys,project);
  const program=ts.createProgram(config.fileNames,config.options);
  const diagnostics=ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length,0,ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>project,getNewLine:()=> '\n'}));
}

test('direct rename updates files, classes, members, inheritance and Cocos bindings; rollback restores bytes',t=>{
  const f=fixture(t,cocos,{names:{enabled:true,select:'all',rules:[{match:'hsm_*',replace:'$1'}],case:'pascal',prefix:'Card'},properties:{...memberRules,serializedOnly:false},methods:memberRules});
  typecheck(f.project);
  const result=f.ok(f.rename('--yes'));
  assert.equal(result.dryRun,false);
  assert.equal(result.summary.reviewItems,0);
  assert.ok(result.summary.properties>=3);
  assert.ok(result.summary.methods>=3);
  const hero=f.read('assets/CardHero.ts'),use=f.read('assets/CardUse.ts');
  assert.match(hero,/class CardHero/);
  assert.match(hero,/@ccclass\("CardHero"\)/);
  assert.match(hero,/cardScore = 1/);
  assert.match(hero,/private _cache = 2/);
  assert.match(hero,/onLoad\(\) \{ this.cardTap\(\); \}/);
  assert.match(hero,/sdkHook\(\)/);
  assert.match(hero,/static sdkStatic\(\)/);
  assert.match(use,/import \{ CardHero as Hero \} from "\.\/CardHero"/);
  assert.match(use,/Hero.cardMake\(\)/);
  assert.match(use,/hero\["cardTap"\]\(\)/);
  assert.match(use,/\{ cardTap: tap \}/);
  assert.match(use,/Hero\["cardTap"\]/);
  assert.match(use,/score: 9, tap\(\)/);
  assert.match(f.read('assets/CardChild.ts'),/super.cardTap\(value\) \+ this.cardState/);
  const prefab=JSON.parse(f.read('assets/panel.prefab'));
  assert.equal(prefab[0].cardScore,1);
  assert.equal(prefab[1]._handler,'cardTap');
  assert.equal(prefab[2].handler,'cardTap');
  assert.equal(prefab[2].component,'CardHero');
  assert.equal(prefab[3].score,9);
  assert.equal(prefab[4].cardScore,3);
  assert.equal(JSON.parse(f.read('assets/CardHero.ts.meta')).uuid,uuid);
  typecheck(f.project);
  const plan=JSON.parse(fs.readFileSync(result.file,'utf8'));
  assert.ok(plan.details.skippedMethods.some(row=>row.previousName==='onLoad'&&row.reason==='engine-or-language-contract'));
  assert.ok(plan.details.skippedMethods.some(row=>row.previousName==='sdkHook'&&row.reason==='external-base-contract'));
  assert.ok(plan.details.skippedMethods.some(row=>row.previousName==='sdkStatic'&&row.reason==='external-base-contract'));
  const repeated=f.ok(f.rename('--dry-run'));
  assert.equal(repeated.summary.fileOperations,0);
  f.ok(f.run('rollback','--receipt',result.receipt,'--yes'));
  for(const [file,value] of Object.entries(cocos))assert.equal(f.read(file),typeof value==='string'?value:JSON.stringify(value));
  assert.equal(fs.existsSync(path.join(f.project,'assets/CardHero.ts')),false);
});

test('dry-run works without metadata or comparison and requires explicit execution',t=>{
  const f=fixture(t,{'assets/Hero.ts':'export class Hero { score = 1; tap() { return this.score; } }'},{properties:{...memberRules,serializedOnly:false},methods:memberRules});
  const before=f.read('assets/Hero.ts');
  const refused=f.rename();
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/--yes.*--dry-run/);
  assert.equal(fs.existsSync(path.join(f.root,'history')),false);
  const preview=f.ok(f.rename('--dry-run'));
  assert.equal(preview.dryRun,true);
  assert.equal(preview.summary.methods,1);
  assert.equal(f.read('assets/Hero.ts'),before);
  assert.equal(fs.existsSync(path.join(path.dirname(preview.file),'transaction')),false);
  const result=f.ok(f.rename('--yes'));
  assert.match(f.read('assets/Hero.ts'),/cardTap\(\) \{ return this.cardScore; \}/);
  assert.ok(fs.existsSync(result.receipt));
});

test('method interface contracts and private or computed names are preserved and reported',t=>{
  const f=fixture(t,{'assets/Hero.ts':`interface Contract { send(): void; }
export class Hero implements Contract {
  send() {}
  private helper() {}
  protected hook() {}
  #secret() {}
  ['computed']() {}
  [Symbol.iterator]() { return [][Symbol.iterator](); }
  tap(value: string): string;
  tap(value: number): number;
  tap(value: string | number) { this.helper(); return value; }
}`},{methods:{...memberRules,byVisibility:{...memberRules.byVisibility,protected:{enabled:false}}}});
  const result=f.ok(f.rename('--yes'));
  const source=f.read('assets/Hero.ts');
  assert.match(source,/send\(\) \{\}/);
  assert.match(source,/private _helper\(\)/);
  assert.match(source,/protected hook\(\)/);
  assert.match(source,/#secret\(\)/);
  assert.match(source,/\['computed'\]\(\)/);
  assert.equal((source.match(/cardTap\(/g)||[]).length,3);
  const plan=JSON.parse(fs.readFileSync(result.file,'utf8'));
  assert.ok(plan.details.skippedMethods.some(row=>row.reason==='interface-contract'));
  assert.ok(plan.details.skippedMethods.some(row=>row.reason==='private-hash-method-unsupported'));
  assert.ok(plan.details.skippedMethods.some(row=>row.reason==='computed-method-name-unsupported'));
});

test('direct rename blocks unresolved callbacks and allows a reviewed retry',t=>{
  const f=fixture(t,{'assets/Hero.ts':`export class Hero { tap() {} }
const callbackName = 'tap';
let dynamic: any;
dynamic.tap();`},{methods:memberRules});
  const before=f.read('assets/Hero.ts');
  const result=f.rename('--yes');
  assert.equal(result.status,1);
  assert.match(result.stderr,/no project files were modified.*review.md/);
  assert.equal(f.read('assets/Hero.ts'),before);
  const applied=f.ok(f.rename('--allow-review','--yes'));
  assert.ok(applied.summary.reviewItems>=2);
  assert.match(f.read('assets/Hero.ts'),/cardTap\(\)/);
});

test('property and method destination collisions stop before modifying the project',t=>{
  const f=fixture(t,{'assets/Hero.ts':'export class Hero { score = 1; tap() {} }'},{properties:{enabled:true,select:'all',serializedOnly:false,rules:[{match:'score',replace:'same'}]},methods:{enabled:true,select:'all',rules:[{match:'tap',replace:'same'}]}});
  const before=f.read('assets/Hero.ts');
  const result=f.rename('--yes');
  assert.equal(result.status,1);
  assert.match(result.stderr,/collision/);
  assert.equal(f.read('assets/Hero.ts'),before);
});

test('method declarations in typed object literals and static ancestor references stay consistent',t=>{
  const f=fixture(t,{
    'assets/Hero.ts':`export class Hero { tap() { return 1; } }
const literal: Hero = { tap() { return 2; } };
const quoted: Hero = { 'tap'() { return 3; } };
class Base { static make() { return 1; } }
class Middle extends Base {}
class Child extends Middle { static make() { return super.make(); } }
void [literal.tap(), quoted.tap(), Child.make()];`,
    'tsconfig.json':{compilerOptions:{target:'ES2022',noEmit:true,strict:true},include:['assets/**/*.ts']}
  },{methods:memberRules});
  typecheck(f.project);
  f.ok(f.rename('--yes'));
  const source=f.read('assets/Hero.ts');
  assert.match(source,/literal: Hero = \{ cardTap\(\)/);
  assert.match(source,/quoted: Hero = \{ "cardTap"\(\)/);
  assert.match(source,/super.cardMake\(\)/);
  typecheck(f.project);
});

test('existing plan/apply supports identical selection, server contracts and drift checks',t=>{
  const f=fixture(t,{
    'assets/Hero.ts':`class Model { remote = 1; }
export class Hero extends Model { local = 2; tap() { return this.remote + this.local; } }`,
    'assets/Hero.ts.meta':{uuid}
  },{properties:{...memberRules,select:'identical',serializedOnly:false,serverContracts:[{baseClasses:['Model'],members:['remote']}]}});
  const comparison=path.join(f.root,'comparison.json');
  f.write(comparison,{version:1,left:{modules:[{name:'Hero.ts',uuid}]},right:{modules:[{name:'Hero.ts',uuid}]},exactScriptContents:[{left:['Hero.ts'],right:['Hero.ts']}]});
  const plan=()=>f.ok(f.run('plan','--config',f.config,'--project',f.project,'--comparison',comparison));
  const generated=plan();
  const data=JSON.parse(fs.readFileSync(generated.file,'utf8'));
  assert.equal(data.details.properties.length,1);
  assert.ok(data.details.skippedProperties.some(row=>row.previousName==='remote'&&row.reason==='server-contract'));
  const before=f.read('assets/Hero.ts');
  fs.appendFileSync(path.join(f.project,'assets/Hero.ts'),'\n// changed');
  const drift=f.run('apply','--plan',generated.file,'--yes');
  assert.equal(drift.status,1);
  assert.match(drift.stderr,/changed after planning/);
  f.write(path.join(f.project,'assets/Hero.ts'),before);
  const applied=f.ok(f.run('apply','--plan',plan().file,'--yes'));
  assert.match(f.read('assets/Hero.ts'),/this.remote \+ this.cardLocal/);
  assert.ok(applied.receipt);
});

test('init supplies standalone configuration and method rules can be previewed',t=>{
  const f=fixture(t,{'assets/Hero.ts':'export class Hero {}'});
  const config=path.join(f.root,'new.json');
  f.ok(f.run('init','--kind','rename','--project',f.project,'--out',config));
  const data=JSON.parse(fs.readFileSync(config,'utf8'));
  assert.equal(data.migration.names.select,'all');
  assert.equal(data.migration.properties.select,'all');
  assert.equal(data.migration.methods.select,'all');
  assert.equal(data.migration.uuid.mode,'keep');
  const result=f.ok(f.run('rule-preview','--config',config,'--kind','methods','--visibility','private','--name','helper'));
  assert.equal(result[0].value,'_helper');
});

test('ordinary src TypeScript projects rename files, classes and engine-like member names without metadata',t=>{
  const f=fixture(t,{
    'src/Hero.ts':'export class Hero { name = "hero"; start() { return this.update(); } update() { return this.name; } }',
    'src/use.ts':'import { Hero } from "./Hero"; export const hero = new Hero(); hero.start(); hero.update(); hero.name;',
    'tsconfig.json':{compilerOptions:{target:'ES2022',module:'ESNext',moduleResolution:'Bundler',strict:true,noEmit:true},include:['src/**/*.ts']}
  },{include:['src/**/*.ts'],references:['src/**'],names:{enabled:true,select:'all',case:'pascal',prefix:'App'},properties:{...memberRules,prefix:'app',serializedOnly:false},methods:{...memberRules,prefix:'app'}});
  typecheck(f.project);
  const result=f.ok(f.rename('--yes'));
  assert.equal(result.summary.reviewItems,0);
  const source=f.read('src/AppHero.ts'),use=f.read('src/AppUse.ts');
  assert.match(source,/class AppHero/);
  assert.match(source,/appName =/);
  assert.match(source,/appStart\(\)/);
  assert.match(source,/appUpdate\(\)/);
  assert.match(use,/from "\.\/AppHero"/);
  assert.match(use,/hero.appStart\(\)/);
  assert.match(use,/hero.appName/);
  typecheck(f.project);
  f.ok(f.run('rollback','--receipt',result.receipt,'--yes'));
  assert.match(f.read('src/Hero.ts'),/ name =/);
  assert.equal(fs.existsSync(path.join(f.project,'src/AppHero.ts')),false);
});
