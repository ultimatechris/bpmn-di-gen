import BpmnModdle from 'bpmn-moddle';
import { BpmnLayoutError } from './errors.js';

const MAX_XML_LENGTH = 8 * 1024 * 1024;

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
  if (typeof xml !== 'string' || !xml.length) throw new BpmnLayoutError('BPMN XML must be a non-empty string.');
  if (xml.length > MAX_XML_LENGTH) {
    const message = `BPMN XML exceeds the supported limit of ${MAX_XML_LENGTH} UTF-16 code units.`;
    throw new BpmnLayoutError(message, [{ severity: 'error', code: 'XML_SIZE_LIMIT', message }]);
  }
  if (!xml.trim()) throw new BpmnLayoutError('BPMN XML must be a non-empty string.');
  try {
    const parsed = await moddle.fromXML(xml);
    return { definitions: parsed.rootElement, warnings: parsed.warnings ?? [] };
  } catch (error) {
    throw new BpmnLayoutError(`Unable to parse BPMN XML: ${(error as Error).message}`, [], { cause: error });
  }
}
