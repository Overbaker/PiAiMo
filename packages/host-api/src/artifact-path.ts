// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef } from './schemas.js';

export function artifactReadPath(ref: ArtifactRef, name?: string): string {
  return `/aimo/artifacts/${ref.artifactId}/${ref.version}${name === undefined ? '' : `/${name}`}`;
}
