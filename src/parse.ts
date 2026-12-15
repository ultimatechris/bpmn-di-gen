import BpmnModdle from 'bpmn-moddle';
import { SaxesParser } from 'saxes';
import { BpmnLayoutError } from './errors.js';

const MAX_XML_LENGTH = 8 * 1024 * 1024;
const MAX_XML_DEPTH = 1_024;
const diagramTagInParseWarning = /^unparsable content <(?:[^:/<>\s]+:)?BPMN(?:Diagram|Plane|Shape|Edge|Label(?:Style)?)[\s/>]/;

const BOOLEAN_ATTRS_BY_NS = new Map<string, ReadonlySet<string>>([
  ['http://www.omg.org/spec/BPMN/20100524/MODEL', new Set([
    'cancelActivity', 'cancelRemainingInstances', 'instantiate', 'isClosed', 'isCollection',
    'isExecutable', 'isForCompensation', 'isImmediate', 'isInterrupting', 'isReference',
    'isRequired', 'isSequential', 'isUnlimited', 'mustUnderstand', 'parallelMultiple',
    'testBefore', 'triggeredByEvent', 'waitForCompletion',
  ])],
  ['http://www.omg.org/spec/BPMN/20100524/DI', new Set([
    'isExpanded', 'isHorizontal', 'isMarkerVisible', 'isMessageVisible',
  ])],
  ['http://www.omg.org/spec/DD/20100524/DC', new Set([
    'isBold', 'isItalic', 'isStrikeThrough', 'isUnderline',
  ])],
]);

