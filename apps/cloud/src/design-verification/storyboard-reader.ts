// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Actor } from '../auth.js';
import { CloudError } from '../store.js';
import { ProjectFilesHttp } from '../workspace/project-files-http.js';
import { parseStoryboard, projectStoryboard, STORYBOARD_PATH, type StoryboardCurrentCriterion, type StoryboardProjection, type StoryboardRef, type StoryboardResolvedSource } from './storyboard.js';

/** Reuses the sandbox reader's membership, path, symlink and output-cap boundary. */
export async function readStoryboard(
  files: ProjectFilesHttp,
  actor: Actor,
  projectId: string,
  resolve: (ref: StoryboardRef) => Promise<StoryboardResolvedSource | undefined>,
  currentCriteria: ReadonlyMap<string, StoryboardCurrentCriterion>,
): Promise<StoryboardProjection> {
  let source: string | null;
  try {
    const result = await files.handle('getProjectFileContent', actor, { id: projectId }, new URLSearchParams({ path: STORYBOARD_PATH }));
    if (result.kind !== 'bytes') throw new Error('Expected project narrative bytes.');
    source = result.bytes.toString('utf8');
  } catch (error) {
    if (error instanceof CloudError && error.error.code === 'project_path_not_found') source = null;
    else throw error; // An authorization or unavailable sandbox error is not an empty story.
  }
  return projectStoryboard(parseStoryboard(projectId, source), resolve, currentCriteria);
}
