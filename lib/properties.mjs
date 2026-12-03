import fs from 'node:fs';
import path from 'node:path';
import { readJson, expandUuid, uuidForms, fail } from './common.mjs';
import { matches, selected, renameName, renameFilename, propertySettings } from './rules.mjs';

const reserved = new Set(['constructor','prototype','__proto__','node','name','uuid','isValid','enabled','enabledInHierarchy','_name','_id','_objFlags']);
const reservedMethods = new Set(['constructor','__preload','onLoad','onEnable','start','update','lateUpdate','onDisable','onDestroy','reset','onFocusInEditor','onLostFocusInEditor','onRestore','onValidate','onCollisionEnter','onCollisionStay','onCollisionExit','onTriggerEnter','onTriggerStay','onTriggerExit','onBeginContact','onEndContact','onPreSolve','onPostSolve','toString','toLocaleString','valueOf','toJSON','then']);
const languageNames = new Set(['constructor','prototype','__proto__','toString','toLocaleString','valueOf','toJSON','then']);

export function propertyMigration(context) {
  return memberMigration(context, 'properties');
}
export function methodMigration(context) {
  return memberMigration(context, 'methods');
}
function memberMigration(context, kind) {
  const {config,ts,compiler,checker,scripts,scriptEntries,comparison,relative,excludes,renameSymbols,reviewItems}=context;
  const methods=kind==='methods';
  const settings=config.migration?.[kind]||{};
  const empty={entries:[],skipped:[],selection:[],identifier:()=>null,string:()=>null,objectKey:()=>null,binding:()=>null,jsonEdits:()=>new Map(),inspect:()=>{}};
  if(!settings.enabled)return empty;
  const naming=new Map(['public','private','protected'].map(visibility=>[visibility,propertySettings(settings,visibility,kind)]));
  const serverContracts=settings.serverContracts??[];
  if(!Array.isArray(serverContracts))fail(kind+'.serverContracts must be an array.');
  for(const rule of serverContracts) {
    const fields=['files','classes','baseClasses','members'];
    if(!rule||typeof rule!=='object'||Array.isArray(rule)||!Object.keys(rule).length)fail('Each server contract must be a non-empty selector object.');
    for(const [key,patterns] of Object.entries(rule)) {
      if(!fields.includes(key))fail('Unsupported server contract selector: '+key);
      if(!Array.isArray(patterns)||!patterns.length||patterns.some(pattern=>typeof pattern!=='string'||!pattern))fail('serverContracts.'+key+' must be a non-empty array of glob strings.');
    }
  }
  const visibilityOf=(node,symbol)=>{
    const declarations=symbol?.declarations||[node];
    if(declarations.some(declaration=>declaration.name&&ts.isPrivateIdentifier(declaration.name)||declaration.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.PrivateKeyword)))return 'private';
    if(declarations.some(declaration=>declaration.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.ProtectedKeyword)))return 'protected';
    return 'public';
  };
  const transform=member=>{
    const effective=naming.get(member.visibility);
    return effective.enabled===false?{value:member.name,matched:false}:renameName(member.name,effective);
  };
  const mode=settings.select||(methods?'all':'identical');
  if(!['identical','shared','all','rules'].includes(mode))fail(kind+'.select must be identical, shared, all or rules.');
  if(['identical','shared'].includes(mode)&&!comparison)fail(kind+' selection requires --comparison. Use select: all or rules for a standalone project.');
  if(comparison?.coverage?.length&&config.migration?.allowIncompleteComparison!==true&&['identical','shared'].includes(mode))fail(kind+' selection requires complete comparison coverage.');
  const propertyFiles=scripts.filter(file=>selected(relative(file),settings.include||['**'],[...excludes,...(settings.exclude||[])]));
  const enabledFiles=new Set(),selection=[],skipped=[],entries=[];
  const mappings=[];
  for(const mapping of config.migration?.scriptMappings||[]) {
    const data=readJson(path.resolve(config.project,mapping));
    const rows=data.details?.scripts||data.scripts;
    if(!Array.isArray(rows))fail('Script mapping must contain scripts or details.scripts: '+mapping);
    mappings.push(...rows);
  }
  const identity=file=>{
    const paths=new Set([relative(file)]),uuids=new Set([expandUuid(scriptEntries.find(row=>row.beforePath===relative(file))?.previousUuid)]);
    for(let n=0;n<20;n++) {
      let changed=false;
      for(const row of mappings)if(paths.has(row.path)) {
        const before=row.previousPath||row.beforePath;
        if(before&&!paths.has(before)){paths.add(before);changed=true;}
        if(row.previousUuid)uuids.add(expandUuid(row.previousUuid));
        if(row.uuid)uuids.add(expandUuid(row.uuid));
      }
      if(!changed)break;
    }
    return {names:new Set([...paths].map(value=>path.posix.basename(value))),uuids};
  };
  const identities=new Map(propertyFiles.map(file=>[file,identity(file)]));
  if(['all','rules'].includes(mode))propertyFiles.forEach(file=>{enabledFiles.add(file);selection.push({module:'',source:relative(file),status:'selected'});});
  else {
    const side=(config.migration?.referenceSide||'right')==='right'?'left':'right';
    const moduleNames=new Set(mode==='identical'?comparison.exactScriptContents.flatMap(group=>group[side]):comparison.scriptRows.filter(row=>row.sameName).map(row=>row.name));
    for(const module of comparison[side].modules.filter(row=>moduleNames.has(row.name)&&row.name.endsWith('.ts'))) {
      const basename=path.posix.basename(module.name),uuid=expandUuid(module.uuid||module.sourceUuid||'');
      let found=propertyFiles.filter(file=>uuid&&identities.get(file).uuids.has(uuid));
      if(!found.length)found=propertyFiles.filter(file=>identities.get(file).names.has(basename));
      const nameRules=config.migration?.names;
      if(!found.length&&nameRules&&(nameRules.rules?.length||nameRules.prefix||nameRules.suffix||nameRules.case&&nameRules.case!=='preserve')) {
        const renamed=renameFilename(basename,config.migration.names);
        found=propertyFiles.filter(file=>path.basename(file)===renamed);
      }
      if(found.length===1){enabledFiles.add(found[0]);selection.push({module:module.name,source:relative(found[0]),status:'selected'});}
      else {
        selection.push({module:module.name,source:null,status:found.length?'ambiguous':'unmapped'});
        if(found.length)reviewItems.push({kind:methods?'ambiguous-method-script':'ambiguous-property-script',module:module.name,files:found.map(relative),message:'Narrow '+kind+'.include or provide migration.scriptMappings.'});
      }
    }
  }
  const root=symbol=>symbol?(checker.getRootSymbols?.(symbol)||[symbol])[0]:null;
  const decoratorName=node=>{
    const expression=ts.isCallExpression(node.expression)?node.expression.expression:node.expression;
    if(ts.isPropertyAccessExpression(expression))return expression.name.text;
    if(!ts.isIdentifier(expression))return '';
    const declaration=checker.getSymbolAtLocation(expression)?.valueDeclaration;
    return declaration&&ts.isBindingElement(declaration)?(declaration.propertyName||declaration.name).text:expression.text;
  };
  const classes=[],byDeclaration=new Map(),members=[];
  for(const file of scripts) {
    const sf=compiler.getSourceFile(file);
    function collect(node) {
      if(ts.isClassDeclaration(node)||ts.isClassExpression(node)) {
        const symbol=node.name?checker.getSymbolAtLocation(node.name):node.symbol;
        const type=symbol?checker.getDeclaredTypeOfSymbol(symbol):checker.getTypeAtLocation(node);
        const info={node,file,type,symbol,name:node.name?.text||'(anonymous)',members:[],bases:[]};
        classes.push(info);byDeclaration.set(node,info);
        function unsupported(name,declaration,reason) {
          if(!enabledFiles.has(file)||!matches(info.name,settings.classes||['*'])||!matches(name,settings.members||['*'])||matches(name,settings.excludeMembers||[]))return;
          const visibility=visibilityOf(declaration),transformed=transform({name,visibility});
          if(transformed.value!==name&&(mode!=='rules'||transformed.matched))skipped.push({source:relative(file),className:info.name,visibility,previousName:name,name:transformed.value,reason});
        }
        for(const declaration of node.members) {
          if(!methods&&ts.isConstructorDeclaration(declaration)&&settings.serializedOnly===false)for(const parameter of declaration.parameters)if(ts.isIdentifier(parameter.name)&&parameter.modifiers?.some(modifier=>[ts.SyntaxKind.PublicKeyword,ts.SyntaxKind.PrivateKeyword,ts.SyntaxKind.ProtectedKeyword,ts.SyntaxKind.ReadonlyKeyword].includes(modifier.kind)))unsupported(parameter.name.text,parameter,'constructor-parameter-property-unsupported');
          if(methods?!ts.isMethodDeclaration(declaration):!ts.isPropertyDeclaration(declaration)&&!ts.isGetAccessorDeclaration(declaration)&&!ts.isSetAccessorDeclaration(declaration))continue;
          const name=declaration.name;
          if(name&&ts.isPrivateIdentifier(name)&&(methods||settings.serializedOnly===false))unsupported(name.text.replace(/^#/,''),declaration,methods?'private-hash-method-unsupported':'private-hash-property-unsupported');
          if(methods&&name&&ts.isComputedPropertyName(name)&&enabledFiles.has(file)&&matches(info.name,settings.classes||['*'])&&matches(name.expression.text||name.getText(sf),settings.members||['*'])&&!matches(name.expression.text||name.getText(sf),settings.excludeMembers||[]))skipped.push({source:relative(file),className:info.name,visibility:visibilityOf(declaration),previousName:name.getText(sf),name:name.getText(sf),reason:'computed-method-name-unsupported'});
          if(!name||(!ts.isIdentifier(name)&&!ts.isStringLiteral(name)))continue;
          const decorators=ts.getDecorators(declaration)||[];
          const serialized=decorators.some(decorator=>decoratorName(decorator)==='property');
          const aliases=[];
          for(const decorator of decorators)if(decoratorName(decorator)==='property'&&ts.isCallExpression(decorator.expression))for(const argument of decorator.expression.arguments)if(ts.isObjectLiteralExpression(argument))for(const prop of argument.properties)if(ts.isPropertyAssignment(prop)&&prop.name.getText(sf).replaceAll('"','').replaceAll("'",'')==='formerlySerializedAs'&&ts.isStringLiteral(prop.initializer))aliases.push(prop.initializer.text);
          const symbol=root(checker.getSymbolAtLocation(name));
          const member={info,node:declaration,name:name.text,symbol,visibility:visibilityOf(declaration,symbol),serialized,aliases,static:!!declaration.modifiers?.some(m=>m.kind===ts.SyntaxKind.StaticKeyword),index:members.length};
          info.members.push(member);members.push(member);
        }
      }
      ts.forEachChild(node,collect);
    }
    collect(sf);
  }
  for(const info of classes)for(const type of checker.getBaseTypes(info.type)||[]) {
    const own=type.symbol?.declarations?.map(node=>byDeclaration.get(node)).find(Boolean);
    info.bases.push({type,own});
  }
  const parents=members.map((_,index)=>index);
  function find(index){while(parents[index]!==index){parents[index]=parents[parents[index]];index=parents[index];}return index;}
  function union(a,b){parents[find(a)]=find(b);}
  const symbolIndex=new Map();
  for(const member of members) {
    if(symbolIndex.has(member.symbol))union(member.index,symbolIndex.get(member.symbol));
    else if(member.symbol)symbolIndex.set(member.symbol,member.index);
  }
  for(const member of members)for(const base of member.info.bases)if(base.own) {
    const type=member.static&&base.type.symbol?checker.getTypeOfSymbolAtLocation(base.type.symbol,member.node):base.type;
    const inherited=root(checker.getPropertyOfType(type,member.name));
    if(member.visibility==='private')continue;
    if(symbolIndex.has(inherited)&&members[symbolIndex.get(inherited)].visibility!=='private')union(member.index,symbolIndex.get(inherited));
  }
  const groups=new Map();
  for(const member of members){const index=find(member.index);if(!groups.has(index))groups.set(index,[]);groups.get(index).push(member);}
  const propertySymbols=new Map();
  function related(info,ancestor,seen=new Set()) {
    if(info===ancestor)return true;
    if(seen.has(info))return false;
    seen.add(info);return info.bases.some(base=>base.own&&related(base.own,ancestor,seen));
  }
  const typeNames=(type,seen=new Set())=>{
    if(!type||seen.has(type))return [];
    seen.add(type);
    return [type.symbol?.name,...(checker.getBaseTypes(type)||[]).flatMap(base=>typeNames(base,seen))].filter(Boolean);
  };
  const lineage=new Map(classes.map(info=>[info,[info.name,...typeNames(info.type)]]));
  const contractClasses=serverContracts.map(rule=>classes.filter(info=>matches(relative(info.file),rule.files||['**'])&&matches(info.name,rule.classes||['*'])&&(!rule.baseClasses||lineage.get(info).some(name=>matches(name,rule.baseClasses)))));
  function serverContract(group) {
    for(let index=0;index<serverContracts.length;index++)for(const member of group)if(matches(member.name,serverContracts[index].members||['*'])) {
      const info=contractClasses[index].find(info=>related(info,member.info));
      if(info)return {contractRule:index+1,contractClass:info.name};
    }
    return null;
  }
  for(const group of groups.values()) {
    const candidates=group.filter(member=>enabledFiles.has(member.info.file)&&matches(member.info.name,settings.classes||['*'])&&matches(member.name,settings.members||['*'])&&!matches(member.name,settings.excludeMembers||[])&&(methods||settings.serializedOnly===false||member.serialized));
    const proposals=candidates.map(member=>({member,...transform(member)})).filter(row=>row.value!==row.member.name&&(mode!=='rules'||row.matched));
    if(!proposals.length)continue;
    const next=proposals[0].value,old=group[0].name;
    const contract=serverContract(group);
    if(contract) {
      for(const member of candidates)skipped.push({source:relative(member.info.file),className:member.info.name,visibility:member.visibility,previousName:old,name:transform(member).value,reason:'server-contract',...contract});
      continue;
    }
    if(group.some(member=>{
      const proposal=transform(member);
      return (mode==='rules'&&!proposal.matched?member.name:proposal.value)!==next;
    })) {
      for(const member of candidates)skipped.push({source:relative(member.info.file),className:member.info.name,visibility:member.visibility,previousName:old,name:transform(member).value,reason:'inherited-visibility-policy-conflict'});
      continue;
    }
    const cocosClass=group.some(member=>componentType(member.info.type)||(ts.getDecorators(member.info.node)||[]).some(decorator=>decoratorName(decorator)==='ccclass'));
    let reason=([old,next].some(name=>languageNames.has(name))||cocosClass&&[old,next].some(name=>reserved.has(name)||methods&&reservedMethods.has(name)))?'engine-or-language-contract':null;
    for(const member of group)for(const info of classes.filter(info=>related(info,member.info))) {
      for(const base of info.bases) {
        const baseType=member.static&&base.type.symbol?checker.getTypeOfSymbolAtLocation(base.type.symbol,info.node):base.type;
        const inherited=checker.getPropertyOfType(baseType,old);
        if(inherited&&!base.own)reason='external-base-contract';
        if(inherited&&base.own&&!group.some(row=>row.symbol===root(inherited)))reason='unsupported-base-member-contract';
      }
      for(const clause of info.node.heritageClauses||[])if(clause.token===ts.SyntaxKind.ImplementsKeyword)for(const type of clause.types)if(checker.getPropertyOfType(checker.getTypeAtLocation(type),old))reason='interface-contract';
      const type=member.static&&info.symbol?checker.getTypeOfSymbolAtLocation(info.symbol,info.node):info.type;
      const collision=checker.getPropertyOfType(type,next);
      const plannedCollision=checker.getPropertiesOfType(type).find(symbol=>renameSymbols.get(root(symbol))?.name===next&&!group.some(row=>row.symbol===root(symbol)));
      if(collision&&!group.some(row=>row.symbol===root(collision))||plannedCollision)fail(`${kind} collision in ${relative(info.file)} (${info.name}): ${old} -> ${next}`);
    }
    if(reason){for(const member of candidates)skipped.push({source:relative(member.info.file),className:member.info.name,visibility:member.visibility,previousName:old,name:next,reason});continue;}
    for(const member of group) {
      const entry={previousName:old,name:next,kind:methods?'method':'property',source:relative(member.info.file),className:member.info.name,visibility:member.visibility,serialized:member.serialized,static:member.static};
      if(member.symbol){propertySymbols.set(member.symbol,entry);renameSymbols.set(member.symbol,entry);}
      if(!entries.some(row=>row.source===entry.source&&row.className===entry.className&&row.previousName===old))entries.push(entry);
    }
  }
  const forSymbol=symbol=>propertySymbols.get(root(symbol));
  const forType=(type,name)=>type&&forSymbol(checker.getPropertyOfType(type,name));
  const changedNames=new Set(entries.map(row=>row.previousName));
  const review=(reviewKind,node,sf,value)=>reviewItems.push({kind:methods?reviewKind.replaceAll('property','method'):reviewKind,file:relative(sf.fileName),line:sf.getLineAndCharacterOfPosition(node.getStart(sf)).line+1,value});
  const objectKey=node=>{
    const owner=node.parent?.parent;
    if(!owner||!ts.isObjectLiteralExpression(owner))return null;
    let type=checker.getContextualType(owner);
    if(!type&&ts.isCallExpression(owner.parent)&&owner.parent.expression.getText()==='Object.assign'&&owner.parent.arguments[0]!==owner)type=checker.getTypeAtLocation(owner.parent.arguments[0]);
    return forType(type,node.text);
  };
  const identifier=node=>forSymbol(checker.getSymbolAtLocation(node))||(((ts.isPropertyAssignment(node.parent)||ts.isMethodDeclaration(node.parent)||ts.isGetAccessorDeclaration(node.parent)||ts.isSetAccessorDeclaration(node.parent))&&node.parent.name===node)?objectKey(node):null);
  function string(node) {
    const parent=node.parent;
    if((ts.isPropertyDeclaration(parent)||ts.isGetAccessorDeclaration(parent)||ts.isSetAccessorDeclaration(parent)||ts.isMethodDeclaration(parent))&&parent.name===node)return (forSymbol(checker.getSymbolAtLocation(node))||objectKey(node))?.name||null;
    if(ts.isElementAccessExpression(parent)&&parent.argumentExpression===node)return forType(checker.getTypeAtLocation(parent.expression),node.text)?.name||null;
    if(ts.isLiteralTypeNode(parent)&&ts.isIndexedAccessTypeNode(parent.parent))return forType(checker.getTypeFromTypeNode(parent.parent.objectType),node.text)?.name||null;
    if(ts.isCallExpression(parent)) {
      const expression=parent.expression.getText(),index=parent.arguments.indexOf(node);
      if(index===1&&['Reflect.get','Reflect.set','Reflect.has','Reflect.deleteProperty','Object.defineProperty','Object.getOwnPropertyDescriptor','Object.hasOwn'].includes(expression))return forType(checker.getTypeAtLocation(parent.arguments[0]),node.text)?.name||null;
      if(index===0&&ts.isPropertyAccessExpression(parent.expression)&&parent.expression.name.text==='hasOwnProperty')return forType(checker.getTypeAtLocation(parent.expression.expression),node.text)?.name||null;
    }
    if(ts.isVariableDeclaration(parent)&&parent.type&&ts.isTypeOperatorNode(parent.type)&&parent.type.operator===ts.SyntaxKind.KeyOfKeyword)return forType(checker.getTypeFromTypeNode(parent.type.type),node.text)?.name||null;
    if(ts.isPropertyAssignment(parent)&&parent.name===node)return objectKey(node)?.name||null;
    return null;
  }
  function binding(node) {
    if(!ts.isBindingElement(node)||!ts.isObjectBindingPattern(node.parent)||node.dotDotDotToken)return null;
    const key=node.propertyName||node.name;
    if(!ts.isIdentifier(key)&&!ts.isStringLiteral(key))return null;
    return forType(checker.getTypeAtLocation(node.parent),key.text);
  }
  function inspect(node,sf) {
    if(methods&&(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node))&&changedNames.has(node.text)&&!string(node)&&!ts.isModuleDeclaration(node.parent)&&!ts.isImportDeclaration(node.parent)&&!ts.isExportDeclaration(node.parent))review('unclassified-method-string',node,sf,node.text);
    const renamedType=expression=>expression&&checker.getPropertiesOfType(checker.getTypeAtLocation(expression)).some(symbol=>forSymbol(symbol));
    if(ts.isElementAccessExpression(node)&&!ts.isStringLiteral(node.argumentExpression)&&!ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) {
      const type=checker.getTypeAtLocation(node.expression);
      if(checker.getPropertiesOfType(type).some(symbol=>forSymbol(symbol)))review('dynamic-property-access',node,sf,node.getText(sf).slice(0,180));
    }
    if(ts.isElementAccessExpression(node)&&(ts.isStringLiteral(node.argumentExpression)||ts.isNoSubstitutionTemplateLiteral(node.argumentExpression))&&changedNames.has(node.argumentExpression.text)&&!string(node.argumentExpression)) {
      const type=checker.getTypeAtLocation(node.expression);
      if(type.flags&(ts.TypeFlags.Any|ts.TypeFlags.Unknown))review('unresolved-property-receiver',node,sf,node.argumentExpression.text);
    }
    if(ts.isCallExpression(node)) {
      const callee=node.expression.getText(sf);
      if(callee==='Object.assign'&&renamedType(node.arguments[0])&&node.arguments.slice(1).some(argument=>!ts.isObjectLiteralExpression(argument)))review('dynamic-property-copy',node,sf,callee);
      if(['JSON.stringify','Object.keys','Object.entries','Reflect.ownKeys'].includes(callee)&&renamedType(node.arguments[0]))review('property-reflection-or-serialization',node,sf,callee);
    }
    if(ts.isForInStatement(node)&&renamedType(node.expression))review('dynamic-property-enumeration',node,sf,node.expression.getText(sf));
    if(ts.isPropertyAccessExpression(node)&&changedNames.has(node.name.text)&&!identifier(node.name)) {
      const type=checker.getTypeAtLocation(node.expression);
      if(type.flags&(ts.TypeFlags.Any|ts.TypeFlags.Unknown))review('unresolved-property-receiver',node,sf,node.name.text);
    }
    if(!sf.fileName.startsWith(path.join(config.project,'assets')+path.sep)&&(ts.isPropertyAssignment(node)||ts.isShorthandPropertyAssignment(node))&&changedNames.has(node.name?.text)&&!objectKey(node.name))review('untyped-generator-property',node,sf,node.name.text);
  }
  const serializedTypes=new Map();
  function componentType(type,seen=new Set()) {
    if(!type||seen.has(type))return false;
    seen.add(type);
    if(type.symbol?.name==='Component'&&type.symbol.declarations?.some(node=>!scripts.includes(node.getSourceFile().fileName)))return true;
    return (checker.getBaseTypes(type)||[]).some(base=>componentType(base,seen));
  }
  for(const info of classes) {
    const fields=new Map();
    for(const member of members.filter(member=>related(info,member.info)&&!member.static)) {
      const entry=forSymbol(member.symbol);
      if(entry)for(const old of [member.name,...member.aliases]) {
        if(fields.has(old)&&fields.get(old)!==entry.name)fail('Ambiguous serialized property: '+old);
        fields.set(old,entry.name);
      }
    }
    if(!fields.size)continue;
    const script=scriptEntries.find(row=>row.beforePath===relative(info.file));
    const decorators=ts.getDecorators(info.node)||[];
    const names=[info.name];
    let registered=false;
    for(const decorator of decorators)if(decoratorName(decorator)==='ccclass') {
      registered=true;
      if(ts.isCallExpression(decorator.expression)&&decorator.expression.arguments[0]&&ts.isStringLiteral(decorator.expression.arguments[0]))names.push(decorator.expression.arguments[0].text);
    }
    if(!registered)continue;
    if(componentType(info.type)&&script)for(const uuid of [script.previousUuid,script.uuid].filter(Boolean))names.push(...uuidForms(uuid));
    for(const name of names) {
      const existing=serializedTypes.get(name);
      if(existing&&JSON.stringify([...existing])!==JSON.stringify([...fields]))fail('Ambiguous serialized class identity: '+name);
      serializedTypes.set(name,fields);
    }
  }
  function jsonEdits(sf) {
    const edits=new Map();
    if(!entries.length)return edits;
    const key=prop=>prop.name?.text;
    const get=(node,name)=>node.properties.find(prop=>ts.isPropertyAssignment(prop)&&key(prop)===name)?.initializer;
    const fieldMap=node=>{
      const type=get(node,'__type__');return type&&ts.isStringLiteral(type)?serializedTypes.get(type.text):null;
    };
    const rootArray=sf.statements.find(node=>ts.isExpressionStatement(node)&&ts.isArrayLiteralExpression(node.expression))?.expression;
    const resolve=node=>{
      if(!node||!ts.isObjectLiteralExpression(node))return node;
      const id=get(node,'__id__');return id&&ts.isNumericLiteral(id)&&rootArray?rootArray.elements[Number(id.text)]:node;
    };
    const componentIds=new Map();
    for(const node of rootArray?.elements||[])if(ts.isObjectLiteralExpression(node)) {
      const fields=fieldMap(node),prefab=resolve(get(node,'_prefab'));
      const fileId=prefab&&ts.isObjectLiteralExpression(prefab)?get(prefab,'fileId'):null;
      if(fields&&fileId&&ts.isStringLiteral(fileId))componentIds.set(fileId.text,fields);
    }
    function visit(node) {
      if(ts.isObjectLiteralExpression(node)) {
        const fields=fieldMap(node);
        if(!methods&&fields)for(const prop of node.properties)if(ts.isPropertyAssignment(prop)&&fields.has(key(prop))) {
          const next=fields.get(key(prop));
          if(node.properties.some(other=>other!==prop&&key(other)===next))fail(`Serialized property collision in ${relative(sf.fileName)}: ${key(prop)} -> ${next}`);
          edits.set(prop.name,JSON.stringify(next));
        }
        const component=[get(node,'_componentId'),get(node,'component')].find(value=>value&&ts.isStringLiteral(value)&&value.text);
        const handler=get(node,'_handler')||get(node,'handler');
        if(component&&handler&&ts.isStringLiteral(component)&&ts.isStringLiteral(handler)) {
          const next=serializedTypes.get(component.text)?.get(handler.text);
          if(next)edits.set(handler,JSON.stringify(next));
          else if(methods&&changedNames.has(handler.text))review('unresolved-event-handler',handler,sf,handler.text);
        }
        const propertyPath=get(node,'propertyPath');
        if(!methods&&propertyPath&&ts.isArrayLiteralExpression(propertyPath)) {
          const target=resolve(get(node,'targetInfo')),localId=target&&ts.isObjectLiteralExpression(target)?get(target,'localID'):null;
          const last=localId&&ts.isArrayLiteralExpression(localId)?localId.elements.at(-1):null;
          const overrideFields=last&&ts.isStringLiteral(last)?componentIds.get(last.text):null;
          propertyPath.elements.forEach((part,index)=>{
            if(ts.isStringLiteral(part)&&changedNames.has(part.text)) {
              if(index===0&&overrideFields?.has(part.text))edits.set(part,JSON.stringify(overrideFields.get(part.text)));
              else review('prefab-property-override',part,sf,part.text);
            }
          });
        }
        const type=get(node,'__type__');
        if(!methods&&type&&ts.isStringLiteral(type)&&type.text.includes('PropertyPath')) {
          const prop=get(node,'property');
          if(prop&&ts.isStringLiteral(prop)&&changedNames.has(prop.text)) {
            const siblings=ts.isArrayLiteralExpression(node.parent)?node.parent.elements:[];
            const index=siblings.indexOf(node),componentPath=[...siblings].slice(0,index).reverse().find(sibling=>ts.isObjectLiteralExpression(sibling)&&get(sibling,'__type__')?.text?.includes('ComponentPath'));
            const component=componentPath?get(componentPath,'component'):null;
            const fields=component&&ts.isStringLiteral(component)?serializedTypes.get(component.text):null;
            if(fields?.has(prop.text))edits.set(prop,JSON.stringify(fields.get(prop.text)));
            else review('animation-property-path',prop,sf,prop.text);
          }
        }
      }
      // Cocos compiled class layouts: [classId, propertyNames, ..., propertyTypes].
      if(!methods&&ts.isArrayLiteralExpression(node)&&node.elements.length>=3&&ts.isStringLiteral(node.elements[0])&&ts.isArrayLiteralExpression(node.elements[1])&&ts.isNumericLiteral(node.elements[2])) {
        const fields=serializedTypes.get(node.elements[0].text),names=node.elements[1];
        if(fields)for(const name of names.elements)if(ts.isStringLiteral(name)&&fields.has(name.text)) {
          const next=fields.get(name.text);if(names.elements.some(other=>other!==name&&ts.isStringLiteral(other)&&other.text===next))fail('Compiled class property collision: '+next);
          edits.set(name,JSON.stringify(next));
        }
      }
      ts.forEachChild(node,visit);
    }
    visit(sf);return edits;
  }
  for(const row of selection) {
    if(!row.source){Object.assign(row,{classCount:0,classProperties:0,matchedMembers:0,renamedProperties:0,skippedProperties:0,reason:row.status});continue;}
    const fileClasses=classes.filter(info=>relative(info.file)===row.source);
    const fields=[...new Map(members.filter(member=>relative(member.info.file)===row.source).map(member=>[member.info.name+':'+member.static+':'+member.name,member])).values()];
    const inClasses=fields.filter(member=>matches(member.info.name,settings.classes||['*']));
    const inPatterns=inClasses.filter(member=>matches(member.name,settings.members||['*'])&&!matches(member.name,settings.excludeMembers||[]));
    const inSerialized=inPatterns.filter(member=>methods||settings.serializedOnly===false||member.serialized);
    const matched=inSerialized.filter(member=>naming.get(member.visibility).enabled!==false);
    const renamed=entries.filter(entry=>entry.source===row.source).length;
    const protectedFields=skipped.filter(entry=>entry.source===row.source);
    const reason=renamed?'property-renames':protectedFields.length?'protected-or-unsupported-properties':!fileClasses.length?'no-class-declarations':!fields.length?'no-class-properties':!inClasses.length?'class-filter':!inPatterns.length?'member-pattern-filter':!inSerialized.length?'serialized-only-filter':!matched.length?'visibility-filter':mode==='rules'?'no-rename-rule-match':'already-matches-rules';
    Object.assign(row,{classCount:fileClasses.length,classProperties:fields.length,matchedMembers:matched.length,renamedProperties:renamed,skippedProperties:protectedFields.length,reason});
  }
  return {entries,skipped,selection,identifier,string,objectKey,binding,jsonEdits,inspect};
}