const CHAR_REF_PATTERN = /&#(?:x([0-9a-fA-F]+)|([0-9]+));/g;
// XML 1.0 whitespace is strictly SP, TAB, CR, LF — never JS \s (which matches U+FEFF, U+00A0, etc.).
const XML_TOKEN_PATTERN = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/[^ \t\r\n>]+[ \t\r\n]*>|<([^ \t\r\n/>]+)((?:[ \t\r\n]+[^ \t\r\n=/>]+[ \t\r\n]*=[ \t\r\n]*(?:"[^"]*"|'[^']*'))*[ \t\r\n]*\/?)>|&#(?:x([0-9a-fA-F]+)|([0-9]+));/g;
const XML_ATTR_PATTERN = /([ \t\r\n]+)([^ \t\r\n=/>]+)([ \t\r\n]*=[ \t\r\n]*)(?:(")([^"]*)"|(')([^']*)')/g;
const XML_EDGE_WS = /^[ \t\r\n]+|[ \t\r\n]+$/g;

export interface ParseWarning {
  message: string;
  element?: { $type?: string; id?: string };
  property?: string;
  error?: Error;
}

export function isDiagramParseWarning(warning: ParseWarning): boolean {
  const type = warning.element?.$type;
  return !!(type?.startsWith('bpmndi:') || type?.startsWith('di:') || type?.startsWith('dc:'))
    || diagramTagInParseWarning.test(warning.message);
}

function decodeSupplementaryCharRefs(text: string): string {
  if (!text.includes('&#')) return text;
  return text.replace(CHAR_REF_PATTERN, (match, hex?: string, dec?: string) => {
    const codePoint = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec!, 10);
    return codePoint > 0xFFFF ? String.fromCodePoint(codePoint) : match;
  });
}

const LONE_SURROGATE_PATTERN = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/;

function inspectStrictXml(xml: string): Map<number, Map<string, 'true' | 'false'>> {
  if (LONE_SURROGATE_PATTERN.test(xml)) {
    throw new Error('XML contains unpaired UTF-16 surrogate code units.');
  }
  // Check XML syntax strictly before moddle's lax parser recovers BPMN and DI content.
  const parser = new SaxesParser({ xmlns: true });
  const numericBooleanTags = new Map<number, Map<string, 'true' | 'false'>>();
  let depth = 0;
  let tagIndex = 0;

  parser.on('doctype', () => {
    throw new Error('XML DOCTYPE declarations are not supported.');
  });
  parser.on('opentag', (tag) => {
    depth += 1;
    if (depth > MAX_XML_DEPTH) {
      const message = `BPMN XML nesting exceeds the supported depth of ${MAX_XML_DEPTH}.`;
      throw new BpmnLayoutError(message, [{ severity: 'error', code: 'XML_DEPTH_LIMIT', message }]);
    }
    const booleanAttrs = BOOLEAN_ATTRS_BY_NS.get(tag.uri);
    if (booleanAttrs) {
      let rewrites: Map<string, 'true' | 'false'> | undefined;
      for (const [name, attr] of Object.entries(tag.attributes)) {
        if (attr.prefix || !booleanAttrs.has(attr.local)) continue;
        const trimmed = attr.value.replace(XML_EDGE_WS, '');
        if (trimmed === '1' || trimmed === '0') {
          rewrites ??= new Map();
          rewrites.set(name, trimmed === '1' ? 'true' : 'false');
        }
      }
      if (rewrites) numericBooleanTags.set(tagIndex, rewrites);
    }
    tagIndex += 1;
  });
  parser.on('closetag', () => {
    depth -= 1;
  });

  parser.write(xml).close();
  return numericBooleanTags;
}

export function validateStrictXml(xml: string): void {
  try {
    inspectStrictXml(xml);
  } catch (error) {
    if (error instanceof BpmnLayoutError) throw error;
    throw new BpmnLayoutError(`Generated BPMN XML is not well-formed: ${(error as Error).message}`, [], { cause: error });
  }
}

function normalizeXmlForModdle(
  xml: string,
  numericBooleanTags: ReadonlyMap<number, ReadonlyMap<string, 'true' | 'false'>>,
): string {
  if (!numericBooleanTags.size && !xml.includes('&#')) return xml;
  let tagIndex = 0;
  return xml.replace(XML_TOKEN_PATTERN, (match, tagName?: string, attrs?: string, hex?: string, dec?: string) => {
    if (tagName !== undefined) {
      const rewrites = numericBooleanTags.get(tagIndex);
      tagIndex += 1;
      if (!rewrites && (!attrs || !attrs.includes('&#'))) return match;
      const updatedAttrs = (attrs ?? '').replace(
        XML_ATTR_PATTERN,
        (_attrMatch, space: string, name: string, eq: string, dq?: string, dval?: string, sq?: string, sval?: string) => {
          const quote = dq ?? sq!;
          const rawValue = dq ? dval! : sval!;
          const value = rewrites?.get(name) ?? decodeSupplementaryCharRefs(rawValue);
          return `${space}${name}${eq}${quote}${value}${quote}`;
        },
      );
      return `<${tagName}${updatedAttrs}>`;
    }
    if (hex !== undefined || dec !== undefined) {
      const codePoint = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec!, 10);
      return codePoint > 0xFFFF ? String.fromCodePoint(codePoint) : match;
    }
    return match;
  });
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
  let parsed: Awaited<ReturnType<BpmnModdle['fromXML']>>;
  try {
    const numericBooleanTags = inspectStrictXml(xml);
    const normalizedXml = normalizeXmlForModdle(xml, numericBooleanTags);
    parsed = await moddle.fromXML(normalizedXml);
  } catch (error) {
    if (error instanceof BpmnLayoutError) throw error;
    throw new BpmnLayoutError(`Unable to parse BPMN XML: ${(error as Error).message}`, [], { cause: error });
  }
  const warnings: ParseWarning[] = parsed.warnings ?? [];
  const invalidIds = warnings.filter((warning) => !isDiagramParseWarning(warning)
    && /^(?:duplicate|illegal) ID </.test(warning.error?.message ?? ''));
  if (invalidIds.length) {
    throw new BpmnLayoutError('BPMN contains duplicate or invalid semantic IDs.', invalidIds.map(({ message }) => ({
      severity: 'error', code: 'INVALID_BPMN_ID', message,
    })));
  }
  const missingProcesses = warnings.filter(({ element, property }) => element?.$type === 'bpmn:Participant'
    && property === 'bpmn:processRef');
  if (missingProcesses.length) {
    throw new BpmnLayoutError('BPMN participants reference missing processes.', missingProcesses.map(({ element, message }) => ({
      severity: 'error', code: 'UNRESOLVED_PARTICIPANT_PROCESS', message, elementId: element?.id,
    })));
  }
  return { definitions: parsed.rootElement, warnings };
}
