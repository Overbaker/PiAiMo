// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { apiText as text } from './api.text.js';
import { assertContract, assertResponse, parseJson, routeRegistry } from '@aimo/contracts/web';
import type { ApiError, AuthSession, RouteOperation, SchemaName } from '@aimo/contracts/web';

export type WebRouteOperation = RouteOperation;

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly detail: ApiError) { super(detail.message); this.name = 'ApiFailure'; }
}

export function routeUrl(operationId: WebRouteOperation, params: Record<string, string> = {}, query: Record<string, string | number> = {}): string {
  const route = routeRegistry.find((candidate) => candidate.operationId === operationId);
  if (!route) throw new Error(text.unknownOperation);
  const path = route.path.replace(/\{([^}]+)\}/g, (_, key: string) => {
    const value = params[key];
    if (!value) throw new Error(text.missingParameter(key));
    return encodeURIComponent(value);
  });
  const search = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
  return path + (search.size ? '?' + search.toString() : '');
}

export function safeTicketUrl(value: string): string {
  const url = new URL(value, location.origin);
  if (url.origin !== location.origin || !/^\/api\/v1\/(?:artifact-content\/|uploads\/)/.test(url.pathname)) throw new Error(text.invalidTicket);
  return url.href;
}

export class ApiClient {
  session: AuthSession | null = null;

  async request<T>(operationId: WebRouteOperation, options: { params?: Record<string, string>; query?: Record<string, string | number>; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
    const route = routeRegistry.find((candidate) => candidate.operationId === operationId)!;
    if (route.requestSchema && route.requestSchema !== 'binary') assertContract(route.requestSchema as SchemaName, options.body);
    const headers = new Headers({ Accept: 'application/json' });
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    if (route.method !== 'GET' && this.session) headers.set('X-CSRF-Token', this.session.csrfToken);
    let response: Response;
    try { response = await fetch(routeUrl(operationId, options.params, options.query), { method: route.method, headers, credentials: 'same-origin', ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}), signal: options.signal }); }
    catch { throw new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: text.networkUnavailable, retryPolicy: 'retry_same_request', traceId: 'web.network' }); }
    if (response.status === 204) return undefined as T;
    const value = await readApiResponse(response, text.request);
    if (route.responseSchema && route.responseSchema !== 'binary') return assertResponse<T>(route.responseSchema as SchemaName, value);
    return value as T;
  }

  async uploadContent(url: string, token: string, file: File, signal?: AbortSignal): Promise<void> {
    const response = await fetch(safeTicketUrl(url), { method: 'PUT', body: file, credentials: 'same-origin', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }, signal });
    assertResponse('UploadContentReceipt', await readApiResponse(response, text.upload));
  }
}

/** Proxies may return HTML or an empty body. Never turn those responses into parser errors. */
export async function readApiResponse(response: Response, action: string): Promise<unknown> {
  let value: unknown;
  try { value = parseJson(await response.text()); }
  catch { throw responseFailure(response, action); }
  if (response.ok) return value;
  let detail: ApiError;
  try { detail = assertResponse<ApiError>('ApiError', (value as { error?: unknown } | null)?.error ?? value); }
  catch { throw responseFailure(response, action); }
  throw new ApiFailure(response.status, detail);
}

function responseFailure(response: Response, action: string): ApiFailure {
  const status = response.status;
  const reason = status === 413 ? text.tooLarge
    : status === 401 ? text.unauthorized
    : status === 403 ? text.forbidden
    : status === 429 ? text.rateLimited
    : status >= 500 ? text.unavailable
    : text.invalidResponse;
  return new ApiFailure(status, { code: response.ok ? 'invalid_response' : 'http_error', category: 'transport', message: text.httpFailure(action, reason, status), retryPolicy: status >= 400 && status < 500 ? 'never' : 'reconcile_first', traceId: 'web.http.' + status });
}
