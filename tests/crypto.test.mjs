import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const cli=fileURLToPath(new URL('../cli.mjs',import.meta.url));
const fixtureScript=String.raw`
import gzip,io,json,pathlib,plistlib,struct,sys,zipfile
root=pathlib.Path(sys.argv[1])
def encrypt(data,key):
    size=len(data)
    data=data.ljust((size+3)//4*4,b'\0')
    v=list(struct.unpack('<%dI'%(len(data)//4),data))+[size]
    k=struct.unpack('<4I',key.encode()[:16].ljust(16,b'\0'))
    n=len(v); z=v[-1]; total=0; mask=0xffffffff
    for _ in range(6+52//n):
        total=(total+0x9e3779b9)&mask; e=total>>2&3
        for p in range(n):
            y=v[(p+1)%n]
            mx=(((z>>5^y<<2)+(y>>3^z<<4))^((total^y)+(k[(p&3)^e]^z)))&mask
            v[p]=(v[p]+mx)&mask; z=v[p]
    return struct.pack('<%dI'%n,*v)
def macho(strings,encrypted=False):
    section=b'\0'.join(s.encode() for s in strings)+b'\0'
    commands=232+(24 if encrypted else 0)
    start=32+commands
    text=b'\x1f\x20\x03\xd5'*4
    header=struct.pack('<IiiIIIII',0xfeedfacf,0x100000c,0,2,2 if encrypted else 1,commands,0,0)
    segment=struct.pack('<II16sQQQQiiII',0x19,232,b'__TEXT',0x100000000,start+len(section)+len(text),0,start+len(section)+len(text),7,5,2,0)
    cstring=struct.pack('<16s16sQQIIIIIIII',b'__cstring',b'__TEXT',0x100000000+start,len(section),start,0,0,0,2,0,0,0)
    code=struct.pack('<16s16sQQIIIIIIII',b'__text',b'__TEXT',0x100000000+start+len(section),len(text),start+len(section),2,0,0,0x80000400,0,0,0)
    crypt=struct.pack('<IIIIII',0x2c,24,start,len(section),1,0) if encrypted else b''
    return header+segment+cstring+code+crypt+section+text
def wrap(data):
    return b'\x04\x04test'+gzip.compress(data)
image=b'\x89PNG\r\n\x1a\nexample'
image_uuid='22345678-1234-4234-8234-123456789abc'
script_uuid='12345678-1234-4234-8234-123456789abc'
def module_source(i):
    identity=script_uuid if i==0 else '12345678-1234-4234-8234-123456789abd'
    return ('System.register("Hero%d.ts", [], function () { return { setters: [], execute: function () { cc._RF.push({}, "%s", "Hero%d"); console.log(%d); cc._RF.pop(); } }; });'%(i,identity,i,i)).encode()
def resources(z,base):
    z.writestr(base+'main/import/'+image_uuid+'.png',wrap(image))
    z.writestr(base+'main/config.json',json.dumps({'name':'main','uuids':[image_uuid],'paths':{'0':['textures/coin',0]}}))
    z.writestr(base+'main/texture.ktx2',b'\xabKTX 20\xbb\r\n\x1a\nfixture')
def make(name,key,binary_strings=None,framework=None,encrypted_native=False,plain=False,extra_key=None):
    output=root/(name+'.ipa')
    app='Payload/Test.app/'
    with zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr(app+'Info.plist',plistlib.dumps({'CFBundleExecutable':'Game','CFBundleIdentifier':'local.fixture'}))
        z.writestr(app+'Game',macho(binary_strings or [key],encrypted_native))
        if framework:
            z.writestr(app+'Frameworks/Engine.framework/Engine',macho([framework]))
        for i in range(2):
            data=module_source(i)
            z.writestr(app+'assets/main/index%d.jsc'%i,wrap(data if plain else encrypt(data,key)))
        nested=io.BytesIO()
        with zipfile.ZipFile(nested,'w') as inner:
            data=b'System.register("Entry.ts", [], function () { return { setters: [], execute: function () {} }; });'
            inner.writestr('src/application.jsc',encrypt(data,extra_key or key) if not plain else data)
            library=b"module.exports = '\x01';"+b' '*256
            inner.writestr('src/library.jsc',encrypt(library,key) if not plain else library)
        z.writestr(app+'scripts',nested.getvalue())
        z.writestr(app+'assets/images/a.png',wrap(image))
        resources(z,app+'assets/')
    return str(output)
make('left','fixture-left-key')
make('right','fixture-right!')
make('framework','framework-key',binary_strings=['1234567890123456','unrelated'],framework='framework-key')
make('multi','first-key',binary_strings=['first-key','second-key'],extra_key='second-key')
make('unresolved','absent-key',binary_strings=['1234567890123456','decoy'])
make('encrypted','encrypted-key',encrypted_native=True)
make('plain','unused',plain=True)

def elf(key,wide=True,segments_only=False):
    data=key.encode()+b'\0xxtea_decrypt\0'
    ident=b'\x7fELF'+bytes([2 if wide else 1,1,1,0])+b'\0'*8
    size=64 if wide else 52
    machine=183 if wide else 40
    header_fmt='<HHIQQQIHHHHHH' if wide else '<HHIIIIIHHHHHH'
    if segments_only:
        phsize=56 if wide else 32
        header=struct.pack(header_fmt,3,machine,1,0,size,0,0,size,phsize,1,0,0,0)
        segment=struct.pack('<IIQQQQQQ',1,4,size+phsize,0,0,len(data),len(data),1) if wide else struct.pack('<IIIIIIII',1,size+phsize,0,0,len(data),len(data),4,1)
        return ident+header+segment+data
    text=b'\x1f\x20\x03\xd5'*4
    note=struct.pack('<III',4,20,3)+b'GNU\0'+bytes(range(20))
    names=b'\0.rodata\0.text\0.note.gnu.build-id\0.shstrtab\0'
    offsets=[size,size+len(data),size+len(data)+len(text),size+len(data)+len(text)+len(note)]
    shoff=offsets[-1]+len(names)
    shsize=64 if wide else 40
    header=struct.pack(header_fmt,3,machine,1,0,0,shoff,0,size,0,0,shsize,5,4)
    section_fmt='<IIQQQQIIQQ' if wide else '<IIIIIIIIII'
    rows=[(0,0,0,0,0,0,0,0,0,0)]
    for name,kind,flags,offset,length in [('.rodata',1,2,offsets[0],len(data)),('.text',1,6,offsets[1],len(text)),('.note.gnu.build-id',7,2,offsets[2],len(note)),('.shstrtab',3,0,offsets[3],len(names))]:
        rows.append((names.index(name.encode()),kind,flags,0,offset,length,0,0,1,0))
    return ident+header+data+text+note+names+b''.join(struct.pack(section_fmt,*row) for row in rows)

def manifest(wide_strings=False):
    strings=['manifest','application','package','local.android.fixture','versionName','1.2.3','versionCode','label']
    pool=b''; offsets=[]
    for value in strings:
        offsets.append(len(pool))
        raw=value.encode('utf-16le' if wide_strings else 'utf8')
        pool+=(struct.pack('<H',len(value))+raw+b'\0\0') if wide_strings else bytes([len(value),len(raw)])+raw+b'\0'
    start=28+len(offsets)*4
    string_pool=struct.pack('<HHIIIIII',1,28,start+len(pool),len(strings),0,0 if wide_strings else 0x100,start,0)+b''.join(struct.pack('<I',value) for value in offsets)+pool
    def tag(name,attributes):
        rows=b''.join(struct.pack('<IIIHBBI',0xffffffff,strings.index(key),0xffffffff,8,0,kind,value) for key,kind,value in attributes)
        return struct.pack('<HHIII',0x102,16,36+len(rows),1,0xffffffff)+struct.pack('<IIHHHHHH',0xffffffff,strings.index(name),20,20,len(attributes),0,0,0)+rows
    def end(name):
        return struct.pack('<HHIIIII',0x103,16,24,1,0xffffffff,0xffffffff,strings.index(name))
    body=string_pool+tag('manifest',[('package',3,3),('versionName',3,5),('versionCode',16,12)])+tag('application',[('label',1,0x7f010001)])+end('application')+end('manifest')
    return struct.pack('<HHI',3,8,8+len(body))+body

def apk(name,key,wide=True,segments_only=False,wide_strings=False,scripts=True):
    with zipfile.ZipFile(root/(name+'.apk'),'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('AndroidManifest.xml',manifest(wide_strings))
        abi='arm64-v8a' if wide else 'armeabi-v7a'
        z.writestr('lib/'+abi+'/libcocos.so',elf(key,wide,segments_only))
        if wide and not segments_only:
            z.writestr('lib/armeabi-v7a/libcocos.so',elf(key,False))
        if scripts:
            for i in range(2):
                z.writestr('assets/assets/main/index%d.jsc'%i,wrap(encrypt(module_source(i),key)))
            z.writestr('assets/src/application.jsc',encrypt(b'System.register("Entry.ts", [], function () { return { setters: [], execute: function () {} }; });',key))
            z.writestr('assets/src/library.jsc',encrypt(b"module.exports = '\x01';"+b' '*256,key))
        z.writestr('assets/images/a.png',wrap(image))
        resources(z,'assets/assets/')
        z.writestr('classes.dex',b'dex\n035\0fixture')
        z.writestr('res/drawable/icon.png',b'platform icon')
        z.writestr('META-INF/CERT.RSA',b'test signing data')
apk('android-left','android-left-key')
apk('android-right','android-right!')
apk('android-32','android-arm-key',False,wide_strings=True)
apk('android-stripped','android-strip',segments_only=True)
apk('android-native','unused',scripts=False)

# Ordinary Android/iOS apps: no Cocos config, UUIDs or source project.
def plain_apk(name,changed=False,engine=None):
    with zipfile.ZipFile(root/(name+'.apk'),'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('AndroidManifest.xml','<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="local.plain" android:versionName="2.0"><application android:label="Plain"/></manifest>')
        z.writestr('classes.dex',b'dex\n035\0'+(b'new' if changed else b'old'))
        z.writestr('res/drawable/icon.png',image)
        z.writestr('assets/coin.png',image)
        z.writestr('assets/config.json','{"api":"https://example.invalid"}')
        z.writestr('assets/readme.txt','hello')
        z.writestr('lib/arm64-v8a/libapp.so',elf('ordinary-string'))
        if changed:
            z.writestr('assets/new.json','{}')
        else:
            z.writestr('assets/old.txt','old')
        if engine=='unity':
            z.writestr('lib/arm64-v8a/libunity.so',elf('unity-string'))
            z.writestr('assets/bin/Data/data.unity3d',b'unity serialized resource')
        if engine=='flutter':
            z.writestr('lib/arm64-v8a/libflutter.so',elf('flutter-string'))
            z.writestr('assets/flutter_assets/AssetManifest.bin',b'flutter binary manifest')
plain_apk('plain-android')
plain_apk('plain-android-new',True)
plain_apk('unity',engine='unity')
plain_apk('flutter',engine='flutter')
def macho32():
    start=28+56+68
    text=b'\x00\xbf'*8
    header=struct.pack('<IiiIIII',0xfeedface,12,0,2,1,124,0)
    segment=struct.pack('<II16sIIIIiiII',1,124,b'__TEXT',0,start+len(text),0,start+len(text),7,5,1,0)
    section=struct.pack('<16s16sIIIIIIIII',b'__text',b'__TEXT',start,len(text),start,1,0,0,0x80000400,0,0)
    return header+segment+section+text
for name,binary in [('plain-ios',macho(['ordinary-ios'])),('encrypted-ios',macho(['hidden'],True)),('legacy-ios',macho32())]:
    with zipfile.ZipFile(root/(name+'.ipa'),'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('Payload/Plain.app/Info.plist',plistlib.dumps({'CFBundleExecutable':'Plain','CFBundleIdentifier':'local.plain.ios'}))
        z.writestr('Payload/Plain.app/Plain',binary)
        z.writestr('Payload/Plain.app/icon.png',image)
        z.writestr('Payload/Plain.app/Assets.car',b'opaque asset catalog')
        z.writestr('Payload/Plain.app/config.json','{"theme":"dark"}')
for name,entries in {
    'traversal':[('../escape.txt',b'bad')],
    'absolute':[('/escape.txt',b'bad')],
    'empty':[('./',b'')],
    'backslash':[(r'assets\bad.txt',b'bad')],
    'collision':[('assets/A.txt',b'one'),('assets/a.txt',b'two')],
    'conflict':[('assets/data',b'file'),('assets/data/child.txt',b'child')],
    'symlink':[('assets/link',b'/tmp')]
}.items():
    with zipfile.ZipFile(root/('unsafe-'+name+'.apk'),'w') as z:
        z.writestr('AndroidManifest.xml','<manifest package="local.unsafe"/>')
        for filename,data in entries:
            if name=='symlink':
                entry=zipfile.ZipInfo(filename);entry.create_system=3;entry.external_attr=0o120777<<16
                z.writestr(entry,data)
            else:
                z.writestr(filename,data)
`;

