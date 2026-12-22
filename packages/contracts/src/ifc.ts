import { ifcBuildingElementsData } from './generated/ifc.js';

/** Curated IFC4 ADD2 TC1 classes, enumeration values and common property sets. */
export const ifcBuildingElements = ifcBuildingElementsData.classes;
export type IfcClass = typeof ifcBuildingElements[number]['name'];
export type IfcPropertySet = { readonly name: string; readonly properties: readonly string[] };

const classes = new Map<string, typeof ifcBuildingElements[number]>(ifcBuildingElements.map(entry => [entry.name, entry]));

export function isIfcClass(value: unknown): value is IfcClass {
  return typeof value === 'string' && classes.has(value);
}

/** Unknown classes have no suggested properties; callers can validate with isIfcClass. */
export function psetsFor(ifcClass: string): readonly IfcPropertySet[] {
  return classes.get(ifcClass)?.psets ?? [];
}
