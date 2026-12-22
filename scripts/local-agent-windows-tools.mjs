// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';

// Official upstream release archives; hashes pin the complete binary + license payload.
export const WINDOWS_LOCAL_TOOLS = [
  { repo: 'BurntSushi/ripgrep', tag: '14.1.1', directory: 'ripgrep-14.1.1-x86_64-pc-windows-msvc', binary: 'rg.exe',
    sha256: 'd0f534024c42afd6cb4d38907c25cd2b249b79bbe6cc1dbee8e3e37c2b6e25a1', licenses: ['COPYING', 'LICENSE-MIT', 'UNLICENSE'] },
  { repo: 'sharkdp/fd', tag: 'v10.2.0', directory: 'fd-v10.2.0-x86_64-pc-windows-msvc', binary: 'fd.exe',
    sha256: '92ac9e6b0a0c6ecdab638ffe210dc786403fff4c66373604cf70df27be45e4fe', licenses: ['LICENSE-APACHE', 'LICENSE-MIT'] },
];
export function verifyToolArchive(bytes, artifact) {
  if (createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw new Error('Local agent tool archive hash mismatch: ' + artifact.binary);
}
export async function packageWindowsLocalTools(destination) {
  mkdirSync(destination, { recursive: true });
  const scratch = mkdtempSync(join(destination, '.download-'));
  try {
    for (const artifact of WINDOWS_LOCAL_TOOLS) {
      const url = `https://github.com/${artifact.repo}/releases/download/${artifact.tag}/${artifact.directory}.zip`;
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`Tool download failed: ${response.status} ${url}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      verifyToolArchive(bytes, artifact);
      const archive = join(scratch, 'tool.zip'); writeFileSync(archive, bytes);
      // Extract only named entries; no archive-supplied path is used as a destination.
      execFileSync('python3', ['-c', `import json,pathlib,sys,zipfile
artifact=json.loads(sys.argv[3]); dest=pathlib.Path(sys.argv[2])
with zipfile.ZipFile(sys.argv[1]) as z:
 for name in [artifact['binary']]+artifact['licenses']:
  target=dest/'bin'/name if name==artifact['binary'] else dest/'licenses'/artifact['directory']/name
  target.parent.mkdir(parents=True,exist_ok=True)
  target.write_bytes(z.read(artifact['directory']+'/'+name))`, archive, destination, JSON.stringify(artifact)], { stdio: 'pipe' });
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
