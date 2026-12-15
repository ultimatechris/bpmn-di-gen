import 'bpmn-js/dist/assets/diagram-js.css';
import 'bpmn-js/dist/assets/bpmn-js.css';
import './styles.css';

import NavigatedViewer from 'bpmn-js/lib/NavigatedViewer';
import {
  BpmnLayoutError,
  layoutBpmn,
  type Diagnostic,
  type DiPolicy,
  type LayoutDirection,
  type LayoutMetrics,
  type LayoutSpacing,
} from '../../src/index.js';
import { checkDi } from '../../src/check-di.js';
import { EXAMPLES } from './examples.js';

interface CanvasApi {
  zoom(level?: number | 'fit-viewport', center?: string): number;
  addMarker(id: string, marker: string): void;
  removeMarker(id: string, marker: string): void;
  scrollToElement?(element: unknown): void;
}

interface ElementRegistryApi {
  get(id: string): { id: string; type?: string; businessObject?: { id?: string; $type?: string } } | undefined;
  getAll(): Array<{ id: string }>;
}

interface EventBusApi {
  on(event: string, callback: (event: { element?: { id?: string; type?: string; businessObject?: { id?: string; $type?: string } } }) => void): void;
}

type ViewMode = 'after' | 'before';
type TabName = 'input' | 'output' | 'diagnostics';

