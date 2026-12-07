/// <mls fileReference="_102034_/l2/monitor/web/routes/messages.ts" enhancement="_blank" />
import { LitElement, html } from 'lit';
import { execBff } from '/_102029_/l2/bffClient.js';
import type { MonitorMessagesStatusResponse, MonitorS3SelftestResponse } from '/_102034_/l2/monitor/shared/contracts/messages.js';
import type { MonitorLogApp, MonitorLogPage, MonitorLogPageInput, MonitorLogStream } from '/_102034_/l2/monitor/shared/contracts/logs.js';
import {
  applyMessagesLogsOlderPage,
  applyMessagesLogsPage,
  beginMessagesLogsLoadMore,
  beginMessagesLogsQuery,
  connectMessagesLogs,
  createMessagesLogsState,
  disconnectMessagesLogs,
  failMessagesLogsLoadMore,
  failMessagesLogsQuery,
  isCurrentMessagesLogs,
  markMessagesLogsSourceChanged,
  messagesLogsCanCopy,
  messagesLogsCanLoadMore,
  messagesLogsBody,
  messagesLogsCopyText,
  messagesLogsStartAtContext,
  startAtIsoToLocal,
  startAtLocalToIso,
  type MessagesLogsState,
} from '/_102034_/l2/monitor/web/routes/messagesLogsState.js';
import {
  beginS3Selftest,
  createS3SelftestState,
  failS3Selftest,
  finishS3Selftest,
  s3SelftestButtonDisabled,
  s3SelftestOutcome,
  s3StepIsSkipped,
  type S3SelftestState,
} from '/_102034_/l2/monitor/web/routes/s3SelftestState.js';
import { messagesPageCopyLabels, messagesPageText } from '/_102034_/l2/monitor/web/routes/messagesText.js';

const MESSAGE_LOG_SOURCES: ReadonlyArray<{
  app: MonitorLogApp;
  stream: MonitorLogStream;
  label: 'apiStandardOutput' | 'apiErrorOutput' | 'workerStandardOutput' | 'workerErrorOutput';
}> = [
  { app: 'msg', stream: 'out', label: 'apiStandardOutput' },
  { app: 'msg', stream: 'error', label: 'apiErrorOutput' },
  { app: 'msg-worker', stream: 'out', label: 'workerStandardOutput' },
  { app: 'msg-worker', stream: 'error', label: 'workerErrorOutput' },
];