function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'app-package-crypto-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const generated=spawnSync('python3',['-c',fixtureScript,root],{encoding:'utf8'});
  assert.equal(generated.status,0,generated.stderr);
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',timeout:30000});
  const ok=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);};
  const scan=(name,...args)=>ok(run('crypto-info','--ipa',path.join(root,name+'.ipa'),...args));
  return {root,run,ok,scan};
}

test('ordinary APK/IPA inspection needs no Cocos project and retains generic paths and resources',t=>{
  const f=fixture(t);
  for(const [name,type,count] of [['plain-android','apk',8],['plain-ios','ipa',5]]) {
    const result=f.ok(f.run('inspect','--file',path.join(f.root,name+'.'+type),'--out',path.join(f.root,name+'-report')));
    const report=JSON.parse(fs.readFileSync(result.data,'utf8'));
    assert.equal(result.packageType,type);
    assert.equal(result.summary.files,count);
    assert.equal(result.summary.coverageIssues,0);
    assert.equal(result.summary.nativeBinaries,1);
    assert.equal(result.summary.decodedScripts,0);
    assert.deepEqual(result.engines,[]);
    assert.ok(report.files.every(row=>row.resourceUuid===null));
    assert.ok(report.files.some(row=>row.resourceType==='image'));
    assert.equal(report.crypto.binaries.length,1);
    assert.equal(JSON.stringify(report).includes('decodedFile'),false);
    if(type==='apk') {
      assert.ok(report.files.some(row=>row.path==='assets/config.json'));
      assert.ok(report.files.some(row=>row.path==='res/drawable/icon.png'&&row.resourceType==='image'));
    }
  }
  for(const engine of ['unity','flutter']) {
    const result=f.ok(f.run('inspect','--apk',path.join(f.root,engine+'.apk'),'--out',path.join(f.root,engine+'-report')));
    assert.equal(result.engines[0].name,engine);
    assert.equal(result.summary.coverageIssues,0);
  }
});

