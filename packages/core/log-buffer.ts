import { MAX_LOG } from './model.ts';

// Retain two complete segments behind the current one. Rotate only redacted text.
export const MAX_ARCHIVE = 3 * MAX_LOG;
export class LogBuffer {
  private parts = [''];
  append(text: string) {
    while (text.length) {
      const last = this.parts.length - 1;
      const available = MAX_LOG - this.parts[last].length;
      if (text.length <= available) {
        this.parts[last] += text;
        break;
      }
      let end = available;
      if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      this.parts[last] += text.slice(0, end);
      text = text.slice(end);
      if (this.parts.length === 3) this.parts.shift();
      this.parts.push('');
    }
  }
  text() {
    return this.parts.join('');
  }
}
