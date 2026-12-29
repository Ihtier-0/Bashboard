import { searchRecords, type Query } from './log-search.ts';
self.onmessage = (event: MessageEvent<Query>) => {
  const result = searchRecords(event.data);
  if (typeof result === 'string') self.postMessage(result);
  else self.postMessage(result, { transfer: [result.rows.buffer, result.hits.buffer] });
};