test('direct package comparison and config without project cover ordinary files, images and native code',t=>{
  const f=fixture(t),left=path.join(f.root,'plain-android.apk'),right=path.join(f.root,'plain-android-new.apk');
  const result=f.ok(f.run('compare','--left',left,'--right',right,'--out','direct'));
  const report=JSON.parse(fs.readFileSync(result.data,'utf8'));
  assert.equal(result.summary.leftTypeScriptModules,0);
  assert.equal(result.summary.changedFiles,1);
  assert.equal(result.summary.addedFiles,1);
  assert.equal(result.summary.removedFiles,1);
  assert.equal(result.summary.leftImageFiles,2);
  assert.equal(result.summary.matchedLeftImageFiles,2);
  assert.equal(result.summary.comparableNativePairs,1);
  assert.equal(result.summary.identicalNativeText,1);
  assert.equal(result.summary.coverageIssues,0);
  assert.ok(report.fileChanges.some(row=>row.path==='classes.dex'&&row.status==='changed'));
  assert.ok(report.duplicateResources.some(row=>row.leftPath==='res/drawable/icon.png'));
  assert.ok(fs.existsSync(path.join(path.dirname(result.data),'file-changes.csv')));
  const config=path.join(f.root,'generic.json');
  fs.writeFileSync(config,JSON.stringify({version:1,comparison:{left:{file:left},right:{file:right}}}));
  assert.equal(f.ok(f.run('compare','--config',config,'--out','config-report')).summary.changedFiles,1);
  const cross=f.ok(f.run('compare','--left',left,'--right',path.join(f.root,'plain-ios.ipa'),'--out','cross-report'));
  assert.equal(cross.summary.matchedLeftImageFiles,2);
  assert.equal(cross.summary.coverageIssues,0);
});

