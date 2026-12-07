import BpmnModdle from 'bpmn-moddle';
import { BpmnLayoutError } from './errors.js';

interface ParseWarning {
  message: string;
  element?: { $type?: string; id?: string };
  property?: string;
  error?: Error;
}

export async function parseDefinitions(
  xml: string,
  moddle = new BpmnModdle(),
): Promise<{ definitions: any; warnings: ParseWarning[] }> {
  if (typeof xml !== 'string' || !xml.trim()) throw new BpmnLayoutError('BPMN XML must be a non-empty string.');
  try {
    const parsed = await moddle.fromXML(xml);
    return { definitions: parsed.rootElement, warnings: parsed.warnings ?? [] };
  } catch (error) {
    throw new BpmnLayoutError(`Unable to parse BPMN XML: ${(error as Error).message}`, [], { cause: error });
  }
}
