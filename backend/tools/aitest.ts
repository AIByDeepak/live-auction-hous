/** Checks that this server can reach the AI provider. Run inside a backend container: docker compose exec backend-1 node tools/aitest.ts */
import { activeProvider } from '../src/ai.ts';
import { config } from '../src/config.ts';

const ai = config.ai, provider = activeProvider();
console.log(`Provider: ${provider}`);
if (provider !== 'gemini') { console.log('This check covers Gemini only.'); process.exit(provider === 'offline' ? 1 : 0); }
const timed = async (label: string, run: () => Promise<Response>) => {
  const t = performance.now();
  try {
    const r = await run(), body = await r.text();
    console.log(`${label.padEnd(26)} ${r.status} in ${((performance.now() - t) / 1000).toFixed(1)}s${r.ok ? '  OK' : `  ${body.replace(/\s+/g, ' ').slice(0, 220)}`}`);
    return r.ok;
  } catch (e: any) {
    console.log(`${label.padEnd(26)} no answer after ${((performance.now() - t) / 1000).toFixed(1)}s  ${e.cause?.code ?? e.message}`);
    return false;
  }
};
const headers = { 'x-goog-api-key': ai.geminiKey, 'content-type': 'application/json' }, signal = () => AbortSignal.timeout(ai.timeoutMs);
await timed('Network and key', () => fetch(`${ai.geminiUrl}/v1beta/models?pageSize=1`, { headers, signal: signal() }));
let ok = false;
for (const m of new Set([ai.geminiModel, ai.geminiFallback]))
  ok = (await timed(m, () => fetch(`${ai.geminiUrl}/v1beta/models/${m}:generateContent`, { method: 'POST', headers, signal: signal(), body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply with the word ready.' }] }] }) }))) || ok;
console.log(ok ? '\nAI is working.' : '\nNo model answered.');
process.exit(ok ? 0 : 1);