test('native encryption without scripts and Mach-O32 are recognized for ordinary IPA apps',t=>{
  const f=fixture(t);
  const encrypted=f.ok(f.run('crypto-info','--file',path.join(f.root,'encrypted-ios.ipa')));
  assert.equal(encrypted.keySource,'unresolved');
  assert.equal(encrypted.binaries[0].encrypted,true);
  assert.equal(encrypted.keys.length,0);
  assert.ok(encrypted.algorithms.some(row=>row.kind==='native-encryption'));
  const legacy=f.ok(f.run('inspect','--ipa',path.join(f.root,'legacy-ios.ipa'),'--out','legacy-report'));
  const data=JSON.parse(fs.readFileSync(legacy.data,'utf8'));
  assert.equal(data.files.find(row=>row.native).native.bits,32);
  assert.equal(data.files.find(row=>row.native).native.architecture,'arm');
  assert.equal(legacy.summary.coverageIssues,0);
});

test('extraction preserves APK/IPA bytes and rejects unsafe layouts without partial output',t=>{
  const f=fixture(t);
  for(const [name,type] of [['plain-android','apk'],['plain-ios','ipa']]) {
    const file=path.join(f.root,name+'.'+type),out=path.join(f.root,name+'-extracted');
    const result=f.ok(f.run('extract','--file',file,'--out',out));
    assert.equal(result.packageType,type);
    const checked=spawnSync('python3',['-c',`import pathlib,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
 for entry in archive.infolist():
  if not entry.is_dir(): assert pathlib.Path(sys.argv[2],entry.filename).read_bytes()==archive.read(entry)
`,file,out],{encoding:'utf8'});
    assert.equal(checked.status,0,checked.stderr);
    assert.match(f.run('extract','--file',file,'--out',out).stderr,/already exists/);
  }
  for(const kind of ['traversal','absolute','empty','backslash','collision','conflict','symlink']) {
    const out=path.join(f.root,'unsafe-output-'+kind);
    const result=f.run('extract','--file',path.join(f.root,'unsafe-'+kind+'.apk'),'--out',out);
    assert.equal(result.status,1,kind);
    assert.equal(fs.existsSync(out),false,kind);
  }
  const out=path.join(f.root,'too-large');
  const limited=f.run('extract','--file',path.join(f.root,'plain-android.apk'),'--out',out,'--max-total-bytes','1');
  assert.equal(limited.status,1);
  assert.match(limited.stderr,/size limits/);
  assert.equal(fs.existsSync(out),false);
  assert.equal(fs.existsSync(path.join(f.root,'escape.txt')),false);
});

