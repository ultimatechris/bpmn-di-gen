import { spawnSync } from 'node:child_process';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { layoutBpmn } from '../dist/index.js';

const cases = { small: 12, medium: 72, large: 500 };
const nestingDepth = 256;

function definitions(content) {
  return `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" targetNamespace="urn:bpmn-di-gen:benchmark">
    <bpmn:process id="Benchmark">${content}</bpmn:process></bpmn:definitions>`;
}

function model(taskCount) {
  const taskIds = Array.from({ length: taskCount }, (_, index) => `Task_${index + 1}`);
  const laneIds = ['Intake', 'Review', 'Dispatch'];
  const lanes = laneIds.map((id, index) => {
    const members = taskIds.filter((_, taskIndex) => Math.floor(taskIndex / 4) % laneIds.length === index);
    return `<bpmn:lane id="${id}" name="${id}">${members.map((taskId) =>
      `<bpmn:flowNodeRef>${taskId}</bpmn:flowNodeRef>`).join('')}</bpmn:lane>`;
  });
  const tasks = taskIds.map((id, index) => `<bpmn:task id="${id}" name="Step ${index + 1}" />`);
  const flows = taskIds.slice(1).map((id, index) =>
    `<bpmn:sequenceFlow id="Flow_${index + 1}" sourceRef="${taskIds[index]}" targetRef="${id}" />`);
  return definitions(`<bpmn:laneSet id="Lanes">${lanes.join('')}</bpmn:laneSet>${tasks.join('')}${flows.join('')}`);
}

function nestedModel(kind) {
  if (kind === 'subprocesses') {
    let task = '<bpmn:task id="Leaf" />';
    for (let level = nestingDepth; level > 0; level -= 1) {
      task = `<bpmn:subProcess id="Sub_${level}">${task}</bpmn:subProcess>`;
    }
    return definitions(task);
  }
  let lane = `<bpmn:lane id="Lane_${nestingDepth}"><bpmn:flowNodeRef>Leaf</bpmn:flowNodeRef></bpmn:lane>`;
  for (let level = nestingDepth - 1; level > 0; level -= 1) {
    lane = `<bpmn:lane id="Lane_${level}"><bpmn:childLaneSet id="Set_${level}">${lane}</bpmn:childLaneSet></bpmn:lane>`;
  }
  return definitions(`<bpmn:laneSet id="Lanes">${lane}</bpmn:laneSet><bpmn:task id="Leaf" />`);
}

async function sample(xml, direction) {
  const started = performance.now();
  const { metrics } = await layoutBpmn(xml, { direction });
  console.log(JSON.stringify({ ms: performance.now() - started, maxRssKiB: process.resourceUsage().maxRSS,
    bytes: Buffer.byteLength(xml), ...metrics }));
}

function report(name, direction) {
  const samples = Array.from({ length: 3 }, () => {
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name, direction], { encoding: 'utf8' });
    if (run.status !== 0) throw new Error(run.stderr || String(run.error ?? run.signal));
    return JSON.parse(run.stdout);
  }).sort((a, b) => a.ms - b.ms);
  const median = samples[1];
  const peakMiB = Math.max(...samples.map((entry) => entry.maxRssKiB)) / 1024;
  console.log(`${name} ${direction}: ${median.shapeCount} shapes, ${median.edgeCount} edges, `
    + `${median.bytes} bytes, ${Math.round(median.ms)} ms median, ${Math.round(peakMiB)} MiB peak RSS`);
}

const [workerCase, direction = 'left-to-right'] = process.argv.slice(2);
if (Object.hasOwn(cases, workerCase)) await sample(model(cases[workerCase]), direction);
else if (workerCase === 'subprocesses' || workerCase === 'lanes') await sample(nestedModel(workerCase), direction);
else if (workerCase) throw new Error(`Unknown benchmark case ${workerCase}`);
else {
  console.log(`${process.version} ${process.platform}/${process.arch} ${cpus()[0]?.model ?? ''}`);
  for (const name of Object.keys(cases)) {
    for (const direction of ['left-to-right', 'top-to-bottom']) report(name, direction);
  }
  for (const name of ['subprocesses', 'lanes']) report(name, 'left-to-right');
}
