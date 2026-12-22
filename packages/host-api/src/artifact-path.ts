import type { ArtifactRef } from './schemas.js';

export function artifactReadPath(ref: ArtifactRef, name?: string): string {
  return `/aimo/artifacts/${ref.artifactId}/${ref.version}${name === undefined ? '' : `/${name}`}`;
}