test('crypto-info extracts and verifies a binary key without configuration; saved report contains requested key',t=>{
  const f=fixture(t),out=path.join(f.root,'crypto.local.json');
  const result=f.scan('left','--out',out);
  assert.equal(result.keySource,'binary');
  assert.equal(result.keys.length,1);
  assert.equal(result.keys[0].key,'fixture-left-key');
  assert.equal(result.keys[0].evidence.binary,'Game');
  assert.equal(result.keys[0].validatedFiles.length,3);
  assert.ok(result.keys[0].validatedFiles.some(file=>file.startsWith('@embedded/')));
  assert.ok(result.algorithms.some(row=>row.algorithm==='XXTEA'&&row.status==='verified'));
  assert.ok(result.algorithms.some(row=>row.algorithm==='wrapped-gzip'&&row.kind==='compression'));
  assert.equal(JSON.parse(fs.readFileSync(out,'utf8')).keys[0].key,'fixture-left-key');
  assert.equal(fs.statSync(out).mode&0o777,0o600);
  const existing=f.run('crypto-info','--ipa',path.join(f.root,'left.ipa'),'--out',out);
  assert.equal(existing.status,1);
  assert.match(existing.stderr,/already exists/);
  assert.equal(JSON.parse(fs.readFileSync(out,'utf8')).keys[0].key,'fixture-left-key');
});

