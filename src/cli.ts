#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { checkDi } from './check-di.js';
import { BpmnLayoutError, layoutBpmn } from './index.js';
import type { Diagnostic, DiPolicy, LayoutDirection, LayoutMetrics, LayoutSpacing } from './types.js';

interface CliOptions {
  input?: string;
  output?: string;
  direction?: LayoutDirection;
  spacing?: LayoutSpacing;
  diPolicy?: DiPolicy;
  pins?: string[];
  check?: boolean;
}

interface CliReport {
  status: 'written' | Awaited<ReturnType<typeof checkDi>>['status'] | 'error';
  diagnostics: Diagnostic[];
  metrics?: LayoutMetrics;
}

const checkExitCode = { valid: 0, 'needs-layout': 1, 'invalid-input': 2 } as const;

function usage(): string {
  return `Usage: bpmn-di-gen <input.bpmn> --output <output.bpmn> [options]
       bpmn-di-gen <input.bpmn> --check [--json]

Options:
  -o, --output <file>       Output BPMN file for layout
  --check                   Inspect existing DI without writing a file
  --json                    Write one JSON report to stdout
  --direction <direction>   left-to-right (default) or top-to-bottom
  --spacing <spacing>       compact, normal (default), or spacious
  --di-policy <policy>      replace (default), complete, or repair
  --pins <id1,id2,...>      Preserve existing DI for these element IDs
  -h, --help                Show this help`;
}

function parseArguments(args: string[]): CliOptions {
  const options: CliOptions = {};
  const nextValue = (index: number, option: string): string => {
    const value = args[index + 1];
    if (!value || value.startsWith('-')) {
      throw new Error(`Missing value for ${option}`);
    }
    return value;
  };
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === '-h' || value === '--help') {
      process.stdout.write(`${usage()}\n`);
      process.exit(0);
    } else if (value === '--check') {
      options.check = true;
    } else if (value === '--json') {
      continue;
    } else if (value === '-o' || value === '--output') {
      options.output = nextValue(index, value);
      index += 1;
    } else if (value === '--direction') {
      options.direction = nextValue(index, value) as LayoutDirection;
      index += 1;
    } else if (value === '--spacing') {
      options.spacing = nextValue(index, value) as LayoutSpacing;
      index += 1;
    } else if (value === '--di-policy') {
      options.diPolicy = nextValue(index, value) as DiPolicy;
      index += 1;
    } else if (value === '--pins') {
      const raw = nextValue(index, value);
      const pins = raw.split(',').map((id) => id.trim());
      if (!pins.length || pins.some((id) => !id)) {
        throw new Error('The --pins option must be a comma-separated list of non-empty element IDs.');
      }
      options.pins = pins;
      index += 1;
    } else if (value.startsWith('-')) {
      throw new Error(`Unknown option: ${value}`);
    } else if (!options.input) {
      options.input = value;
    } else {
      throw new Error(`Unexpected argument: ${value}`);
    }
  }
  if (options.check) {
    if (!options.input) throw new Error('An input file is required for --check.');
    if (options.output || options.direction || options.spacing || options.diPolicy || options.pins) {
      throw new Error('--check cannot be combined with layout options or --output.');
    }
  } else if (!options.input || !options.output) {
    throw new Error('An input file and --output are required.');
  }
  return options;
}

function writeJson(report: CliReport): void {
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

function diagnosticLines(diagnostics: Diagnostic[]): string {
  return diagnostics.map((item) => `\n${item.code}: ${item.message}`).join('');
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  let failureCode = 'INVALID_ARGUMENTS';
  try {
    const options = parseArguments(args);
    failureCode = 'INPUT_READ_FAILED';
    const bytes = await readFile(options.input!);
    let xml: string;
    try {
      xml = utf8Decoder.decode(bytes);
    } catch {
      const message = 'Input file is not valid UTF-8.';
      if (options.check) {
        const report: CliReport = {
          status: 'invalid-input',
          diagnostics: [{ severity: 'error', code: 'INVALID_BPMN', message }],
        };
        process.exitCode = checkExitCode['invalid-input'];
        if (json) writeJson(report);
        else process.stderr.write(`bpmn-di-gen: ${basename(options.input!)}: invalid BPMN input${diagnosticLines(report.diagnostics)}\n`);
        return;
      }
      failureCode = 'LAYOUT_FAILED';
      throw new BpmnLayoutError(message, [{ severity: 'error', code: 'INVALID_BPMN', message }]);
    }
    if (options.check) {
      failureCode = 'DI_CHECK_FAILED';
      const report = await checkDi(xml);
      process.exitCode = checkExitCode[report.status];
      if (json) writeJson(report);
      else {
        const summary = {
          valid: 'usable DI', 'needs-layout': 'DI needs layout', 'invalid-input': 'invalid BPMN input',
        }[report.status];
        process.stderr.write(`bpmn-di-gen: ${basename(options.input!)}: ${summary}${diagnosticLines(report.diagnostics)}\n`);
      }
      return;
    }
    failureCode = 'LAYOUT_FAILED';
    const result = await layoutBpmn(xml, {
      direction: options.direction,
      spacing: options.spacing,
      diPolicy: options.diPolicy,
      pins: options.pins,
    });
    failureCode = 'OUTPUT_WRITE_FAILED';
    await writeFile(options.output!, result.xml, 'utf8');
    if (json) writeJson({ status: 'written', diagnostics: result.diagnostics, metrics: result.metrics });
    else {
      process.stderr.write(
        `${basename(options.output!)}: ${result.metrics.shapeCount} shapes, ${result.metrics.edgeCount} edges, `
        + `${result.diagnostics.length} diagnostics\n`,
      );
    }
  } catch (error) {
    const message = (error as Error).message;
    const details = error instanceof BpmnLayoutError ? error.diagnostics : [];
    if (json) writeJson({ status: 'error', diagnostics: [{ severity: 'error', code: failureCode, message }, ...details] });
    else process.stderr.write(`bpmn-di-gen: ${message}${diagnosticLines(details)}\n`);
    process.exitCode = args.includes('--check') ? 3 : 1;
  }
}

await main();
