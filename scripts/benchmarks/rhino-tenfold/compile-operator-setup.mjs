// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Local compile-only check against existing real public API assemblies; never loads/runs Rhino.
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(import.meta.dirname,'../../..');
const dir=mkdtempSync(join(tmpdir(),'aimo-native-setup-compile-'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const refs={
 'AiMo.Rhino':join(root,'AiMoOutput/net48/AiMo.Rhino.rhp'),
 'AiMo.Core':join(root,'AiMoOutput/net48/AiMo.Core.dll'),
 'RhinoCommon':join(homedir(),'.nuget/packages/rhinocommon/8.0.23304.9001/lib/net48/RhinoCommon.dll'),
 'Newtonsoft.Json':join(homedir(),'.nuget/packages/newtonsoft.json/13.0.3/lib/net45/Newtonsoft.Json.dll')
};
const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const source=readFileSync(new URL('./operator-setup.cs.in',import.meta.url),'utf8').replace('__NAMESPACE_PIN_HELPER__',readFileSync(new URL('./namespace-pins.cs.in',import.meta.url),'utf8'));
writeFileSync(join(dir,'Setup.cs'),source.replace('__OPERATOR_BUNDLE_BASE64__','e30='));
writeFileSync(join(dir,'Setup.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net48</TargetFramework><LangVersion>latest</LangVersion><ResolveAssemblyReferencesFindDependencies>false</ResolveAssemblyReferencesFindDependencies></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NETFramework.ReferenceAssemblies" Version="1.0.3" PrivateAssets="all"/>'+Object.entries(refs).map(([k,v])=>`<Reference Include="${xml(k)}"><HintPath>${xml(v)}</HintPath></Reference>`).join('')+'</ItemGroup></Project>');
const provenance={sourceSha256:sha(Buffer.from(source)),references:Object.fromEntries(Object.entries(refs).map(([k,path])=>[k,{path,sha256:sha(readFileSync(path))}]))};
writeFileSync(join(dir,'provenance.json'),JSON.stringify(provenance,null,2));
const run=spawnSync('dotnet',['build',join(dir,'Setup.csproj'),'--nologo','-v:q'],{encoding:'utf8'});
writeFileSync(join(dir,'build.log'),(run.stdout??'')+(run.stderr??''));
console.log(JSON.stringify({directory:dir,exitCode:run.status,compiledOnly:true,nativeExecuted:false}));
process.exitCode=run.status??1;
