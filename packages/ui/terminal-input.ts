import type { Terminal } from '@xterm/xterm';

// Keep the editable line out of scrollback, log searches and Agent history.
// Native text editing also handles paste, selections, IME and keyboard layouts.
export function attachLine(terminal: Terminal, field: HTMLInputElement) {
  const screen = terminal.element!.querySelector<HTMLElement>('.xterm-screen')!;
  const surface = field.parentElement!;
  const place = () => {
    const buffer = terminal.buffer.active;
    const rect = screen.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const origin = surface.getBoundingClientRect();
    const cell = rect.width / terminal.cols;
    const row = rect.height / terminal.rows;
    let x = buffer.cursorX;
    let y = buffer.baseY + buffer.cursorY - buffer.viewportY;
    if (terminal.cols - x < 8 && y < terminal.rows - 1) {
      x = 0;
      y++;
    }
    // At the right edge, keep room for an editable caret even on the last row.
    const left = Math.min(x * cell, Math.max(0, rect.width - cell * 2));
    Object.assign(field.style, {
      left: rect.left - origin.left + left + 'px',
      top: rect.top - origin.top + y * row + 'px',
      height: row + 'px',
      width: rect.width - left + 'px',
      opacity: y >= terminal.rows ? '0' : '1',
    });
  };
  const follow = () => terminal.scrollToBottom();
  const subscriptions = [
    terminal.onRender(place),
    terminal.onScroll(place),
    terminal.onResize(place),
  ];
  field.addEventListener('input', follow);
  place();
  return () => {
    for (const sub of subscriptions) sub.dispose();
    field.removeEventListener('input', follow);
  };
}
