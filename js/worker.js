import { analyze } from './analyze.js';
self.onmessage = (e) => {
  const { id, alpha, ref, opts } = e.data;
  try {
    const r = analyze(alpha, ref, opts);
    self.postMessage({ id, r }, r ? [r.f1.buffer, r.f2.buffer] : []);
  } catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