function formatUptime(uptimeMs: number | null): string {
  if (uptimeMs == null || uptimeMs < 0) return '—';
  const seconds = Math.floor(uptimeMs / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export class MonitorWebDesktopMessagesPage extends LitElement {
  static properties = {
    status: { state: true },
    busy: { state: true },
    payload: { state: true },
    logs: { state: true },
    draftStartAt: { state: true },
    draftText: { state: true },
    startAtError: { state: true },
    copyNotice: { state: true },
    s3: { state: true },
  };

  status = 'Loading collab-messages...';
  busy = false;
  payload: MonitorMessagesStatusResponse | null = null;
  logs: MessagesLogsState = createMessagesLogsState();
  /** Same instant as `logs.query.startAt`, fixed when this screen is created. */
  draftStartAt = startAtIsoToLocal(this.logs.query.startAt);
  draftText = '';
  startAtError = '';
  copyNotice = '';
  /** The "Testar S3" result. Only on screen: the next click or a reload replaces it. */
  s3: S3SelftestState = createS3SelftestState();
  private static sourceSeq = 0;
  private readonly sourceGroup = `monitor-messages-log-source-${++MonitorWebDesktopMessagesPage.sourceSeq}`;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.logs = connectMessagesLogs(this.logs);
    void this.reload();
  }

  disconnectedCallback() {
    this.logs = disconnectMessagesLogs(this.logs);
    super.disconnectedCallback();
  }

  private async reload() {
    this.logs = beginMessagesLogsQuery(this.logs, this.logs.query);
    const generation = this.logs.generation;
    await Promise.all([this.loadStatus(), this.fetchLogs(generation, null)]);
  }

  private async loadStatus() {
    this.busy = true;
    const res = await execBff<MonitorMessagesStatusResponse>('monitor.messages.status', {}, { mode: 'silent' });
    this.busy = false;
    if (!res.ok || !res.data) {
      this.status = res.error?.message ?? 'Could not load collab-messages status.';
      this.payload = null;
      return;
    }
    this.payload = res.data;
    this.status = res.data.local
      ? `local instance at ${res.data.target}`
      : `this VM proxies /msg to ${res.data.target}`;
  }

  /** Only by this click: never at load, never on a timer. The cm takes up to about 50 s. */
  private async runS3Selftest() {
    const started = beginS3Selftest(this.s3);
    if (started === this.s3) return;
    this.s3 = started;
    const res = await execBff<MonitorS3SelftestResponse>('monitor.messages.s3Selftest', {}, { mode: 'silent' });
    this.s3 = res.ok && res.data
      ? finishS3Selftest(res.data)
      : failS3Selftest(res.error?.message ?? 'S3 selftest failed.');
  }

  private renderS3Selftest() {
    if (!this.payload?.canS3Selftest) return null;
    const text = messagesPageText();
    const state = this.s3;
    const disabled = s3SelftestButtonDisabled(state);
    const result = state.phase === 'done' ? state.result : null;
    const outcome = result ? s3SelftestOutcome(result) : null;
    return html`
      <article class="min-w-0 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm shadow-sm" data-s3-selftest>
        <div class="flex flex-wrap items-center gap-3">
          <h2 class="text-base font-semibold text-slate-900">${text.s3Title}</h2>
          <button
            type="button"
            class="rounded-lg bg-slate-900 px-3 py-1 text-sm font-medium text-white disabled:opacity-50"
            ?disabled=${disabled}
            @click=${() => { void this.runS3Selftest(); }}
          >${disabled ? text.s3Running : text.s3Button}</button>
          ${outcome === 'ok' ? html`<span class="font-medium text-emerald-800">${text.s3Ok}</span>` : null}
          ${outcome === 'failed' ? html`<span class="font-medium text-rose-800">${text.s3Failed}</span>` : null}
          ${outcome === 'notApplicable' ? html`<span class="text-slate-600">${text.s3NotApplicable}</span>` : null}
          ${state.phase === 'error' ? html`<span class="font-medium text-rose-800">${state.message}</span>` : null}
        </div>
        ${result && outcome !== 'notApplicable'
          ? html`
              <p class="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 leading-6">
                <span><span class="text-slate-500">${text.s3Bucket}</span> <span class="font-mono text-slate-900">${result.bucket ?? '—'}</span></span>
                <span><span class="text-slate-500">${text.s3Region}</span> <span class="font-mono text-slate-900">${result.region ?? '—'}</span></span>
                <span><span class="text-slate-500">${text.s3Origin}</span> <span class="font-mono text-slate-900">${result.origin ?? '—'}</span></span>
              </p>
              <ul class="mt-1 leading-6" aria-label=${text.s3Steps}>
                ${result.steps.map((step) => html`
                  <li class="${step.ok ? 'text-emerald-800' : s3StepIsSkipped(step) ? 'text-slate-500' : 'text-rose-800'}">
                    <span class="font-mono">${step.step}</span>
                    <span>${step.ok ? 'ok' : s3StepIsSkipped(step) ? text.s3StepSkipped : 'fail'}</span>
                    <span class="font-mono text-xs">${step.ms} ms${step.status !== undefined ? ` · HTTP ${step.status}` : ''}</span>
                    ${!step.ok && !s3StepIsSkipped(step) && step.reason ? html`<span>— ${step.reason}</span>` : null}
                  </li>
                `)}
              </ul>
            `
          : null}
      </article>
    `;
  }

  private selectLogs(app: MonitorLogApp, stream: MonitorLogStream) {
    if (app === this.logs.query.app && stream === this.logs.query.stream) return;
    this.copyNotice = '';
    this.logs = beginMessagesLogsQuery(this.logs, { ...this.logs.query, app, stream });
    void this.fetchLogs(this.logs.generation, null);
  }

  private applyFilters() {
    const parsed = startAtLocalToIso(this.draftStartAt);
    if (!parsed.ok) {
      this.startAtError = messagesPageText().invalidStartAt;
      return;
    }
    this.startAtError = '';
    this.copyNotice = '';
    this.logs = beginMessagesLogsQuery(this.logs, {
      ...this.logs.query,
      startAt: parsed.iso,
      text: this.draftText.trim(),
    });
    void this.fetchLogs(this.logs.generation, null);
  }

  private clearFilters() {
    this.draftStartAt = '';
    this.draftText = '';
    this.startAtError = '';
    this.copyNotice = '';
    this.logs = beginMessagesLogsQuery(this.logs, { ...this.logs.query, startAt: '', text: '' });
    void this.fetchLogs(this.logs.generation, null);
  }

  private onFilterKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    this.applyFilters();
  }

  private async loadOlder() {
    const started = beginMessagesLogsLoadMore(this.logs);
    if (started === this.logs || !started.pendingCursor) return;
    const cursor = started.pendingCursor;
    const generation = started.generation;
    this.logs = started;
    const before = this.logScroll();
    await this.fetchLogs(generation, cursor);
    await this.updateComplete;
    this.restoreLogScroll(before);
  }

  private logScroll(): { height: number; top: number } | null {
    const node = this.querySelector('[data-messages-log]');
    if (!(node instanceof HTMLPreElement)) return null;
    return { height: node.scrollHeight, top: node.scrollTop };
  }

  private restoreLogScroll(before: { height: number; top: number } | null) {
    if (!before) return;
    const node = this.querySelector('[data-messages-log]');
    if (!(node instanceof HTMLPreElement)) return;
    node.scrollTop = before.top + (node.scrollHeight - before.height);
  }

  private async copyLogs() {
    const labels = messagesPageText();
    const text = messagesLogsCopyText(this.logs, messagesPageCopyLabels(labels));
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this.copyNotice = labels.copied;
    } catch {
      this.copyNotice = labels.copyFailed;
    }
  }

  private async fetchLogs(generation: number, cursor: string | null) {
    const query = this.logs.query;
    const params: MonitorLogPageInput = { app: query.app, stream: query.stream };
    if (query.startAt) params.startAt = query.startAt;
    if (query.text) params.text = query.text;
    if (cursor) params.cursor = cursor;
    const res = await execBff<MonitorLogPage>('monitor.logs.page', params, { mode: 'silent' });
    if (!isCurrentMessagesLogs(this.logs, generation)) return;
    if (!res.ok || !res.data) {
      const message = res.error?.message ?? 'Could not load logs.';
      if (res.error?.code === 'LOG_SOURCE_CHANGED') {
        this.logs = markMessagesLogsSourceChanged(this.logs, generation);
        return;
      }
      this.logs = cursor
        ? failMessagesLogsLoadMore(this.logs, generation, message)
        : failMessagesLogsQuery(this.logs, generation, message);
      return;
    }
    this.logs = cursor
      ? applyMessagesLogsOlderPage(this.logs, generation, cursor, res.data)
      : applyMessagesLogsPage(this.logs, generation, res.data);
  }

  private storageError(payload: MonitorMessagesStatusResponse): string | undefined {
    return payload.health.storage?.error
      ?? payload.ready.error
      ?? payload.health.error;
  }

  render() {
    const payload = this.payload;
    const storage = payload?.health.storage;
    const healthOk = storage?.ok === true && payload?.health.reachable === true;
    const errorCode = payload ? this.storageError(payload) : undefined;
    const statusFailed = !this.busy && payload == null && this.status !== 'Loading collab-messages...';
    const healthWord = payload == null ? (statusFailed ? 'error' : '—') : (healthOk ? 'ok' : 'error');
    const failureText = errorCode ?? (statusFailed ? this.status : undefined);
    const text = messagesPageText();
    const zone = messagesLogsStartAtContext(this.logs.query.startAt || new Date().toISOString());
    return html`
      <section class="min-w-0 space-y-4">
        <header class="flex items-center justify-between gap-4">
          <div>
            <h1 class="text-lg font-semibold text-slate-900">Collab Messages</h1>
            <p class="mt-1 text-sm text-slate-500">${this.status}</p>
          </div>
          <button
            class="rounded-full bg-slate-100 px-4 py-2 text-sm hover:bg-slate-200 disabled:opacity-50"
            ?disabled=${this.busy}
            @click=${() => { void this.reload(); }}
          >Refresh</button>
        </header>

        ${payload && !payload.local
          ? html`
              <article class="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
                This VM does not host collab-messages. <code class="font-mono">${payload.target}</code> is the
                upstream; health and ready below are remote. pm2 and logs live on the host VM.
              </article>
            `
          : null}

        <article class="min-w-0 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm shadow-sm">
          <p class="flex flex-wrap items-baseline gap-x-4 gap-y-1 leading-6">
            <span><span class="text-slate-500">Health</span> <span class="${healthWord === 'ok' ? 'font-medium text-emerald-800' : healthWord === 'error' ? 'font-medium text-rose-800' : 'text-slate-900'}">${healthWord}</span></span>
            <span><span class="text-slate-500">HTTP</span> <span class="font-mono text-slate-900">${payload?.health.statusCode ?? '—'}</span></span>
            <span><span class="text-slate-500">ready</span> <span class="font-mono text-slate-900">${payload?.ready.status ?? '—'} (${payload?.ready.statusCode ?? '—'})</span></span>
            ${healthWord === 'error'
              ? html`<span class="rounded-full bg-rose-600 px-2 py-0.5 text-xs font-semibold text-white">${failureText ?? 'error'}</span>`
              : null}
            ${payload?.health.url
              ? html`<span class="font-mono text-xs text-slate-500">${payload.health.url}</span>`
              : null}
          </p>
          <p class="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 leading-6">
            <span><span class="text-slate-500">accountId</span> <span class="font-mono text-slate-900">${storage?.accountId ?? '—'}</span></span>
            <span><span class="text-slate-500">region</span> <span class="font-mono text-slate-900">${storage?.dynamoRegion ?? '—'}</span></span>
            <span><span class="text-slate-500">bucket</span> <span class="font-mono text-slate-900">${storage?.bucket ?? '—'}</span></span>
            <span><span class="text-slate-500">instanceId</span> <span class="font-mono text-slate-900">${storage?.instanceId ?? '—'}</span></span>
          </p>
        </article>

        ${this.renderS3Selftest()}

        ${payload?.local
          ? html`
              <article class="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <div class="px-4 py-2">
                  <h2 class="text-base font-semibold text-slate-900">pm2</h2>
                  ${payload.pm2Error
                    ? html`<p class="mt-1 text-sm text-rose-700">${payload.pm2Error}</p>`
                    : null}
                </div>
                <div class="min-w-0 overflow-x-auto">
                <table class="min-w-full whitespace-nowrap text-left text-sm">
                  <thead class="bg-slate-50 text-slate-600">
                    <tr>
                      <th class="px-4 py-2 font-medium">Process</th>
                      <th class="px-4 py-2 font-medium">Instances</th>
                      <th class="px-4 py-2 font-medium">Status</th>
                      <th class="px-4 py-2 font-medium">Uptime</th>
                      <th class="px-4 py-2 font-medium">Restarts</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${payload.pm2.map((proc) => html`
                      <tr class="border-t border-slate-100">
                        <td class="px-4 py-2 font-medium text-slate-900">${proc.name}</td>
                        <td class="px-4 py-2 text-slate-600">${proc.instances}</td>
                        <td class="px-4 py-2">${proc.status}</td>
                        <td class="px-4 py-2 text-slate-600">${formatUptime(proc.uptimeMs)}</td>
                        <td class="px-4 py-2 text-slate-600">${proc.restarts}</td>
                      </tr>
                    `)}
                    ${payload.pm2.length === 0
                      ? html`<tr><td class="px-4 py-2 text-sm text-slate-500" colspan="5">No msg / msg-worker process reported.</td></tr>`
                      : null}
                  </tbody>
                </table>
                </div>
              </article>

              <article class="min-w-0 max-w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                <div class="mb-3">
                  <h2 class="text-lg font-semibold text-slate-900">pm2 logs</h2>
                  <p class="mt-1 text-xs text-slate-500">
                    ${this.logs.file || (this.logs.phase === 'loading' ? 'Loading log source...' : 'No log file')}
                    ${this.logs.entries.length > 0 ? ` · Showing ${this.logs.entries.length}` : ''}
                    ${this.logs.limited ? ' · Read limit reached' : ''}
                  </p>
                </div>
                <div class="flex min-w-0 flex-wrap items-end gap-4 text-sm">
                  <label class="flex min-w-0 flex-col gap-1 text-slate-700">
                    ${text.startAt}
                    <input
                      class="w-full min-w-[12rem] rounded-xl border border-slate-200 px-3 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400"
                      type="datetime-local"
                      step="1"
                      .value=${this.draftStartAt}
                      @input=${(event: Event) => { this.draftStartAt = (event.currentTarget as HTMLInputElement).value; }}
                      @keydown=${(event: KeyboardEvent) => { this.onFilterKeydown(event); }}
                    />
                  </label>
                  <label class="flex min-w-0 flex-col gap-1 text-slate-700">
                    Message contains
                    <input
                      class="w-full min-w-[12rem] rounded-xl border border-slate-200 px-3 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400"
                      type="text"
                      placeholder="[config_error]"
                      .value=${this.draftText}
                      @input=${(event: Event) => { this.draftText = (event.currentTarget as HTMLInputElement).value; }}
                      @keydown=${(event: KeyboardEvent) => { this.onFilterKeydown(event); }}
                    />
                  </label>
                  <button
                    class="rounded-full bg-slate-100 px-4 py-2 text-sm hover:bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400"
                    @click=${() => { this.applyFilters(); }}
                  >Apply filters</button>
                  <button
                    class="rounded-full bg-slate-100 px-4 py-2 text-sm hover:bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400"
                    @click=${() => { this.clearFilters(); }}
                  >Clear filters</button>
                </div>
                <p class="mt-2 min-h-[1.25rem] text-xs text-slate-500">
                  ${text.startAtHelp}: ${zone}
                  ${this.startAtError
                    ? html`<span class="mt-1 block text-rose-700">${this.startAtError}</span>`
                    : null}
                </p>
                <fieldset class="mt-3 min-w-0 max-w-full border-0 p-0">
                  <legend class="sr-only">${text.logSource}</legend>
                  <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-800" role="presentation">
                    ${MESSAGE_LOG_SOURCES.map((source) => html`
                      <label class="inline-flex max-w-full items-center gap-2">
                        <input
                          class="focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400"
                          type="radio"
                          name=${this.sourceGroup}
                          .checked=${this.logs.query.app === source.app && this.logs.query.stream === source.stream}
                          @change=${() => { this.selectLogs(source.app, source.stream); }}
                        />
                        <span>${text[source.label]}</span>
                      </label>
                    `)}
                  </div>
                </fieldset>
                ${this.logs.phase === 'source-changed'
                  ? html`<p class="mb-3 mt-3 text-sm text-amber-800">${this.logs.errorMessage}</p>`
                  : null}
                ${this.logs.phase === 'error'
                  ? html`<p class="mb-3 mt-3 text-sm text-rose-700">${this.logs.errorMessage}</p>`
                  : null}
                ${this.logs.phase !== 'error' && this.logs.phase !== 'source-changed' && this.logs.errorMessage
                  ? html`<p class="mb-3 mt-3 text-sm text-rose-700">${this.logs.errorMessage}</p>`
                  : null}
                ${this.logs.phase === 'empty' && this.logs.hasMore
                  ? html`<p class="mb-3 mt-3 text-sm text-slate-600">No matches in the section read.</p>`
                  : null}
                ${this.logs.phase === 'empty' && !this.logs.hasMore
                  ? html`<p class="mb-3 mt-3 text-sm text-slate-600">No log entries.</p>`
                  : null}
                <div class="mb-2 mt-3 flex min-w-0 flex-wrap items-center gap-3">
                  <button
                    class="rounded-full bg-slate-100 px-4 py-2 text-sm hover:bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400 disabled:opacity-50"
                    ?disabled=${!messagesLogsCanCopy(this.logs)}
                    @click=${() => { void this.copyLogs(); }}
                  >Copy</button>
                  ${this.copyNotice
                    ? html`<p class="text-sm text-slate-600">${this.copyNotice}</p>`
                    : null}
                </div>
                <div class="min-w-0 max-w-full">
                  <pre data-messages-log class="h-[62vh] min-h-[12rem] w-full min-w-0 overflow-x-auto overflow-y-auto whitespace-pre rounded-2xl bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 lg:min-h-[24rem]">${messagesLogsBody(this.logs)}</pre>
                </div>
                <div class="mt-3 flex min-w-0 flex-wrap items-center gap-3">
                  <button
                    class="rounded-full bg-slate-100 px-4 py-2 text-sm hover:bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400 disabled:opacity-50"
                    ?disabled=${!messagesLogsCanLoadMore(this.logs)}
                    @click=${() => { void this.loadOlder(); }}
                  >Load more</button>
                  <p class="text-xs text-slate-500">
                    ${this.logs.phase === 'limited'
                      ? 'Search stopped at the read limit. Load more continues earlier history.'
                      : this.logs.phase === 'result' && !this.logs.hasMore
                        ? 'End of log.'
                        : 'Loads earlier log entries.'}
                  </p>
                </div>
              </article>
            `
          : null}
      </section>
    `;
  }
}

customElements.define('monitor-web-desktop-messages-page', MonitorWebDesktopMessagesPage);
