// Habbui Studio's packet logger (packages/studio/src/modules/packet-logger.ts), on the SDK's own
// panel (createPanel/UI_CSS): same markup, classes and G-Earth lines, fed by the demo instead of a
// live connection.
import { createPanel, h, type Panel } from '../../../packages/sdk/src/overlay/ui';
import { formatLogLine, toGEarthExpression } from '../../../packages/sdk/src/protocol/expression';
import { HDirection } from '../../../packages/sdk/src/protocol/hdirection';
import type { HPacket } from '../../../packages/sdk/src/protocol/hpacket';
import { bytesToString } from '../../../packages/sdk/src/protocol/hpacket';
import { onLang, t } from './i18n';

// LOGGER_CSS of packet-logger.ts, as it is
export const LOGGER_CSS = `
.pl-list { max-height: 340px; overflow: auto; font-size: 11px; line-height: 1.5; user-select: text; margin: 0 -4px; padding: 0 4px; }
.pl-list:empty { display: none; }
.pl-row { padding: 4px 0; border-bottom: 1px solid var(--hb-line-soft); white-space: pre-wrap; word-break: break-all; }
.pl-name { font: 600 11px var(--hb-mono); color: var(--hb-muted); }
.pl-row.in { color: var(--hb-in); } .pl-row.out { color: var(--hb-out); } .pl-row.blocked { color: var(--hb-danger); }
.pl-exp { opacity: .82; }
@keyframes pl-in { from { opacity: 0; transform: translateY(-3px); } }
.pl-row.fresh { animation: pl-in .18s var(--hb-ease-out); }
`;

interface Entry {
  direction: HDirection;
  headerId: number;
  name: string;
  string: string;
  expression: string;
  exact: boolean;
}

export class Logger {
  readonly panel: Panel;
  private entries: Entry[] = [];
  private filter: HTMLInputElement;
  private showIn: HTMLInputElement;
  private showOut: HTMLInputElement;
  private showRaw: HTMLInputElement;
  private pause: HTMLInputElement;
  private list: HTMLDivElement;
  private empty: HTMLDivElement;
  private count: HTMLSpanElement;

  constructor(parent: HTMLElement, opts: { x: number; y: number; width: number; height?: number }, private toast: (m: string) => void, exampleHeader: number) {
    this.panel = createPanel(parent, { title: 'Packet logger', ...opts, minWidth: 260, minHeight: 160 });
    this.filter = h('input', { class: 'pi-input', type: 'search', autocomplete: 'off' });
    const check = (label: string, checked: boolean) => {
      const input = h('input', { type: 'checkbox', checked });
      const text = h('span', null, label);
      return { input, text, el: h('label', { class: 'pi-check' }, input, text) };
    };
    const showIn = check('Incoming', true), showOut = check('Outgoing', true), showRaw = check('Bytes', true), pause = check('', false);
    this.showIn = showIn.input; this.showOut = showOut.input; this.showRaw = showRaw.input; this.pause = pause.input;
    const copy = h('button', { class: 'pi-btn pi-btn-ghost', type: 'button' });
    const clear = h('button', { class: 'pi-btn pi-btn-ghost', type: 'button' });
    this.count = h('span', { class: 'pi-muted pi-mono', style: 'margin-left:auto' });
    this.list = h('div', { class: 'pl-list pi-mono', role: 'log', 'aria-live': 'off' });
    this.empty = h('div', { class: 'pi-empty' });
    const note = h('div', { class: 'pi-muted', style: 'font-size:11px;color:var(--hb-faint)' });
    this.panel.body.append(
      h('div', { class: 'pi-row' }, this.filter, copy, clear),
      h('div', { class: 'pi-row', style: 'gap:12px;flex-wrap:wrap' }, showIn.el, showOut.el, showRaw.el, pause.el, this.count),
      this.list, this.empty, note,
    );
    const texts = () => {
      this.filter.placeholder = t('logger.filter');
      this.filter.setAttribute('aria-label', t('logger.filter'));
      copy.textContent = t('logger.copy');
      clear.textContent = t('logger.clear');
      pause.text.textContent = t('logger.pause');
      note.textContent = t('logger.note', { h: exampleHeader });
      this.render();
    };
    onLang(texts);
    this.filter.addEventListener('input', () => this.render());
    for (const c of [this.showIn, this.showOut, this.showRaw]) c.addEventListener('change', () => this.render());
    this.pause.addEventListener('change', () => { if (!this.pause.checked) this.render(); });
    clear.onclick = () => { this.entries.length = 0; this.render(); };
    copy.onclick = () => navigator.clipboard
      ?.writeText(this.entries.filter((e) => this.visible(e)).map((e) => `${formatLogLine(e)}\n${e.expression}`).join('\n\n'))
      .then(() => this.toast(t('logger.copied')), () => {});
    texts();
  }

  /** A packet as the logger gets it: its bytes, its name and the structure the client reads. */
  log(direction: HDirection, name: string, packet: HPacket, structure: string) {
    const e: Entry = {
      direction, headerId: packet.headerId(), name,
      string: bytesToString(packet.toBytes()),
      expression: toGEarthExpression(packet, structure),
      exact: true,
    };
    this.entries.push(e);
    if (this.entries.length > 500) this.entries.splice(0, this.entries.length - 500);
    this.count.textContent = t('logger.count', { n: this.entries.length });
    if (this.pause.checked || !this.visible(e)) return;
    this.list.prepend(this.row(e, true));
    while (this.list.childElementCount > 200) this.list.lastChild!.remove();
    this.updateEmpty();
  }

  private visible(e: Entry) {
    if (e.direction === HDirection.TOCLIENT ? !this.showIn.checked : !this.showOut.checked) return false;
    const f = this.filter.value.trim();
    if (!f) return true;
    return String(e.headerId) === f || e.expression.includes(f) || e.name.toLowerCase().includes(f.toLowerCase());
  }

  private row(e: Entry, fresh = false) {
    const kind = e.direction === HDirection.TOCLIENT ? 'in' : 'out';
    const el = h('div', { class: `pl-row ${kind}${fresh ? ' fresh' : ''}` });
    el.append(h('div', { class: 'pl-name' }, e.name));
    if (this.showRaw.checked) el.append(h('div', null, formatLogLine(e)));
    el.append(h('div', { class: 'pl-exp', title: t('logger.exact') }, e.expression));
    return el;
  }

  private updateEmpty() {
    const has = this.list.childElementCount > 0;
    this.empty.hidden = has;
    if (!has) this.empty.textContent = this.entries.length ? t('logger.nomatch') : t('logger.waiting');
  }

  private render() {
    this.list.replaceChildren(...this.entries.filter((e) => this.visible(e)).slice(-200).reverse().map((e) => this.row(e)));
    this.count.textContent = t('logger.count', { n: this.entries.length });
    this.updateEmpty();
  }
}