test('discovery falls back to framework binaries and supports multiple verified keys',t=>{
  const f=fixture(t);
  const result=f.scan('framework');
  assert.equal(result.keys[0].key,'framework-key');
  assert.equal(result.keys[0].evidence.binary,'Frameworks/Engine.framework/Engine');
  const multi=f.scan('multi');
  assert.deepEqual(multi.keys.map(row=>row.key).sort(),['first-key','second-key']);
  assert.equal(multi.coverage.length,0);
});

test('unverified keys, encrypted native ranges and scan limits are reported without guessing',t=>{
  const f=fixture(t);
  for(const name of ['unresolved','encrypted']) {
    const result=f.scan(name);
    assert.equal(result.keys.length,0);
    assert.equal(result.keySource,'unresolved');
    assert.ok(result.algorithms.some(row=>row.algorithm==='unknown'&&row.status==='unresolved'));
    assert.ok(result.coverage.some(row=>row.kind==='key-unresolved'));
    if(name==='encrypted')assert.ok(result.coverage.some(row=>row.kind==='encrypted-native-code'));
  }
  const limited=f.scan('framework','--max-key-candidates','1');
  assert.equal(limited.keys.length,0);
  assert.ok(limited.coverage.some(row=>row.kind==='key-search-limit'));
  const invalid=f.run('crypto-info','--ipa',path.join(f.root,'left.ipa'),'--max-key-work','0');
  assert.equal(invalid.status,1);
  assert.match(invalid.stderr,/positive integer/);
});

test('plain wrapped scripts report compression separately and do not require a key',t=>{
  const f=fixture(t),result=f.scan('plain');
  assert.equal(result.keys.length,0);
  assert.equal(result.keySource,'not-required');
  assert.ok(result.algorithms.some(row=>row.algorithm==='none'&&row.kind==='script-encryption'));
  assert.ok(result.algorithms.some(row=>row.algorithm==='wrapped-gzip'&&row.kind==='compression'));
});

test('compare automatically decodes both IPAs and keeps extracted keys out of comparison reports',t=>{
  const f=fixture(t),project=path.join(f.root,'project'),config=path.join(f.root,'config.json');
  fs.mkdirSync(project);
  fs.writeFileSync(config,JSON.stringify({version:1,project,output:'./output',comparison:{left:{ipa:'./left.ipa'},right:{ipa:'./right.ipa'}}}));
  const result=f.ok(f.run('compare','--config',config));
  assert.equal(result.summary.coverageIssues,0);
  assert.equal(result.summary.leftTypeScriptModules,3);
  assert.equal(result.summary.rightTypeScriptModules,3);
  const raw=fs.readFileSync(result.data,'utf8'),data=JSON.parse(raw);
  assert.equal(data.left.crypto.keySource,'binary');
  assert.equal(data.right.crypto.keySource,'binary');
  assert.equal(data.left.scripts.length,4);
  assert.equal(data.right.scripts.length,4);
  assert.ok(data.left.crypto.keys[0].keySha256);
  assert.equal(raw.includes('fixture-left-key'),false);
  assert.equal(raw.includes('fixture-right!'),false);
  assert.equal(data.left.files.find(row=>row.path==='assets/main/index0.jsc').encoding,'wrapped-gzip+xxtea');
});

function comparisonFixture(t,left,right,extra={}) {
  const f=fixture(t),project=path.join(f.root,'project'),config=path.join(f.root,'config.json');
  fs.mkdirSync(project);
  const settings={version:1,project,output:'./output',comparison:{left:{file:left},right:{file:right},...extra}};
  fs.writeFileSync(config,JSON.stringify(settings));
  const result=f.ok(f.run('compare','--config',config));
  return {...f,project,config,settings,result,data:JSON.parse(fs.readFileSync(result.data,'utf8'))};
}

