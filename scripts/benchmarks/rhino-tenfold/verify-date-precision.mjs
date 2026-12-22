// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Local Json.NET regression only; no native/remote execution or model requests.
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const directory=mkdtempSync(join(tmpdir(),'aimo-native-dateprecision-'));
const reference=join(homedir(),'.nuget/packages/newtonsoft.json/13.0.3/lib/net6.0/Newtonsoft.Json.dll');
writeFileSync(join(directory,'Program.cs'),readFileSync(new URL('./date-precision.test.cs',import.meta.url)));
writeFileSync(join(directory,'Repro.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><Reference Include="Newtonsoft.Json"><HintPath>'+reference.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</HintPath></Reference></ItemGroup></Project>');
const run=spawnSync('dotnet',['run','--project',join(directory,'Repro.csproj')],{encoding:'utf8'});
writeFileSync(join(directory,'result.jsonl'),run.stdout??'');writeFileSync(join(directory,'stderr.txt'),run.stderr??'');
console.log(JSON.stringify({directory,exitCode:run.status,nativeExecuted:false}));process.exitCode=run.status??1;
