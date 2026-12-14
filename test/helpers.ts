import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import BpmnModdle from 'bpmn-moddle';
import { contains } from '../src/geometry.js';

export const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const directions = ['left-to-right', 'top-to-bottom'] as const;

export function fixture(name: string): Promise<string> {
  return readFile(join(fixtures, name.endsWith('.bpmn') ? name : `${name}.bpmn`), 'utf8');
}

export async function parse(xml: string): Promise<any> {
  return (await new BpmnModdle().fromXML(xml)).rootElement;
}

export function planeElements(definitions: any): any[] {
  return definitions.diagrams[0]?.plane?.planeElement ?? [];
}

export function shapeMap(definitions: any): Map<string, any> {
  return new Map(planeElements(definitions)
    .filter((element) => element.$type === 'bpmndi:BPMNShape')
    .map((element) => [element.bpmnElement.id, element]));
}

export function edgeMap(definitions: any): Map<string, any> {
  return new Map(planeElements(definitions)
    .filter((element) => element.$type === 'bpmndi:BPMNEdge')
    .map((element) => [element.bpmnElement.id, element]));
}

export function inside(inner: any, outer: any): boolean {
  return contains(outer, inner);
}