interface AppState {
  filename: string;
  inputXml: string;
  outputXml: string;
  direction: LayoutDirection;
  spacing: LayoutSpacing;
  diPolicy: DiPolicy;
  pins: string[];
  viewMode: ViewMode;
  activeTab: TabName;
  checkStatus: 'valid' | 'needs-layout' | 'invalid-input' | 'idle';
  checkDiagnostics: Diagnostic[];
  layoutDiagnostics: Diagnostic[];
  layoutError: string | null;
  metrics: LayoutMetrics | null;
  durationMs: number | null;
  selectedElementId: string | null;
  selectedElementType: string | null;
  focusedElementId: string | null;
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

const els = {
  appVersion: byId<HTMLSpanElement>('app-version'),
  exampleSelect: byId<HTMLSelectElement>('example-select'),
  fileInput: byId<HTMLInputElement>('file-input'),
  uploadBtn: byId<HTMLButtonElement>('upload-btn'),
  pinsInput: byId<HTMLInputElement>('pins-input'),
  pinsClear: byId<HTMLButtonElement>('pins-clear'),
  viewAfter: byId<HTMLButtonElement>('view-after'),
  viewBefore: byId<HTMLButtonElement>('view-before'),
  checkBadge: byId<HTMLSpanElement>('check-badge'),
  zoomOut: byId<HTMLButtonElement>('zoom-out'),
  zoomFit: byId<HTMLButtonElement>('zoom-fit'),
  zoomIn: byId<HTMLButtonElement>('zoom-in'),
  downloadSvg: byId<HTMLButtonElement>('download-svg'),
  downloadBpmn: byId<HTMLButtonElement>('download-bpmn'),
  canvasContainer: byId<HTMLDivElement>('diagram-canvas'),
  canvasDropzone: byId<HTMLDivElement>('canvas-dropzone'),
  dropzoneUploadBtn: byId<HTMLButtonElement>('dropzone-upload-btn'),
  dropzoneExampleBtn: byId<HTMLButtonElement>('dropzone-example-btn'),
  canvasEmpty: byId<HTMLDivElement>('canvas-empty'),
  canvasEmptyTitle: byId<HTMLParagraphElement>('canvas-empty-title'),
  canvasEmptyBody: byId<HTMLParagraphElement>('canvas-empty-body'),
  canvasEmptyActions: byId<HTMLDivElement>('canvas-empty-actions'),
  canvasEmptyAction: byId<HTMLButtonElement>('canvas-empty-action'),
  clearInput: byId<HTMLButtonElement>('clear-input'),
  selectionChip: byId<HTMLDivElement>('selection-chip'),
  selectionType: byId<HTMLSpanElement>('selection-type'),
  selectionId: byId<HTMLElement>('selection-id'),
  selectionPinBtn: byId<HTMLButtonElement>('selection-pin-btn'),
  selectionClose: byId<HTMLButtonElement>('selection-close'),
  mShapes: byId<HTMLElement>('m-shapes'),
  mEdges: byId<HTMLElement>('m-edges'),
  mLanes: byId<HTMLElement>('m-lanes'),
  mPools: byId<HTMLElement>('m-pools'),
  mSize: byId<HTMLElement>('m-size'),
  mBack: byId<HTMLElement>('m-back'),
  mTime: byId<HTMLElement>('m-time'),
  tabInput: byId<HTMLButtonElement>('tab-input'),
  tabOutput: byId<HTMLButtonElement>('tab-output'),
  tabDiagnostics: byId<HTMLButtonElement>('tab-diagnostics'),
  diagCount: byId<HTMLSpanElement>('diag-count'),
  copyXml: byId<HTMLButtonElement>('copy-xml'),
  paneInput: byId<HTMLDivElement>('pane-input'),
  paneOutput: byId<HTMLDivElement>('pane-output'),
  paneDiagnostics: byId<HTMLDivElement>('pane-diagnostics'),
  inputFilename: byId<HTMLSpanElement>('input-filename'),
  inputSize: byId<HTMLSpanElement>('input-size'),
  outputFilename: byId<HTMLSpanElement>('output-filename'),
  outputSize: byId<HTMLSpanElement>('output-size'),
  xmlInput: byId<HTMLTextAreaElement>('xml-input'),
  xmlOutput: byId<HTMLTextAreaElement>('xml-output'),
  diagnosticsList: byId<HTMLDivElement>('diagnostics-list'),
  cliCommand: byId<HTMLElement>('cli-command'),
  copyCli: byId<HTMLButtonElement>('copy-cli'),
  dropOverlay: byId<HTMLDivElement>('drop-overlay'),
};

const state: AppState = {
  filename: '',
  inputXml: '',
  outputXml: '',
  direction: 'left-to-right',
  spacing: 'normal',
  diPolicy: 'replace',
  pins: [],
  viewMode: 'after',
  activeTab: 'input',
  checkStatus: 'idle',
  checkDiagnostics: [],
  layoutDiagnostics: [],
  layoutError: null,
  metrics: null,
  durationMs: null,
  selectedElementId: null,
  selectedElementType: null,
  focusedElementId: null,
};

const viewer = new NavigatedViewer({ container: els.canvasContainer });
const canvas = viewer.get('canvas') as CanvasApi;
const elementRegistry = viewer.get('elementRegistry') as ElementRegistryApi;
const eventBus = viewer.get('eventBus') as EventBusApi;

let runCounter = 0;
let renderCounter = 0;
let debounceHandle: number | undefined;
let lastRenderedXml = '';

function formatBytes(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function outputNameFor(filename: string): string {
  const stripped = filename.replace(/\.(bpmn|xml)$/i, '');
  return `${stripped || 'diagram'}-layouted.bpmn`;
}

function svgNameFor(filename: string): string {
  const stripped = filename.replace(/\.(bpmn|xml)$/i, '');
  return `${stripped || 'diagram'}-${state.viewMode}.svg`;
}

function parsePins(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function hasDiDiagram(xml: string): boolean {
  return /<\s*(?:[A-Za-z_][\w.-]*:)?BPMNDiagram\b/.test(xml);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatBpmnType(rawType?: string): string {
  if (!rawType) return 'Element';
  return rawType.replace(/^bpmn:/, '');
}

function buildCliCommand(): string {
  const inputArg = state.filename || 'input.bpmn';
  const outputArg = outputNameFor(inputArg);
  const parts = ['npx bpmn-di-gen', inputArg, '--output', outputArg];
  if (state.direction !== 'left-to-right') parts.push('--direction', state.direction);
  if (state.spacing !== 'normal') parts.push('--spacing', state.spacing);
  if (state.diPolicy !== 'replace') parts.push('--di-policy', state.diPolicy);
  if (state.pins.length) parts.push('--pins', state.pins.join(','));
  return parts.join(' ');
}

function updateCliBar(): void {
  els.cliCommand.textContent = buildCliCommand();
}

function syncOptionButtons(): void {
  const groups: Array<[string, string]> = [
    ['direction', state.direction],
    ['spacing', state.spacing],
    ['diPolicy', state.diPolicy],
  ];
  for (const [option, currentValue] of groups) {
    const container = document.querySelector<HTMLElement>(`.segmented[data-option="${option}"]`);
    if (!container) continue;
    for (const button of container.querySelectorAll<HTMLButtonElement>('button[data-value]')) {
      button.setAttribute('aria-checked', String(button.dataset.value === currentValue));
    }
  }
  els.pinsClear.hidden = state.pins.length === 0 && els.pinsInput.value.trim() === '';
}

function syncViewTabs(): void {
  els.viewAfter.setAttribute('aria-selected', String(state.viewMode === 'after'));
  els.viewBefore.setAttribute('aria-selected', String(state.viewMode === 'before'));
}

function syncInspectorTabs(): void {
  const mapping: Array<[TabName, HTMLButtonElement, HTMLDivElement]> = [
    ['input', els.tabInput, els.paneInput],
    ['output', els.tabOutput, els.paneOutput],
    ['diagnostics', els.tabDiagnostics, els.paneDiagnostics],
  ];
  for (const [name, tab, pane] of mapping) {
    const active = state.activeTab === name;
    tab.setAttribute('aria-selected', String(active));
    pane.hidden = !active;
  }
  els.copyXml.disabled = state.activeTab === 'output' ? !state.outputXml : !state.inputXml;
  els.copyXml.textContent = state.activeTab === 'input' ? 'Copy input' : 'Copy output';
}

function updateSelectionChip(): void {
  if (!state.selectedElementId) {
    els.selectionChip.hidden = true;
    return;
  }
  const pinned = state.pins.includes(state.selectedElementId);
  els.selectionType.textContent = formatBpmnType(state.selectedElementType ?? undefined);
  els.selectionId.textContent = state.selectedElementId;
  els.selectionPinBtn.textContent = pinned ? 'Unpin' : 'Pin';
  els.selectionPinBtn.classList.toggle('pinned', pinned);
  els.selectionChip.hidden = false;
}

function applyCanvasMarkers(): void {
  const pinSet = new Set(state.pins);
  for (const item of elementRegistry.getAll()) {
    try {
      if (pinSet.has(item.id)) canvas.addMarker(item.id, 'is-pinned');
      else canvas.removeMarker(item.id, 'is-pinned');

      if (state.focusedElementId === item.id) canvas.addMarker(item.id, 'is-focused');
      else canvas.removeMarker(item.id, 'is-focused');
    } catch {
      // Root/implicit elements may not accept markers.
    }
  }
}

let emptyActionHandler: (() => void) | null = null;

function showCanvasMessage(
  title: string,
  body: string,
  action?: { label: string; onClick: () => void },
): void {
  els.canvasEmptyTitle.textContent = title;
  els.canvasEmptyBody.textContent = body;
  emptyActionHandler = action?.onClick ?? null;
  if (action) {
    els.canvasEmptyAction.textContent = action.label;
    els.canvasEmptyActions.hidden = false;
  } else {
    els.canvasEmptyActions.hidden = true;
  }
  els.canvasEmpty.hidden = false;
}

function hideCanvasMessage(): void {
  emptyActionHandler = null;
  els.canvasEmptyActions.hidden = true;
  els.canvasEmpty.hidden = true;
}

function setCanvasControlsEnabled(enabled: boolean): void {
  els.zoomOut.disabled = !enabled;
  els.zoomFit.disabled = !enabled;
  els.zoomIn.disabled = !enabled;
  els.downloadSvg.disabled = !enabled;
}

function fitCanvas(): void {
  const fitted = canvas.zoom('fit-viewport', 'auto');
  if (Number.isFinite(fitted) && fitted > 0) {
    canvas.zoom(Number((fitted * 0.92).toFixed(3)), 'auto');
  }
}

async function renderCurrentView(): Promise<void> {
  const token = ++renderCounter;
  const xml = state.viewMode === 'after' ? state.outputXml : state.inputXml;

  if (!state.inputXml.trim()) {
    lastRenderedXml = '';
    viewer.clear();
    hideCanvasMessage();
    els.canvasDropzone.hidden = false;
    setCanvasControlsEnabled(false);
    return;
  }

  els.canvasDropzone.hidden = true;

  if (state.viewMode === 'after' && state.layoutError) {
    lastRenderedXml = '';
    viewer.clear();
    showCanvasMessage(
      'Layout failed',
      state.layoutError,
      {
        label: 'View diagnostics',
        onClick: () => {
          state.activeTab = 'diagnostics';
          syncInspectorTabs();
        },
      },
    );
    setCanvasControlsEnabled(false);
    return;
  }

  if (state.viewMode === 'before' && !hasDiDiagram(xml)) {
    lastRenderedXml = '';
    viewer.clear();
    showCanvasMessage(
      'No BPMN DI in source',
      'This file has no <bpmndi:BPMNDiagram> block. Switch to After to view the generated layout.',
      {
        label: 'Show After',
        onClick: () => {
          state.viewMode = 'after';
          syncViewTabs();
          void renderCurrentView();
        },
      },
    );
    setCanvasControlsEnabled(false);
    return;
  }

  if (!xml) {
    setCanvasControlsEnabled(false);
    return;
  }

  if (xml === lastRenderedXml && els.canvasEmpty.hidden) {
    applyCanvasMarkers();
    setCanvasControlsEnabled(true);
    return;
  }

  try {
    await viewer.importXML(xml);
    if (token !== renderCounter) return;
    lastRenderedXml = xml;
    hideCanvasMessage();
    fitCanvas();
    applyCanvasMarkers();
    setCanvasControlsEnabled(true);
  } catch (error) {
    if (token !== renderCounter) return;
    lastRenderedXml = '';
    const message = error instanceof Error ? error.message : String(error);
    showCanvasMessage(
      state.viewMode === 'before' ? 'Original diagram could not be rendered' : 'Generated diagram could not be rendered',
      message,
    );
    setCanvasControlsEnabled(false);
  }
}

function updateMetricsAndStatus(): void {
  const statusLabels: Record<AppState['checkStatus'], string> = {
    idle: 'Ready',
    valid: 'Input: valid DI',
    'needs-layout': 'Input: needs layout',
    'invalid-input': 'Input: invalid',
  };

  if (state.layoutError) {
    els.checkBadge.dataset.status = 'error';
    els.checkBadge.textContent = 'Layout failed';
  } else {
    els.checkBadge.dataset.status = state.checkStatus;
    els.checkBadge.textContent = statusLabels[state.checkStatus];
  }

  const m = state.metrics;
  els.mShapes.textContent = m ? String(m.shapeCount) : '—';
  els.mEdges.textContent = m ? String(m.edgeCount) : '—';
  els.mLanes.textContent = m ? String(m.laneCount) : '—';
  els.mPools.textContent = m ? String(m.participantCount) : '—';
  els.mSize.textContent = m ? `${Math.round(m.width)} × ${Math.round(m.height)}` : '—';
  els.mBack.textContent = m ? String(m.backwardEdgeCount) : '—';
  els.mTime.textContent = state.durationMs !== null ? `${state.durationMs} ms` : '—';

  els.downloadBpmn.disabled = !state.outputXml || Boolean(state.layoutError);
  els.inputFilename.textContent = state.filename || 'No file loaded';
  els.inputSize.textContent = state.inputXml ? formatBytes(state.inputXml) : '';
  els.clearInput.hidden = !state.inputXml;
  els.outputFilename.textContent = state.outputXml ? outputNameFor(state.filename) : '—';
  els.outputSize.textContent = state.outputXml ? formatBytes(state.outputXml) : '';
  els.xmlOutput.value = state.outputXml;
}

function renderDiagnosticsSection(title: string, items: Diagnostic[], emptyText: string): string {
  const body = items.length
    ? items
        .map((item) => {
          const elButton = item.elementId
            ? `<button type="button" class="diag-el-btn" data-focus-id="${escapeHtml(item.elementId)}">${escapeHtml(item.elementId)}</button>`
            : '';
          return `
            <div class="diag-item ${item.severity}">
              <div class="diag-head">
                <span class="diag-sev ${item.severity}">${item.severity}</span>
                <span class="diag-code">${escapeHtml(item.code)}</span>
                ${elButton}
              </div>
              <p class="diag-msg">${escapeHtml(item.message)}</p>
            </div>
          `;
        })
        .join('')
    : `<div class="diag-empty">${escapeHtml(emptyText)}</div>`;

  return `<section><h3 class="diag-section-title">${escapeHtml(title)}</h3>${body}</section>`;
}

function updateDiagnosticsPanel(): void {
  const totalCount = state.layoutDiagnostics.length + state.checkDiagnostics.length;
  els.diagCount.textContent = String(totalCount);
  els.diagCount.hidden = totalCount === 0;
  els.diagCount.classList.toggle('is-error', Boolean(state.layoutError));

  if (!state.inputXml.trim()) {
    els.diagnosticsList.innerHTML =
      '<div class="diag-empty">Load a .bpmn file or paste XML to inspect layout and DI diagnostics.</div>';
    return;
  }

  const layoutTitle = state.layoutError ? 'Layout errors' : 'Layout diagnostics';
  const layoutEmpty = state.layoutError
    ? state.layoutError
    : 'No layout warnings or errors.';

  const checkEmpty =
    state.checkStatus === 'valid'
      ? 'Input XML already has valid Diagram Interchange.'
      : 'No input DI issues reported.';

  els.diagnosticsList.innerHTML = [
    renderDiagnosticsSection(layoutTitle, state.layoutDiagnostics, layoutEmpty),
    renderDiagnosticsSection('Input DI check (--check)', state.checkDiagnostics, checkEmpty),
  ].join('');
}

async function runPipeline(): Promise<void> {
  const token = ++runCounter;
  const xml = state.inputXml;

  updateCliBar();
  syncOptionButtons();

  if (!xml.trim()) {
    state.outputXml = '';
    state.checkStatus = 'idle';
    state.checkDiagnostics = [];
    state.layoutDiagnostics = [];
    state.layoutError = null;
    state.metrics = null;
    state.durationMs = null;
    updateMetricsAndStatus();
    updateDiagnosticsPanel();
    syncInspectorTabs();
    await renderCurrentView();
    return;
  }

  const startedAt = performance.now();
  const [checkOutcome, layoutOutcome] = await Promise.all([
    checkDi(xml).catch((error) => ({
      status: 'invalid-input' as const,
      diagnostics: [{
        severity: 'error' as const,
        code: 'DI_CHECK_FAILED',
        message: error instanceof Error ? error.message : String(error),
      }],
    })),
    layoutBpmn(xml, {
      direction: state.direction,
      spacing: state.spacing,
      diPolicy: state.diPolicy,
      pins: state.pins.length ? state.pins : undefined,
    })
      .then((result) => ({ ok: true as const, result }))
      .catch((error) => ({ ok: false as const, error })),
  ]);
  const elapsed = Math.max(1, Math.round(performance.now() - startedAt));

  if (token !== runCounter) return;

  state.checkStatus = checkOutcome.status;
  state.checkDiagnostics = checkOutcome.diagnostics;

  if (layoutOutcome.ok) {
    state.outputXml = layoutOutcome.result.xml;
    state.layoutDiagnostics = layoutOutcome.result.diagnostics;
    state.layoutError = null;
    state.metrics = layoutOutcome.result.metrics;
    state.durationMs = elapsed;
  } else {
    const err = layoutOutcome.error;
    state.outputXml = '';
    state.metrics = null;
    state.durationMs = null;
    if (err instanceof BpmnLayoutError) {
      state.layoutError = err.message;
      state.layoutDiagnostics = err.diagnostics.length
        ? err.diagnostics
        : [{ severity: 'error', code: 'LAYOUT_FAILED', message: err.message }];
    } else {
      const message = err instanceof Error ? err.message : String(err);
      state.layoutError = message;
      state.layoutDiagnostics = [{ severity: 'error', code: 'LAYOUT_FAILED', message }];
    }
  }

  updateMetricsAndStatus();
  updateDiagnosticsPanel();
  syncInspectorTabs();
  updateSelectionChip();
  await renderCurrentView();
}

function schedulePipeline(): void {
  window.clearTimeout(debounceHandle);
  debounceHandle = window.setTimeout(() => {
    void runPipeline();
  }, 220);
}

function triggerDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text: string, button: HTMLButtonElement): Promise<void> {
  if (!text) return;
  const original = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  window.setTimeout(() => {
    button.textContent = original;
  }, 1400);
}

function loadDocument(filename: string, xml: string, resetPins = true): void {
  state.filename = filename;
  state.inputXml = xml;
  state.viewMode = 'after';
  state.selectedElementId = null;
  state.selectedElementType = null;
  state.focusedElementId = null;
  if (resetPins) {
    state.pins = [];
    els.pinsInput.value = '';
  }
  els.xmlInput.value = xml;
  syncViewTabs();
  updateSelectionChip();
  void runPipeline();
}

function populateExamples(): void {
  els.exampleSelect.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Load example…';
  els.exampleSelect.appendChild(placeholder);

  for (const example of EXAMPLES) {
    const opt = document.createElement('option');
    opt.value = example.id;
    opt.textContent = example.label;
    els.exampleSelect.appendChild(opt);
  }
  els.exampleSelect.value = '';
}

function resetExampleSelect(): void {
  els.exampleSelect.value = '';
}

function loadExample(example = EXAMPLES[0]): void {
  els.exampleSelect.value = example.id;
  loadDocument(example.filename, example.xml, true);
}

function bindEvents(): void {
  els.exampleSelect.addEventListener('change', () => {
    const selected = EXAMPLES.find((ex) => ex.id === els.exampleSelect.value);
    if (!selected) return;
    loadExample(selected);
  });

  els.uploadBtn.addEventListener('click', () => els.fileInput.click());
  els.dropzoneUploadBtn.addEventListener('click', () => els.fileInput.click());
  els.dropzoneExampleBtn.addEventListener('click', () => loadExample(EXAMPLES[0]));

  els.canvasEmptyAction.addEventListener('click', () => {
    emptyActionHandler?.();
  });

  els.clearInput.addEventListener('click', () => {
    resetExampleSelect();
    loadDocument('', '', true);
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.selectedElementId) {
      state.selectedElementId = null;
      state.selectedElementType = null;
      state.focusedElementId = null;
      updateSelectionChip();
      applyCanvasMarkers();
    }
  });

  els.fileInput.addEventListener('change', async () => {
    const file = els.fileInput.files?.[0];
    if (!file) return;
    const xml = await file.text();
    resetExampleSelect();
    loadDocument(file.name, xml, true);
    els.fileInput.value = '';
  });

  // Segmented option radio groups
  for (const group of document.querySelectorAll<HTMLElement>('.segmented[data-option]')) {
    const option = group.dataset.option;
    group.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-value]');
      if (!button || !button.dataset.value) return;
      if (option === 'direction') state.direction = button.dataset.value as LayoutDirection;
      else if (option === 'spacing') state.spacing = button.dataset.value as LayoutSpacing;
      else if (option === 'diPolicy') state.diPolicy = button.dataset.value as DiPolicy;
      void runPipeline();
    });
  }

  // Pins input
  els.pinsInput.addEventListener('input', () => {
    state.pins = parsePins(els.pinsInput.value);
    els.pinsClear.hidden = els.pinsInput.value.trim() === '';
    updateSelectionChip();
    schedulePipeline();
  });

  els.pinsClear.addEventListener('click', () => {
    els.pinsInput.value = '';
    state.pins = [];
    els.pinsClear.hidden = true;
    updateSelectionChip();
    void runPipeline();
  });

  // View Before / After
  els.viewAfter.addEventListener('click', () => {
    if (state.viewMode === 'after') return;
    state.viewMode = 'after';
    syncViewTabs();
    void renderCurrentView();
  });

  els.viewBefore.addEventListener('click', () => {
    if (state.viewMode === 'before') return;
    state.viewMode = 'before';
    syncViewTabs();
    void renderCurrentView();
  });

  // Zoom controls
  els.zoomIn.addEventListener('click', () => {
    if (!lastRenderedXml) return;
    const current = canvas.zoom();
    canvas.zoom(Math.min(4, Number((current * 1.2).toFixed(2))));
  });

  els.zoomOut.addEventListener('click', () => {
    if (!lastRenderedXml) return;
    const current = canvas.zoom();
    canvas.zoom(Math.max(0.2, Number((current / 1.2).toFixed(2))));
  });

  els.zoomFit.addEventListener('click', () => {
    if (!lastRenderedXml) return;
    fitCanvas();
  });

  // Exports
  els.downloadBpmn.addEventListener('click', () => {
    if (!state.outputXml) return;
    triggerDownload(outputNameFor(state.filename), state.outputXml, 'application/xml;charset=utf-8');
  });

  els.downloadSvg.addEventListener('click', async () => {
    try {
      const { svg } = await viewer.saveSVG();
      triggerDownload(svgNameFor(state.filename), svg, 'image/svg+xml;charset=utf-8');
    } catch {
      // Ignore if canvas is empty.
    }
  });

  // Inspector tabs
  for (const tabButton of [els.tabInput, els.tabOutput, els.tabDiagnostics]) {
    tabButton.addEventListener('click', () => {
      state.activeTab = tabButton.dataset.tab as TabName;
      syncInspectorTabs();
    });
  }

  // XML editing
  els.xmlInput.addEventListener('input', () => {
    state.inputXml = els.xmlInput.value;
    if (!state.inputXml.trim()) {
      state.filename = '';
    } else if (!state.filename) {
      state.filename = 'untitled.bpmn';
    }
    resetExampleSelect();
    els.inputFilename.textContent = state.filename || 'No file loaded';
    els.inputSize.textContent = state.inputXml ? formatBytes(state.inputXml) : '';
    els.clearInput.hidden = !state.inputXml;
    schedulePipeline();
  });

  // Copy XML / CLI
  els.copyXml.addEventListener('click', () => {
    const text = state.activeTab === 'input' ? state.inputXml : state.outputXml;
    void copyText(text, els.copyXml);
  });

  els.copyCli.addEventListener('click', () => {
    void copyText(buildCliCommand(), els.copyCli);
  });

  // Canvas element click -> inspect & pin
  eventBus.on('element.click', ({ element }) => {
    if (!element?.id || element.type === 'bpmn:Process' || element.type === 'bpmn:Collaboration') {
      state.selectedElementId = null;
      state.selectedElementType = null;
      state.focusedElementId = null;
      updateSelectionChip();
      applyCanvasMarkers();
      return;
    }
    const bo = element.businessObject;
    state.selectedElementId = bo?.id ?? element.id;
    state.selectedElementType = bo?.$type ?? element.type ?? null;
    state.focusedElementId = state.selectedElementId;
    updateSelectionChip();
    applyCanvasMarkers();
  });

  els.selectionPinBtn.addEventListener('click', () => {
    const id = state.selectedElementId;
    if (!id) return;
    if (state.pins.includes(id)) {
      state.pins = state.pins.filter((item) => item !== id);
    } else {
      state.pins = [...state.pins, id];
    }
    els.pinsInput.value = state.pins.join(', ');
    updateSelectionChip();
    void runPipeline();
  });

  els.selectionClose.addEventListener('click', () => {
    state.selectedElementId = null;
    state.selectedElementType = null;
    state.focusedElementId = null;
    updateSelectionChip();
    applyCanvasMarkers();
  });

  // Clicking an element ID inside Diagnostics focuses it on the canvas
  els.diagnosticsList.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-focus-id]');
    const id = button?.dataset.focusId;
    if (!id) return;
    state.focusedElementId = id;
    const found = elementRegistry.get(id);
    if (found) {
      state.selectedElementId = id;
      state.selectedElementType = found.businessObject?.$type ?? found.type ?? null;
      updateSelectionChip();
      applyCanvasMarkers();
      canvas.scrollToElement?.(found);
    }
  });

  // Drag-and-drop .bpmn / .xml files anywhere on the window
  let dragDepth = 0;
  window.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepth += 1;
    els.dropOverlay.hidden = false;
  });

  window.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
  });

  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dropOverlay.hidden = true;
  });

  window.addEventListener('drop', async (event) => {
    event.preventDefault();
    dragDepth = 0;
    els.dropOverlay.hidden = true;
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const xml = await file.text();
    resetExampleSelect();
    loadDocument(file.name, xml, true);
  });
}

els.appVersion.textContent = `v${__APP_VERSION__}`;
populateExamples();
bindEvents();
syncOptionButtons();
syncViewTabs();
syncInspectorTabs();
els.xmlInput.value = state.inputXml;
void runPipeline();
