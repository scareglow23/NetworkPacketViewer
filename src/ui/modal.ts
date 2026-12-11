// Einfaches modales Fenster (für Regel-Editor, Vorschläge, Abgabe-Prüfung).
import { h, makeDraggable } from './dom';
import { t } from '../i18n';

export interface ModalButton {
  label: string;
  primary?: boolean;
  /** Rückgabe false = Fenster bleibt offen */
  onClick?: () => boolean | void;
}

export function openModal(title: string, content: HTMLElement | HTMLElement[], buttons: ModalButton[], wide = false): { close: () => void; body: HTMLElement } {
  const body = h('div', { class: 'dlg-body' });
  body.append(...(Array.isArray(content) ? content : [content]));
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  const foot = h(
    'div',
    { class: 'dlg-foot' },
    ...buttons.map((b) =>
      h(
        'button',
        {
          class: b.primary ? 'primary' : '',
          onClick: () => {
            if (b.onClick?.() !== false) close();
          },
        },
        b.label,
      ),
    ),
  );
  const head = h('div', { class: 'dlg-head', title: t('common.dragToMove') }, h('h2', {}, title), h('button', { class: 'icon-btn', title: t('common.close'), onClick: close }, '✕'));
  const box = h('div', { class: 'dialog' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' }, head, body, foot);
  makeDraggable(box, head);
  const overlay = h('div', { class: 'overlay modal' }, box);
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  return { close, body };
}
