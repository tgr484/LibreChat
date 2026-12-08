import { uploadToDochubViaMCP } from './dochubUpload';
import { DocvalidatorError } from './client';
import type { DocvalidatorRuntimeConfig } from './types';

const runtime: DocvalidatorRuntimeConfig = {
  baseURL: 'http://docvalidator:8000',
  serviceToken: 'svc',
  dochubMCP: { url: 'http://dochub:8000/agents', serviceToken: 'gate' },
  requestTimeoutMs: 5000,
};

const uploadResult = {
  document_id: 42,
  status: 'recognizing',
  collection_id: 7,
  url: 'http://dochub/documents/42',
  filename: 'ТЗ.docx',
  deduplicated: false,
};

function mockHttp(responses: Record<string, unknown>) {
  const calls: { url: string; data: Record<string, unknown>; headers?: Record<string, string> }[] =
    [];
  const http = {
    post: jest.fn(async (_url: string, data: Record<string, unknown>, config?: unknown) => {
      calls.push({ url: _url, data, headers: (config as { headers?: Record<string, string> })?.headers });
      const method = data.method as string;
      if (method === 'initialize') {
        return {
          status: 200,
          headers: { 'mcp-session-id': 'sid-1' },
          data: { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'dochub' } } },
        };
      }
      if (method === 'notifications/initialized') {
        return { status: 202, headers: {}, data: '' };
      }
      if (method === 'tools/call') {
        return { status: 200, headers: { 'mcp-session-id': 'sid-1' }, data: responses };
      }
      throw new Error(`unexpected method ${method}`);
    }),
  };
  return { http: http as never, calls };
}

describe('uploadToDochubViaMCP', () => {
  it('runs the MCP handshake and returns the parsed upload result', async () => {
    const { http, calls } = mockHttp({
      jsonrpc: '2.0',
      id: 2,
      result: { content: [{ type: 'text', text: JSON.stringify(uploadResult) }] },
    });

    const result = await uploadToDochubViaMCP({
      runtime,
      ldapId: 'vesharonov',
      bytes: Buffer.from('hello'),
      filename: 'ТЗ.docx',
      http,
    });

    expect(result).toEqual(uploadResult);
    expect(calls.map((call) => call.data.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/call',
    ]);
    const call = calls[2].data.params as {
      name: string;
      arguments: Record<string, unknown>;
    };
    expect(call.name).toBe('upload_document');
    expect(call.arguments.filename).toBe('ТЗ.docx');
    expect(Buffer.from(call.arguments.content_base64 as string, 'base64').toString()).toBe('hello');
    expect(calls[0].headers?.['mcp-session-id']).toBeUndefined();
    expect(calls[2].headers?.['mcp-session-id']).toBe('sid-1');
  });

  it('maps a 401 to a service-token error', async () => {
    const http = {
      post: jest.fn(async () => ({ status: 401, headers: {}, data: {} })),
    } as never;

    await expect(
      uploadToDochubViaMCP({ runtime, ldapId: 'u', bytes: Buffer.from('x'), filename: 'a.pdf', http }),
    ).rejects.toThrow(/service token/);
  });

  it('surfaces a tools/call error payload', async () => {
    const { http } = mockHttp({
      jsonrpc: '2.0',
      id: 2,
      result: { isError: true, content: [{ type: 'text', text: 'unsupported extension' }] },
    });

    await expect(
      uploadToDochubViaMCP({ runtime, ldapId: 'u', bytes: Buffer.from('x'), filename: 'a.exe', http }),
    ).rejects.toThrow(/unsupported extension/);
  });

  it('rejects a response without a usable document id', async () => {
    const { http } = mockHttp({
      jsonrpc: '2.0',
      id: 2,
      result: { content: [{ type: 'text', text: JSON.stringify({ status: 'ok' }) }] },
    });

    await expect(
      uploadToDochubViaMCP({ runtime, ldapId: 'u', bytes: Buffer.from('x'), filename: 'a.pdf', http }),
    ).rejects.toThrow(/no document id/);
  });

  it('fails fast when the DocHub MCP block is not configured', async () => {
    const { dochubMCP: _omitted, ...withoutMcp } = runtime;
    await expect(
      uploadToDochubViaMCP({
        runtime: withoutMcp as DocvalidatorRuntimeConfig,
        ldapId: 'u',
        bytes: Buffer.from('x'),
        filename: 'a.pdf',
      }),
    ).rejects.toThrow(DocvalidatorError);
  });
});
