// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import {
  BrowserAnalyzerError,
  browserAnalyzerErrorReply,
  createBrowserAnalyzerClient,
  type BrowserAnalyzerWorkerReply,
  type BrowserAnalyzerWorkerRequest,
} from './browserAnalyzer';

class TestWorker {
  onmessage: ((event: MessageEvent<BrowserAnalyzerWorkerReply>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  requests: BrowserAnalyzerWorkerRequest[] = [];

  postMessage(request: BrowserAnalyzerWorkerRequest) {
    this.requests.push(request);
    queueMicrotask(() => {
      if (request.type === 'init') {
        this.reply({ id: request.id, response: '{}' });
      } else if (request.operation === 'listEngines') {
        this.reply({
          id: request.id,
          response:
            '{"items":[{"id":"engine","start_time_unix_ns":9007199254740993}],"initial_group_by_attribute":null}',
        });
      } else if (request.operation === 'dataFlow') {
        this.reply({
          id: request.id,
          error: { code: 'unsupported', message: 'data flow is unavailable' },
        });
      } else if (request.operation === 'nvtxCatalog') {
        this.reply({
          id: request.id,
          response:
            '{"trace_start":0,"trace_end":1,"domains":[],"anomalies":{"orphan_range_ends":"0","orphan_range_pops":"0","orphan_resource_destroys":"0","reused_range_ids":"0","reused_resource_handles":"0","total":"0","is_faithful":true}}',
        });
      } else if (request.operation === 'nvtxViewport') {
        this.reply({
          id: request.id,
          response: '{"viewport":{"start":0,"end":1},"domains":[],"statistics":[]}',
        });
      }
    });
  }

  terminate() {}

  private reply(data: BrowserAnalyzerWorkerReply) {
    this.onmessage?.({ data } as MessageEvent<BrowserAnalyzerWorkerReply>);
  }
}

describe('createBrowserAnalyzerClient', () => {
  it('initializes the worker and preserves BigInt response fields', async () => {
    const worker = new TestWorker();
    const client = await createBrowserAnalyzerClient(worker, {
      moduleUrl: 'analyzer.js',
      dataUrl: 'trace.quent-browser',
    });
    const engines = await client.fetchListEngines();

    expect(worker.requests[0]).toMatchObject({
      type: 'init',
      moduleUrl: 'analyzer.js',
      dataUrl: 'trace.quent-browser',
    });
    expect(engines.items[0]?.start_time_unix_ns).toBe(9007199254740993n);
  });

  it('maps unsupported data flow to optional absence', async () => {
    const worker = new TestWorker();
    const client = await createBrowserAnalyzerClient(worker, {
      moduleUrl: 'analyzer.js',
      dataUrl: 'trace.quent-browser',
    });

    await expect(
      client.fetchDataFlow('engine', 'query', {
        start: 0,
        end: 1,
        num_bins: 1,
      })
    ).resolves.toBeNull();
  });

  it('routes NVTX requests with lossless origins and canonical selections', async () => {
    const worker = new TestWorker();
    const client = await createBrowserAnalyzerClient(worker, {
      moduleUrl: 'analyzer.js',
      dataUrl: 'trace.quent-browser',
    });

    await client.fetchNvtxCatalog('context', 18446744073709551615n);
    await client.fetchNvtxViewport('context', 18446744073709551615n, {
      viewport: { start: 0, end: 1 },
      selections: [
        {
          domain_id: '9',
          category_ids: [7, 3],
          include_uncategorized: true,
        },
        {
          domain_id: '2',
          category_ids: [],
          include_uncategorized: true,
        },
      ],
    });

    expect(worker.requests.at(-2)).toMatchObject({
      operation: 'nvtxCatalog',
      queryStartUnixNs: '18446744073709551615',
    });
    expect(worker.requests.at(-1)).toMatchObject({
      operation: 'nvtxViewport',
      request: {
        selections: [{ domain_id: '2' }, { domain_id: '9', category_ids: [3, 7] }],
      },
    });
  });

  it('exposes typed worker failures', () => {
    expect(new BrowserAnalyzerError('not-found', 'missing')).toMatchObject({
      code: 'not-found',
      message: 'missing',
    });
    expect(browserAnalyzerErrorReply({ code: 'unsupported', message: 'no data flow' })).toEqual({
      code: 'unsupported',
      message: 'no data flow',
    });
    expect(
      browserAnalyzerErrorReply({
        code: 'invalid-bundle',
        message: 'truncated',
      })
    ).toEqual({
      code: 'invalid-bundle',
      message: 'truncated',
    });
    expect(
      browserAnalyzerErrorReply({
        code: 'incompatible-bundle',
        message: 'schema mismatch',
      })
    ).toEqual({
      code: 'incompatible-bundle',
      message: 'schema mismatch',
    });
    expect(browserAnalyzerErrorReply('failure echoed QUENT_NOT_FOUND:bundle text')).toEqual({
      code: 'analyzer-failure',
      message: 'failure echoed QUENT_NOT_FOUND:bundle text',
    });
  });

  it('passes an existing BrowserAnalyzerError through unchanged', () => {
    expect(
      browserAnalyzerErrorReply(new BrowserAnalyzerError('invalid-request', 'bad operation'))
    ).toEqual({ code: 'invalid-request', message: 'bad operation' });
  });
});
