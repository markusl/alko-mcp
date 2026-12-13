import { describe, it, expect, afterAll } from 'vitest';
import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';

const SERVER_ENTRY = path.resolve('dist/server.js');
const TEST_PORT = 18931;
const TEST_TOKEN = 'e2e-secret-token-12345';

async function waitForHealth(port: number, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://localhost:${port}/health`);
      if (resp.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`HTTP server on port ${port} did not become healthy within ${timeoutMs}ms`);
}

describe('Live E2E: MCP Server Transports', () => {
  let httpProc: ChildProcess | null = null;

  afterAll(async () => {
    if (httpProc) {
      httpProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
    }
  });

  it('handles STDIO initialize and tools/list with all 9 tools', async () => {
    const proc = spawn('node', [SERVER_ENTRY], {
      env: {
        ...process.env,
        MCP_TRANSPORT: 'stdio',
        FIRESTORE_EMULATOR_HOST: 'localhost:8081',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    try {
      await new Promise((r) => setTimeout(r, 600));

      proc.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'e2e-test', version: '1.0.0' },
          },
        }) + '\n'
      );

      proc.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {},
        }) + '\n'
      );

      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && stdout.trim().split('\n').filter(Boolean).length < 2) {
        await new Promise((r) => setTimeout(r, 100));
      }

      const messages = stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));

      expect(messages.length).toBeGreaterThanOrEqual(2);
      const initMsg = messages.find((m) => m.id === 1);
      const listMsg = messages.find((m) => m.id === 2);

      expect(initMsg?.result?.serverInfo?.name).toBe('alko-mcp');
      expect(listMsg?.result?.tools).toHaveLength(9);

      const toolNames = listMsg.result.tools.map((t: { name: string }) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          'search_products',
          'get_product',
          'get_availability',
          'list_stores',
          'get_store_hours',
          'get_recommendations',
          'get_vivino_rating',
          'sync_products',
          'get_sync_status',
        ])
      );
    } finally {
      proc.kill('SIGTERM');
    }
  });

  it('handles HTTP auth, /health, and concurrent stateless /mcp requests', async () => {
    httpProc = spawn('node', [SERVER_ENTRY], {
      env: {
        ...process.env,
        MCP_TRANSPORT: 'http',
        PORT: String(TEST_PORT),
        API_TOKEN: TEST_TOKEN,
        FIRESTORE_EMULATOR_HOST: 'localhost:8081',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await waitForHealth(TEST_PORT);

    // 1. /health requires no auth
    const health = await fetch(`http://localhost:${TEST_PORT}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'healthy' });

    // 2. /mcp rejects missing or invalid token
    const noAuth = await fetch(`http://localhost:${TEST_PORT}/mcp`, { method: 'POST' });
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(`http://localhost:${TEST_PORT}/mcp`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(badAuth.status).toBe(401);

    // 3. Concurrent valid stateless MCP requests all succeed
    const sendList = (id: number) =>
      fetch(`http://localhost:${TEST_PORT}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_TOKEN}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }),
      }).then(async (r) => ({ status: r.status, body: await r.text() }));

    const results = await Promise.all([sendList(10), sendList(11), sendList(12)]);
    for (const res of results) {
      expect(res.status).toBe(200);
      expect(res.body).toContain('search_products');
      expect(res.body).toContain('get_vivino_rating');
    }
  });
});