test('crypto-info detects APK contents, ELF32/64 and stripped sections, and reads binary Android XML',t=>{
  const f=fixture(t);
  for(const [name,key,architecture,flag] of [['android-left','android-left-key','arm64','--file'],['android-32','android-arm-key','arm','--apk'],['android-stripped','android-strip','arm64','--file']]) {
    const result=f.ok(f.run('crypto-info',flag,path.join(f.root,name+'.apk')));
    assert.equal(result.packageType,'apk');
    assert.equal(result.metadata.packageId,'local.android.fixture');
    assert.equal(result.metadata.version,'1.2.3');
    assert.equal(result.metadata.versionCode,'12');
    assert.equal(result.metadata.displayName,'@0x7f010001');
    assert.equal(result.keys[0].key,key);
    assert.equal(result.keys[0].evidence.architecture,architecture);
    assert.equal(result.keys[0].evidence.offsetKind,'ELF file-relative');
    assert.equal(result.binaries[0].format,'ELF');
    assert.equal(result.coverage.length,0);
  }
  const renamed=path.join(f.root,'android-renamed.ipa');
  fs.copyFileSync(path.join(f.root,'android-left.apk'),renamed);
  assert.equal(f.ok(f.run('crypto-info','--file',renamed)).packageType,'apk');
  const ambiguous=f.run('crypto-info','--file',renamed,'--ipa',renamed);
  assert.equal(ambiguous.status,1);
  assert.match(ambiguous.stderr,/exactly one/);
});

test('APK comparison covers scripts, UUIDs, Cocos resource paths, both ABIs and ELF code/build IDs',t=>{
  const f=comparisonFixture(t,'./android-left.apk','./android-right.apk');
  assert.equal(f.result.summary.coverageIssues,0);
  assert.equal(f.data.left.packageType,'apk');
  assert.equal(f.data.right.packageType,'apk');
  assert.equal(f.result.summary.leftTypeScriptModules,3);
  assert.equal(f.result.summary.sameNameAndUuid,2);
  assert.equal(f.result.summary.comparableNativePairs,2);
  assert.equal(f.result.summary.identicalNativeText,2);
  assert.ok(f.data.native.every(row=>row.leftFormat==='ELF'&&row.textBytesComparable));
  assert.ok(f.data.native.every(row=>row.leftBuildId==='000102030405060708090a0b0c0d0e0f10111213'));
  assert.equal(f.data.left.scripts.length,4);
  const coin=f.data.left.files.find(row=>row.path.endsWith('22345678-1234-4234-8234-123456789abc.png'));
  assert.equal(coin.path,'assets/main/import/22345678-1234-4234-8234-123456789abc.png');
  assert.equal(coin.archivePath,'assets/assets/main/import/22345678-1234-4234-8234-123456789abc.png');
  assert.deepEqual(coin.resources,['main/textures/coin']);
  assert.equal(f.data.left.files.find(row=>row.path.endsWith('.ktx2')).category,'game-image');
  assert.equal(f.data.left.files.find(row=>row.path==='classes.dex').category,'android-dex');
  assert.equal(f.data.left.files.find(row=>row.path==='res/drawable/icon.png').category,'android-resource');
  assert.equal(f.data.left.files.find(row=>row.path==='META-INF/CERT.RSA').category,'signing');
  const report=fs.readFileSync(f.result.report,'utf8');
  assert.match(report,/安装包对比结果/);
  assert.match(report,/local.android.fixture/);
  assert.equal(JSON.stringify(f.data).includes('android-left-key'),false);
});

test('IPA/APK comparison shares scripts and assets, and distinguishes Mach-O from ELF',t=>{
  const f=comparisonFixture(t,'./left.ipa','./android-right.apk',{nativePairs:{Game:'lib/arm64-v8a/libcocos.so'}});
  assert.equal(f.result.summary.coverageIssues,0);
  assert.equal(f.data.left.packageType,'ipa');
  assert.equal(f.data.right.packageType,'apk');
  assert.equal(f.result.summary.sharedModuleNames,3);
  assert.equal(f.result.summary.exactCompiledModuleText,3);
  assert.ok(f.result.summary.matchedLeftImageFiles>=2);
  const pair=f.data.native.find(row=>row.leftPath==='Game');
  assert.equal(pair.leftFormat,'Mach-O');
  assert.equal(pair.rightFormat,'ELF');
  assert.equal(pair.sameTextBytes,true);
  assert.equal(pair.textBytesComparable,false);
});

