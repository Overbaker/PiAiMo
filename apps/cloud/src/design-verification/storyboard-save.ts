// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignStoryboardSave } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { CloudServices } from '../services/index.js';
type AiMoSessionService = Pick<CloudServices, 'store' | 'auth' | 'artifacts' | 'devices' | 'project' | 'options' | 'getRun' | 'getExecutionResult' | 'getWorkingSet'>;
import { ProjectFilesHttp } from '../workspace/project-files-http.js';
import { fail } from '../store.js';
import { prepareStoryboardSave, STORYBOARD_PATH } from './storyboard.js';
import { readDesignStoryboardHttp } from './http.js';

/** Fixed destination, fd-relative no-follow opens, kernel lock, hash compare and atomic rename. */
export const STORYBOARD_CAS_SCRIPT = String.raw`
import os,sys,json,hashlib,fcntl,stat,secrets
root=sys.argv[1]
request=json.load(sys.stdin)
def digest(b): return 'sha256:'+hashlib.sha256(b).hexdigest()
def respond(status): print(json.dumps({'status':status}))
rootfd=dirfd=lockfd=None; tmp=None
try:
 rootfd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 lockfd=os.open('.aimo-storyboard.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600,dir_fd=rootfd)
 if not stat.S_ISREG(os.fstat(lockfd).st_mode): raise ValueError('unsafe')
 fcntl.flock(lockfd,fcntl.LOCK_EX)
 dirfd=os.open('design',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=rootfd)
 def read():
  fd=os.open('storyboard.md',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=dirfd)
  try:
   if not stat.S_ISREG(os.fstat(fd).st_mode): raise ValueError('unsafe')
   data=os.read(fd,1048577)
   if len(data)>1048576: raise ValueError('limit')
   return data
  finally: os.close(fd)
 content=request['content'].encode('utf8')
 if len(content)>1048576: raise ValueError('limit')
 if digest(read())!=request['expectedSourceDigest']: respond('conflict')
 else:
  tmp='.storyboard-'+secrets.token_hex(16)+'.tmp'
  fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=dirfd)
  try:
   with os.fdopen(fd,'wb',closefd=False) as file: file.write(content); file.flush(); os.fsync(fd)
  finally: os.close(fd)
  current=os.stat('design',dir_fd=rootfd,follow_symlinks=False)
  if current.st_ino!=os.fstat(dirfd).st_ino or current.st_dev!=os.fstat(dirfd).st_dev: raise ValueError('unsafe')
  if digest(read())!=request['expectedSourceDigest']: respond('conflict')
  else:
   os.replace(tmp,'storyboard.md',src_dir_fd=dirfd,dst_dir_fd=dirfd); tmp=None; os.fsync(dirfd); respond('saved')
except FileNotFoundError: respond('missing')
except Exception: respond('unavailable')
finally:
 if tmp is not None and dirfd is not None:
  try: os.unlink(tmp,dir_fd=dirfd)
  except OSError: pass
 for fd in (dirfd,lockfd,rootfd):
  if fd is not None: os.close(fd)
`;

export async function saveDesignStoryboard(sessions: AiMoSessionService, actor: Actor, projectId: string, request: DesignStoryboardSave) {
  sessions.project(actor, projectId);
  const workspace = sessions.options.projectWorkspace;
  if (!workspace) fail(503, 'project_workspace_unavailable', 'capability', 'Project workspace is unavailable.');
  const files = new ProjectFilesHttp(sessions, workspace);
  const current = await files.handle('getProjectFileContent', actor, { id: projectId }, new URLSearchParams({ path: STORYBOARD_PATH }));
  if (current.kind !== 'bytes') fail(503, 'storyboard_unavailable', 'storage', 'Story source is unavailable.');
  const prepared = prepareStoryboardSave(projectId, current.bytes.toString('utf8'), request.expectedSourceDigest, request.draft);
  if (prepared.status === 'conflict') fail(409, 'storyboard_conflict', 'conflict', 'The story changed. Your draft has been preserved; refresh before saving.');
  if (prepared.status !== 'ready') fail(400, 'storyboard_edit_invalid', 'validation', 'Only existing chapter order, captions and confirmation can be edited.');
  sessions.project(actor, projectId);
  const write = await workspace.sandbox.exec(projectId, ['/usr/bin/python3', '-c', STORYBOARD_CAS_SCRIPT, '/project'], {
    stdin: JSON.stringify({ expectedSourceDigest: prepared.expectedSourceDigest, content: prepared.content }), timeoutMs: 30_000,
  });
  let status: string | undefined;
  try { status = JSON.parse(write.stdout.toString('utf8')).status; } catch { /* Truncated output never reports success. */ }
  if (status === 'conflict') fail(409, 'storyboard_conflict', 'conflict', 'The story changed before saving. Your draft has been preserved.');
  if (write.exitCode !== 0 || write.timedOut || status !== 'saved') fail(503, 'storyboard_save_unavailable', 'storage', 'Story save could not be confirmed. Refresh to inspect the current source.');
  sessions.project(actor, projectId);
  return readDesignStoryboardHttp(sessions, actor, projectId);
}
