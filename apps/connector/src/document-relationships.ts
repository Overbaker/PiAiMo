import type { DocumentRelationship } from '@aimo/contracts/executor';
import { field } from './generated/router-client.js';
import { array, isUuid } from './reports.js';

/** Both ends must be present on the same observed Rhino process. */
export function documentRelationships(instances: Record<string, unknown>[], observedAt: string): DocumentRelationship[] {
  const relationships: DocumentRelationship[] = [];
  for (const host of instances) {
    if (field(host, 'kind') !== 'Grasshopper' || field(host, 'state') !== 'Ready') continue;
    const hostInstanceId = field(host, 'hostInstanceId'); if (!isUuid(hostInstanceId)) continue;
    const rhino = instances.find(candidate => field(candidate, 'kind') === 'Rhino' && field(candidate, 'state') === 'Ready' && field(candidate, 'hostInstanceId') === hostInstanceId);
    const rhinoDocuments = array(field(rhino, 'documents'));
    for (const document of array(field(host, 'documents'))) {
      const ghDocumentId = field(document, 'documentId'); const rhinoDocumentId = field(document, 'associatedRhinoDocumentId'); const source = field(document, 'associationSource');
      if (!isUuid(ghDocumentId) || !isUuid(rhinoDocumentId) || !['native', 'creation', 'runtime'].includes(String(source))) continue;
      if (!rhinoDocuments.some(candidate => field(candidate, 'documentId') === rhinoDocumentId)) continue;
      relationships.push({ hostInstanceId, ghDocumentId, rhinoDocumentId, source: source as DocumentRelationship['source'], observedAt });
    }
  }
  return relationships;
}