test('APK comparison feeds source audit, deletion, shared name/UUID migration and rollback',t=>{
  const f=comparisonFixture(t,'./android-left.apk','./android-right.apk');
  const write=(relative,value)=>{
    const file=path.join(f.project,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value));
  };
  const source='export class Hero0 { value = 1; }';
  write('assets/Hero0.ts',source);
  write('assets/Hero0.ts.meta',{uuid:'12345678-1234-4234-8234-123456789abc'});
  write('assets/main/textures/coin.png',Buffer.from('\x89PNG\r\n\x1a\nexample','latin1'));
  write('assets/main/textures/coin.png.meta',{uuid:'22345678-1234-4234-8234-123456789abc'});
  f.settings.migration={include:['assets/**/*.ts'],names:{enabled:true,select:'shared',prefix:'Card',case:'pascal'},uuid:{mode:'shared',namespace:'32345678-1234-4234-8234-123456789abc'}};
  fs.writeFileSync(f.config,JSON.stringify(f.settings));
  const audit=f.ok(f.run('audit','--config',f.config));
  const auditData=JSON.parse(fs.readFileSync(audit.data,'utf8'));
  assert.ok(auditData.resources.some(row=>row.source==='assets/main/textures/coin.png'&&row.status==='no-local-reference'));
  const migration=f.ok(f.run('plan','--config',f.config));
  assert.equal(migration.summary.scriptFiles,1);
  const migrated=f.ok(f.run('apply','--plan',migration.file,'--yes'));
  assert.match(fs.readFileSync(path.join(f.project,'assets/CardHero0.ts'),'utf8'),/class CardHero0/);
  assert.notEqual(JSON.parse(fs.readFileSync(path.join(f.project,'assets/CardHero0.ts.meta'),'utf8')).uuid,'12345678-1234-4234-8234-123456789abc');
  f.ok(f.run('rollback','--receipt',migrated.receipt,'--yes'));
  assert.equal(fs.readFileSync(path.join(f.project,'assets/Hero0.ts'),'utf8'),source);
  const deletion=f.ok(f.run('delete-plan','--config',f.config,'--select','assets/main/textures/coin.png'));
  const deleted=f.ok(f.run('apply','--plan',deletion.file,'--yes'));
  assert.equal(fs.existsSync(path.join(f.project,'assets/main/textures/coin.png')),false);
  f.ok(f.run('rollback','--receipt',deleted.receipt,'--yes'));
  assert.ok(fs.existsSync(path.join(f.project,'assets/main/textures/coin.png')));
});

test('APKs with native assets and no JavaScript support comparison and decoded output',t=>{
  const f=fixture(t),project=path.join(f.root,'project'),config=path.join(f.root,'config.json');
  fs.mkdirSync(project);
  fs.writeFileSync(config,JSON.stringify({version:1,project,output:'./output',comparison:{left:{apk:'./android-native.apk'},right:{file:'./android-native.apk'}}}));
  const result=f.ok(f.run('compare','--config',config,'--keep-decoded'));
  assert.equal(result.summary.coverageIssues,0);
  assert.equal(result.summary.leftTypeScriptModules,0);
  assert.equal(result.summary.comparableNativePairs,2);
  assert.ok(fs.existsSync(path.join(f.root,'output/comparison/decoded-scripts/left')));
});

test('malformed Android metadata and ELF libraries produce coverage while valid scripts still decode',t=>{
  const f=fixture(t);
  const modify=spawnSync('python3',['-c',String.raw`
import pathlib,sys,zipfile
root=pathlib.Path(sys.argv[1])
with zipfile.ZipFile(root/'android-left.apk') as source, zipfile.ZipFile(root/'broken.apk','w') as target:
    for entry in source.infolist():
        target.writestr(entry.filename,b'invalid manifest' if entry.filename=='AndroidManifest.xml' else source.read(entry))
    target.writestr('lib/arm64-v8a/libcocos-bad.so',b'\x7fELFbad')
`,f.root],{encoding:'utf8'});
  assert.equal(modify.status,0,modify.stderr);
  const result=f.ok(f.run('crypto-info','--file',path.join(f.root,'broken.apk')));
  assert.equal(result.keys[0].key,'android-left-key');
  assert.ok(result.coverage.some(row=>row.kind==='native-parse'));
  assert.ok(result.coverage.some(row=>row.kind==='manifest-metadata'));
});
