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

  it('handles STDIO initialize, tools/list (12 tools), resources, and prompts', async () => {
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

      const requests = [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'e2e-test', version: '1.0.0' },
          },
        },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} },
        { jsonrpc: '2.0', id: 4, method: 'resources/templates/list', params: {} },
        { jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'alko://catalog/food-symbols' } },
        { jsonrpc: '2.0', id: 6, method: 'prompts/list', params: {} },
        {
          jsonrpc: '2.0',
          id: 7,
          method: 'prompts/get',
          params: { name: 'sommelier-pairing', arguments: { dish: 'grilled salmon', city: 'Helsinki' } },
        },
      ];

      for (const req of requests) {
        proc.stdin.write(JSON.stringify(req) + '\n');
      }

      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && stdout.trim().split('\n').filter(Boolean).length < requests.length) {
        await new Promise((r) => setTimeout(r, 100));
      }

      const messages = stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));

      expect(messages.length).toBeGreaterThanOrEqual(requests.length);
      const byId = (id: number) => messages.find((m) => m.id === id);

      // 1. Server info
      expect(byId(1)?.result?.serverInfo?.name).toBe('alko-mcp');

      // 2. All 12 tools
      const tools = byId(2)?.result?.tools || [];
      expect(tools).toHaveLength(12);
      const toolNames = tools.map((t: { name: string }) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          'search_products',
          'get_product',
          'get_availability',
          'list_stores',
          'get_store_hours',
          'find_nearby_stores',
          'get_recommendations',
          'get_vivino_rating',
          'search_recipes',
          'sync_products',
          'sync_stores',
          'get_sync_status',
        ])
      );

      // 3. Static MCP resources
      const resources = byId(3)?.result?.resources || [];
      expect(resources.map((r: { uri: string }) => r.uri)).toEqual(
        expect.arrayContaining([
          'alko://catalog/types',
          'alko://catalog/food-symbols',
          'alko://catalog/beer-types',
        ])
      );

      // 4. Resource templates
      const templates = byId(4)?.result?.resourceTemplates || [];
      expect(templates.map((t: { uriTemplate: string }) => t.uriTemplate)).toEqual(
        expect.arrayContaining([
          'alko://products/{productId}',
          'alko://stores/{storeId}',
        ])
      );

      // 5. Read food-symbols resource -> 32 symbols
      const foodResourceText = byId(5)?.result?.contents?.[0]?.text;
      const foodSymbols = JSON.parse(foodResourceText);
      expect(foodSymbols).toHaveLength(32);

      // 6. MCP prompts
      const prompts = byId(6)?.result?.prompts || [];
      expect(prompts.map((p: { name: string }) => p.name)).toEqual(
        expect.arrayContaining([
          'sommelier-pairing',
          'cocktail-shopping-list',
          'party-planner',
        ])
      );

      // 7. Get sommelier-pairing prompt
      const promptText = byId(7)?.result?.messages?.[0]?.content?.text || '';
      expect(promptText).toContain('grilled salmon');
      expect(promptText).toContain('Helsinki');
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
